// 可执行骰池配方：把“锁哪些骰位身份、重掷建议、可消耗次数”固化为可重放文件。
// 两套核验策略并存，按实测选型：
//   A. 锁位图编译（compileLockBitmap）：纯位运算/结构核验，亚微秒级，
//      能查预算与槽位结构，但无法区分“同面不同锁位”的身份错绑；
//   B. 骰子身份重放（replayRecipe）：真跑骰杯状态机，按 d0..d4 身份核验
//      面值稳定、变动槽位、可消耗次数与锁骰格，能抓同面错绑，成本约为 A 的一个数量级以上。
// 结论（实测维护在 output/recipe-strategy-bench.json）：B 为权威核验，A 仅作快速预筛。

import { createCup, applyAction, readLockedCells, getRerollsLeft, legalOptions } from './cup.mjs';
import { CATEGORY_IDS } from './scoring.mjs';

export const RECIPE_SCHEMA = 'dice-pool-recipe/v1';
export const REQUIRED_FIELDS = ['id', 'title', 'seed', 'script', 'constraint', 'expect'];

export function validateRecipeShape(recipe) {
  const missingFields = [];
  const problems = [];
  if (!recipe || typeof recipe !== 'object') {
    return { ok: false, missingFields: REQUIRED_FIELDS.slice(), problems: ['配方不是对象'] };
  }
  for (const f of REQUIRED_FIELDS) {
    if (recipe[f] === undefined || recipe[f] === null) missingFields.push(f);
  }
  if (missingFields.length) {
    return { ok: false, missingFields, problems: [`配方缺少必填字段：${missingFields.join('、')}`] };
  }
  if (!Number.isInteger(recipe.seed) || recipe.seed < 0) problems.push('seed 必须是非负整数');
  if (!Array.isArray(recipe.script)) problems.push('script 必须是动作数组（位图-only 核验允许空数组）');
  const diceCount = recipe.diceCount ?? 5;
  if (!Array.isArray(recipe.constraint.lockBitmap) || recipe.constraint.lockBitmap.length !== diceCount) {
    problems.push(`constraint.lockBitmap 必须是长度 ${diceCount} 的布尔数组`);
  }
  if (!Array.isArray(recipe.constraint.rerollUnlockedSlots)) {
    problems.push('constraint.rerollUnlockedSlots 必须是槽位数组');
  }
  if (!Number.isInteger(recipe.constraint.rerollsConsumable) || recipe.constraint.rerollsConsumable < 0) {
    problems.push('constraint.rerollsConsumable 必须是非负整数');
  }
  if (!Number.isInteger(recipe.expect.rerollsLeft) || recipe.expect.rerollsLeft < 0) {
    problems.push('expect.rerollsLeft 必须是非负整数');
  }
  if (recipe.targetCategory && !CATEGORY_IDS.includes(recipe.targetCategory)) {
    problems.push(`未知目标组合：${recipe.targetCategory}`);
  }
  return { ok: problems.length === 0, missingFields, problems };
}

// 策略 A：锁位图编译。只消费配方自身的位图与预算，不实例化骰杯、不抽种子。
export function compileLockBitmap(recipe) {
  const shape = validateRecipeShape(recipe);
  if (!shape.ok) return { ok: false, strategy: 'lock-bitmap', ...shape, problems: shape.problems };
  const bitmap = recipe.constraint.lockBitmap;
  const diceCount = bitmap.length;
  let mask = 0;
  const lockedSlots = [];
  const unlockedSlots = [];
  bitmap.forEach((locked, i) => {
    if (locked) { mask |= 1 << i; lockedSlots.push(i); }
    else unlockedSlots.push(i);
  });
  const popcount = (x) => { let c = 0; while (x) { c += x & 1; x >>= 1; } return c; };
  const budget = recipe.maxRerolls ?? 2;
  const usedRerolls = recipe.constraint.usedRerolls ?? 0;
  const budgetLeft = Math.max(0, budget - usedRerolls);
  // 可消耗次数受预算与“是否还有未锁骰位”双重约束：全锁定时请求重掷是空操作，消耗 0。
  const rerollsConsumable = unlockedSlots.length > 0 ? budgetLeft : 0;
  const suggestionFeasible = unlockedSlots.length > 0 && budgetLeft > 0;
  const matchesSuggestion = JSON.stringify(unlockedSlots) === JSON.stringify(recipe.constraint.rerollUnlockedSlots);
  const matchesConsumable = rerollsConsumable === recipe.constraint.rerollsConsumable;
  return {
    ok: matchesSuggestion && matchesConsumable,
    strategy: 'lock-bitmap',
    mask,
    lockedCount: popcount(mask),
    lockedSlots,
    unlockedSlots,
    budget,
    budgetLeft,
    rerollsConsumable,
    suggestionFeasible,
    matchesSuggestion,
    matchesConsumable,
    problems: [
      ...(!matchesSuggestion ? [`重掷建议错绑：位图推出未锁槽位 ${JSON.stringify(unlockedSlots)}，配方声称 ${JSON.stringify(recipe.constraint.rerollUnlockedSlots)}`] : []),
      ...(!matchesConsumable ? [`可消耗次数错绑：位图推出 ${rerollsConsumable}，配方声称 ${recipe.constraint.rerollsConsumable}`] : []),
    ],
  };
}

function cellBrief(c) {
  return { slotId: c.slotId, index: c.index, face: c.face, ownerPlayerId: c.ownerPlayerId, lockedSeq: c.lockedSeq };
}

// 策略 B：骰子身份重放。真实执行脚本，按槽位身份核验一切。
export function replayRecipe(recipe) {
  const shape = validateRecipeShape(recipe);
  if (!shape.ok) return { ok: false, strategy: 'identity-replay', ...shape, problems: shape.problems };
  const cup = createCup({
    seed: recipe.seed,
    diceCount: recipe.diceCount ?? 5,
    maxRerolls: recipe.maxRerolls ?? 2,
    players: recipe.players,
    initialPlayerId: recipe.initialPlayerId,
    clockMode: 'logical',
  });
  const rejected = [];
  const rerollReports = [];
  for (const action of recipe.script) {
    const beforeLocks = [...cup.locks];
    const beforeFaces = cup.dice.map((d) => d.face);
    const result = applyAction(cup, action);
    if (!result.ok) rejected.push({ action: { ...action }, code: result.code, error: result.error });
    if (result.ok && result.kind === 'reroll') {
      rerollReports.push({
        noop: result.noop === true,
        moved: (result.moved ?? []).map((m) => ({ slotId: m.slotId, index: m.index, from: m.from, to: m.to })),
        kept: (result.kept ?? []).map((k) => ({ slotId: k.slotId, index: k.index, face: k.face })),
        rerollsLeft: result.rerollsLeft,
      });
      // 身份级不变量：被锁槽位面值必须逐位稳定（“未动骰子的点数稳定”）。
      for (let i = 0; i < beforeLocks.length; i += 1) {
        if (beforeLocks[i] && cup.dice[i].face !== beforeFaces[i]) {
          rejected.push({ code: 'IDENTITY_DRIFT', error: `锁定身份 d${i} 面值 ${beforeFaces[i]}→${cup.dice[i].face} 漂移` });
        }
      }
    }
  }
  const lockCells = readLockedCells(cup).map(cellBrief);
  const faces = cup.dice.map((d) => d.face);
  const legal = legalOptions(cup);
  const actualLockedSlots = lockCells.map((c) => c.index);
  const bitmapLockedSlots = recipe.constraint.lockBitmap.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
  const actualUnlocked = legal.unlockedSlots;
  const problems = [];
  if (JSON.stringify(actualLockedSlots) !== JSON.stringify(bitmapLockedSlots)) {
    problems.push(`锁位身份错绑：重放锁定 ${JSON.stringify(actualLockedSlots)}，配方位图 ${JSON.stringify(bitmapLockedSlots)}`);
  }
  if (JSON.stringify(actualUnlocked) !== JSON.stringify(recipe.constraint.rerollUnlockedSlots)) {
    problems.push(`重掷建议错绑：重放未锁槽位 ${JSON.stringify(actualUnlocked)}，配方声称 ${JSON.stringify(recipe.constraint.rerollUnlockedSlots)}`);
  }
  const consumableNow = getRerollsLeft(cup);
  if (consumableNow !== recipe.constraint.rerollsConsumable) {
    problems.push(`可消耗次数错绑：重放剩余重掷 ${consumableNow}，配方声称 ${recipe.constraint.rerollsConsumable}`);
  }
  if (consumableNow !== recipe.expect.rerollsLeft) {
    problems.push(`期望剩余重掷不符：重放 ${consumableNow}，expect ${recipe.expect.rerollsLeft}`);
  }
  if (Array.isArray(recipe.expect.faces) && JSON.stringify(faces) !== JSON.stringify(recipe.expect.faces)) {
    problems.push(`期望骰面不符：重放 ${JSON.stringify(faces)}，expect ${JSON.stringify(recipe.expect.faces)}`);
  }
  if (Array.isArray(recipe.expect.lockCellFaces)) {
    const actualPairs = lockCells.map((c) => ({ slotId: c.slotId, face: c.face }));
    for (const want of recipe.expect.lockCellFaces) {
      const hit = actualPairs.find((p) => p.slotId === want.slotId);
      if (!hit) problems.push(`陈旧引用：期望锁骰格 ${want.slotId} 在重放中不存在（${JSON.stringify(actualPairs)}）`);
      else if (hit.face !== want.face) problems.push(`陈旧引用：${want.slotId} 重放面值 ${hit.face} 与配方固化值 ${want.face} 不一致`);
    }
  }
  if (rejected.length) problems.push(...rejected.map((r) => `${r.code}: ${r.error}`));
  return {
    ok: problems.length === 0,
    strategy: 'identity-replay',
    lockCells,
    faces,
    rerollsLeft: consumableNow,
    lockedSlots: actualLockedSlots,
    unlockedSlots: actualUnlocked,
    rerollReports,
    rejected,
    problems,
  };
}

// 计时同时兼容 Node（process.hrtime 纳秒）与浏览器（performance.now 毫秒）。
const nowNs = () => {
  if (typeof process !== 'undefined' && process.hrtime?.bigint) {
    return Number(process.hrtime.bigint());
  }
  return Math.round(performance.now() * 1e6);
};

function timed(fn, iterations) {
  const t0 = nowNs();
  let last;
  for (let i = 0; i < iterations; i += 1) last = fn();
  const ns = (nowNs() - t0) / iterations;
  return { nsPerCheck: ns, result: last };
}

// 完整核验：形状 → A 预筛 → B 权威重放 → 交叉对账，并实测两策略耗时作为选型依据。
export function verifyRecipe(recipe, { iterations = 200 } = {}) {
  const shape = validateRecipeShape(recipe);
  if (!shape.ok) {
    return { recipeId: recipe?.id ?? null, ok: false, shape, bitmap: null, replay: null, problems: shape.problems, staleReferences: [] };
  }
  const benchA = timed(() => compileLockBitmap(recipe), iterations);
  const benchB = timed(() => replayRecipe(recipe), iterations);
  const bitmap = benchA.result;
  const replay = benchB.result;
  const staleReferences = findStaleReferences(recipe, replay);
  const crossProblems = [];
  if (bitmap.matchesSuggestion !== replay.ok && replay.problems.length === 0) {
    crossProblems.push('锁位图预筛与身份重放结论分歧：以身份重放为准');
  }
  // 同面不同锁位的身份错绑只有重放能抓：若位图通过但重放失败，记录为位图盲区。
  const bitmapBlindSpot = bitmap.ok && !replay.ok;
  return {
    recipeId: recipe.id,
    ok: shape.ok && replay.ok && staleReferences.length === 0,
    shape,
    bitmap,
    replay,
    bitmapBlindSpot,
    crossProblems,
    staleReferences,
    problems: [...replay.problems, ...staleReferences.map((s) => s.message), ...crossProblems],
    benchmark: {
      iterations,
      bitmapNsPerCheck: Number(benchA.nsPerCheck.toFixed(1)),
      replayNsPerCheck: Number(benchB.nsPerCheck.toFixed(1)),
      replayOverBitmap: Number((benchB.nsPerCheck / benchA.nsPerCheck).toFixed(2)),
      chosenStrategy: 'identity-replay',
      choiceReason: '锁位图编译无法区分同面不同锁位的身份错绑；身份重放按 d0..d4 核验面值稳定与可消耗次数，实测虽慢一个数量级以上，小骰池单次仍为微秒级，故选其为权威核验，位图仅作快速预筛。',
    },
  };
}

// 陈旧引用定位：配方里固化的槽位/面值/组合引用，逐条与重放现实对账。
export function findStaleReferences(recipe, replayResult) {
  const stale = [];
  const liveSlotIds = new Set((replayResult.lockCells ?? []).map((c) => c.slotId));
  for (const want of recipe.expect?.lockCellFaces ?? []) {
    const hit = (replayResult.lockCells ?? []).find((c) => c.slotId === want.slotId);
    if (!hit) {
      stale.push({ kind: 'missing-lock-cell', ref: want.slotId, message: `引用的锁骰格 ${want.slotId} 已不存在（可能解锁动作未同步到配方）` });
    } else if (hit.face !== want.face) {
      stale.push({ kind: 'face-drift', ref: want.slotId, from: want.face, to: hit.face, message: `${want.slotId} 固化面值 ${want.face} 已陈旧，重放实际为 ${hit.face}` });
    }
  }
  for (const slot of recipe.constraint?.rerollUnlockedSlots ?? []) {
    const slotId = typeof slot === 'number' ? `d${slot}` : slot;
    if (!liveSlotIds.has(slotId) && !(replayResult.unlockedSlots ?? []).includes(typeof slot === 'number' ? slot : Number(String(slot).replace(/^d/i, '')))) {
      stale.push({ kind: 'unknown-slot', ref: slotId, message: `重掷建议引用了既未锁定也不在未锁集合的槽位 ${slotId}` });
    }
  }
  if (recipe.targetCategory && !CATEGORY_IDS.includes(recipe.targetCategory)) {
    stale.push({ kind: 'unknown-category', ref: recipe.targetCategory, message: `配方引用了不存在的组合 ${recipe.targetCategory}` });
  }
  return stale;
}

// 同面不同锁位的一对配方：终面多集合相同、锁位身份不同，核验必须给出不同的重掷建议。
export function compareSameFaceRecipes(recipeA, recipeB) {
  const a = replayRecipe(recipeA);
  const b = replayRecipe(recipeB);
  const multiset = (faces) => [...faces].sort((x, y) => x - y).join(',');
  const sameFaceMultiset = multiset(a.faces) === multiset(b.faces);
  const distinctSuggestion = JSON.stringify(a.unlockedSlots) !== JSON.stringify(b.unlockedSlots)
    || JSON.stringify(a.lockedSlots) !== JSON.stringify(b.lockedSlots);
  return {
    sameFaceMultiset,
    distinctSuggestion,
    a: { recipeId: recipeA.id, lockedSlots: a.lockedSlots, unlockedSlots: a.unlockedSlots, rerollsLeft: a.rerollsLeft, faces: a.faces, lockCells: a.lockCells },
    b: { recipeId: recipeB.id, lockedSlots: b.lockedSlots, unlockedSlots: b.unlockedSlots, rerollsLeft: b.rerollsLeft, faces: b.faces, lockCells: b.lockCells },
    misbound: sameFaceMultiset && !distinctSuggestion,
  };
}
