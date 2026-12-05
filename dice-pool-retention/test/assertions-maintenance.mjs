// 维护任务可执行断言集：穷举概率/并列最高分、回合奖励器、可执行骰池配方、
// 同面不同锁位错绑、陈旧引用定位、缺字段维护。
// 直接运行: node test/assertions-maintenance.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { runReference } from '../src/core/replay.mjs';
import { createCup, applyAction, readLockedCells, getRerollsLeft } from '../src/core/cup.mjs';
import {
  enumerateOutcomes, categoryProbabilities, scoreTable, tiedHighestStats, validateComboExample,
} from '../src/core/enumerate.mjs';
import {
  createRewardPolicy, createRewardLedger, grantForRound, rewardStatus, redeemReward,
  revokeRetention, nextRewardAmount, distinguishHistories, DEFAULT_REWARD_TABLE,
} from '../src/core/reward.mjs';
import {
  RECIPE_SCHEMA, REQUIRED_FIELDS, validateRecipeShape, compileLockBitmap, replayRecipe,
  verifyRecipe, findStaleReferences, compareSameFaceRecipes,
} from '../src/core/recipe.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const readJson = (p) => JSON.parse(readFileSync(path.join(root, p), 'utf8'));

const checks = [];
export function check(name, fn) { checks.push({ name, fn }); }

const loadRecipe = (id) => readJson(`test/recipes/${id}.json`);
const loadReward = (id) => readJson(`test/reward/${id}.json`);
const combos = readJson('test/combo-examples.json');

// ---------- I. 穷举概率与并列最高分 ----------

check('I1 小骰池穷举恰好 6^5=7776 个有序骰池，且每个骰面合法', () => {
  const outcomes = enumerateOutcomes(5);
  assert.equal(outcomes.length, 7776);
  assert.deepEqual(outcomes[0], [1, 1, 1, 1, 1]);
  assert.deepEqual(outcomes.at(-1), [6, 6, 6, 6, 6]);
  for (const f of outcomes) for (const v of f) assert.ok(v >= 1 && v <= 6);
  // 无重复
  assert.equal(new Set(outcomes.map((f) => f.join(','))).size, 7776);
});

check('I2 穷举概率表：骰王 6/7776、满堂红 300/7776、大顺 240/7776，机会格期望 17.5', () => {
  const { total, stats } = categoryProbabilities();
  assert.equal(total, 7776);
  assert.equal(stats.yahtzee.hit, 6);
  assert.equal(stats.fullHouse.hit, 300);
  assert.equal(stats.largeStraight.hit, 240);
  assert.equal(stats.smallStraight.hit, 1200);
  assert.equal(stats.fourKind.hit, 156);
  assert.equal(stats.threeKind.hit, 1656);
  assert.equal(stats.chance.hit, 7776);
  assert.ok(Math.abs(stats.chance.expectedScore - 17.5) < 1e-9);
  for (const id of Object.keys(stats)) {
    assert.ok(stats[id].probability >= 0 && stats[id].probability <= 1);
  }
});

check('I3 并列最高分被正确识别：1380 个骰池并列，三条+机会为最大分组', () => {
  const t = tiedHighestStats();
  const tiedTotal = t.tieGroups.reduce((n, g) => n + g.count, 0);
  assert.equal(tiedTotal, 1380);
  const tk = t.tieGroups.find((g) => g.winners.join('+') === 'threeKind+chance');
  assert.equal(tk.count, 1230);
  const triple = t.tieGroups.find((g) => g.winners.join('+') === 'threeKind+fourKind+chance');
  assert.equal(triple.count, 150);
  // [1,1,1,1,2] 三条/四条/机会并列 6 分
  const table = scoreTable([1, 1, 1, 1, 2]);
  assert.equal(table.maxScore, 6);
  assert.deepEqual(table.topCategories.map((r) => r.categoryId).sort(), ['chance', 'fourKind', 'threeKind']);
});

check('I4 组合例题逐条过穷举校验；唯一允许失败的是标注 knownStale 的手写陈旧例', () => {
  for (const ex of combos.examples) {
    const v = validateComboExample(ex);
    if (ex.knownStale) {
      assert.equal(v.ok, false, `${ex.id} 应被穷举校正为陈旧`);
      assert.ok(v.fixes.some((f) => f.field === 'probability'));
    } else {
      assert.equal(v.ok, true, `${ex.id} 不应有问题：${JSON.stringify(v.problems)}`);
    }
  }
});

check('I5 并列最高分例题不得标注为唯一最高分', () => {
  const tied = combos.examples.filter((ex) => {
    const t = scoreTable(ex.exampleFaces);
    return t.topCategories.length >= 2;
  });
  assert.ok(tied.length >= 2);
  for (const ex of tied) assert.equal(ex.topIsUnique, false, `${ex.id} 是并列场景却标成唯一`);
});

// ---------- J. 回合奖励器：先留存兑奖，再允许撤回 ----------

check('J1 无留存骰不能兑奖；先锁后兑成功并消耗一次资格', () => {
  const cup = createCup({ seed: 4706, clockMode: 'logical' });
  applyAction(cup, { op: 'openRoll' });
  applyAction(cup, { op: 'reroll' });
  applyAction(cup, { op: 'reroll' });
  const ledger = createRewardLedger(createRewardPolicy());
  const rejected = redeemReward(ledger, cup, 'chance');
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, 'RETAINED_DICE_REQUIRED');

  const cup2 = createCup({ seed: 4706, clockMode: 'logical' });
  applyAction(cup2, { op: 'openRoll' });
  applyAction(cup2, { op: 'lock', slot: 0 });
  applyAction(cup2, { op: 'reroll' });
  const ledger2 = createRewardLedger(createRewardPolicy());
  const ok = redeemReward(ledger2, cup2, 'chance');
  assert.equal(ok.ok, true);
  assert.equal(ok.redemption.amount, DEFAULT_REWARD_TABLE.chance);
  assert.deepEqual(ok.redemption.lockSlots, ['d0']);
  assert.equal(rewardStatus(ledger2, cup2).remainingGrants, 0);
  // 资格用尽后第二次兑奖被拒
  assert.equal(redeemReward(ledger2, cup2, 'chance').code, 'NO_REWARD_GRANT');
});

check('J2 未先兑奖不允许撤回保留；兑奖后撤回解锁并退回资格', () => {
  const cup = createCup({ seed: 4706, clockMode: 'logical' });
  applyAction(cup, { op: 'openRoll' });
  applyAction(cup, { op: 'lock', slot: 0 });
  applyAction(cup, { op: 'reroll' });
  const ledger = createRewardLedger(createRewardPolicy());
  assert.equal(revokeRetention(ledger, cup, 0).code, 'REDEEM_FIRST');
  assert.equal(cup.locks[0], true, '撤回被拒时锁定位不变');

  redeemReward(ledger, cup, 'chance');
  const rv = revokeRetention(ledger, cup, 0);
  assert.equal(rv.ok, true);
  assert.equal(rv.refundedAmount, DEFAULT_REWARD_TABLE.chance);
  assert.equal(rv.grantsAfterRevoke, 1);
  assert.equal(rewardStatus(ledger, cup).remainingGrants, 1);
  // 不能撤回不属于本次留存的槽位
  const cup2 = createCup({ seed: 4706, clockMode: 'logical' });
  applyAction(cup2, { op: 'openRoll' });
  applyAction(cup2, { op: 'lock', slot: 0 });
  applyAction(cup2, { op: 'reroll' });
  const ledger2 = createRewardLedger(createRewardPolicy());
  redeemReward(ledger2, cup2, 'chance');
  assert.equal(revokeRetention(ledger2, cup2, 3).code, 'NOT_LOCKED');
});

check('J3 真实下一步奖励金额当场重算，不随历史缓存变化', () => {
  const cup = createCup({ seed: 4706, clockMode: 'logical' });
  applyAction(cup, { op: 'openRoll' });
  applyAction(cup, { op: 'lock', slot: 0 });
  applyAction(cup, { op: 'reroll' });
  const ledger = createRewardLedger(createRewardPolicy());
  const quote = nextRewardAmount(ledger, cup, 'chance');
  assert.equal(quote.amount, DEFAULT_REWARD_TABLE.chance);
  assert.deepEqual(quote.faces, [1, 3, 5, 1, 4]);
  assert.equal(quote.rerollsLeft, 1);
  assert.throws(() => nextRewardAmount(ledger, cup, 'not-a-category'));
});

check('J4 两条到达相同骰面组合的历史，仅 A 仍可兑奖（按真实金额+剩余重掷区分）', () => {
  const a = loadReward('reward-history-A');
  const b = loadReward('reward-history-B');
  const runA = runReference(a);
  const runB = runReference(b);
  assert.deepEqual(runA.finalFaces, runB.finalFaces);
  assert.deepEqual(runA.finalFaces, [1, 3, 5, 1, 4]);
  const ledgerA = createRewardLedger(createRewardPolicy());
  const ledgerB = createRewardLedger(createRewardPolicy());
  const d = distinguishHistories(
    { ledger: ledgerA, cup: runA.cup },
    { ledger: ledgerB, cup: runB.cup },
    'chance',
  );
  assert.equal(d.sameFaces, true);
  assert.equal(d.onlyOneRedeemable, true);
  assert.equal(d.historyA.redeemable, true);
  assert.equal(d.historyB.redeemable, false);
  assert.equal(d.historyA.rerollsLeft, 1);
  assert.equal(d.historyB.rerollsLeft, 0);
  assert.equal(d.historyA.lockCellCount, 1);
  assert.equal(d.historyB.lockCellCount, 0);
  // 两条历史的下一步奖励金额相同（同面），区分靠资格门槛与剩余重掷
  assert.equal(d.historyA.nextAmount, d.historyB.nextAmount);
  // B 直接兑奖被拒
  assert.equal(redeemReward(ledgerB, runB.cup, 'chance').code, a.rewardExpect.category ? 'RETAINED_DICE_REQUIRED' : 'RETAINED_DICE_REQUIRED');
});

check('J5 奖励场景夹具的固化期望与引擎重放一致', () => {
  for (const id of ['reward-history-A', 'reward-history-B']) {
    const input = loadReward(id);
    const r = runReference(input);
    assert.deepEqual(r.finalFaces, input.rewardExpect.finalFaces);
    assert.equal(getRerollsLeft(r.cup), input.rewardExpect.rerollsLeft);
    assert.deepEqual(r.lockCells.map((c) => c.slotId), input.rewardExpect.lockSlots);
    const ledger = createRewardLedger(createRewardPolicy());
    assert.equal(rewardStatus(ledger, r.cup).canRedeem, input.rewardExpect.canRedeem);
  }
});

check('J6 缺字段奖励场景按新说明补齐后通过；补齐前被识别', () => {
  const raw = loadReward('reward-missing-fields');
  assert.equal(raw.rewardExpect, undefined);
  const r = runReference(raw);
  // 维护动作：按真实重放补 rewardExpect
  const repaired = {
    ...raw,
    rewardExpect: {
      history: 'A-repaired',
      finalFaces: r.finalFaces,
      lockSlots: r.lockCells.map((c) => c.slotId),
      rerollsLeft: getRerollsLeft(r.cup),
      canRedeem: r.lockCells.length > 0,
      category: 'chance',
      nextRewardAmount: DEFAULT_REWARD_TABLE.chance,
    },
  };
  assert.equal(repaired.rewardExpect.finalFaces.join(','), '1,3,5,1,4');
  assert.equal(repaired.rewardExpect.rerollsLeft, 1);
  const ledger = createRewardLedger(createRewardPolicy());
  assert.equal(rewardStatus(ledger, r.cup).canRedeem, repaired.rewardExpect.canRedeem);
  assert.equal(redeemReward(ledger, r.cup, 'chance').ok, true);
});

// ---------- K. 可执行骰池配方：双策略核验 ----------

check('K1 配方形状校验报告缺字段（constraint、expect）', () => {
  const shape = validateRecipeShape(loadRecipe('recipe-missing-fields'));
  assert.equal(shape.ok, false);
  assert.deepEqual(shape.missingFields.sort(), ['constraint', 'expect']);
  // 完整配方形状校验通过
  assert.equal(validateRecipeShape(loadRecipe('recipe-two-locked')).ok, true);
});

check('K2 只锁两颗骰的配方：位图与身份重放都通过，锁格 d0=2、d2=2 且剩 1 次重掷', () => {
  const recipe = loadRecipe('recipe-two-locked');
  const v = verifyRecipe(recipe, { iterations: 30 });
  assert.equal(v.ok, true, JSON.stringify(v.problems));
  assert.equal(v.bitmap.lockedSlots.join(','), '0,2');
  assert.deepEqual(v.replay.lockCells.map((c) => c.slotId), ['d0', 'd2']);
  assert.deepEqual(v.replay.lockCells.map((c) => c.face), [2, 2]);
  assert.equal(v.replay.rerollsLeft, 1);
  assert.deepEqual(v.replay.faces, [2, 1, 2, 2, 3]);
  // 重掷建议与可消耗次数未错绑
  assert.deepEqual(v.replay.unlockedSlots, [1, 3, 4]);
});

check('K3 同面不同锁位的孪生配方：终面多集合相同，但锁定身份与重掷建议不同', () => {
  const A = loadRecipe('recipe-twin-face-A');
  const B = loadRecipe('recipe-twin-face-B');
  const cmp = compareSameFaceRecipes(A, B);
  assert.equal(cmp.sameFaceMultiset, true);
  assert.equal(cmp.distinctSuggestion, true);
  assert.equal(cmp.misbound, false);
  assert.deepEqual(cmp.a.lockedSlots, [0]);
  assert.deepEqual(cmp.b.lockedSlots, [2]);
  assert.deepEqual(cmp.a.unlockedSlots, [1, 2, 3, 4]);
  assert.deepEqual(cmp.b.unlockedSlots, [0, 1, 3, 4]);
  // 两者单独核验都通过
  assert.equal(verifyRecipe(A, { iterations: 20 }).ok, true);
  assert.equal(verifyRecipe(B, { iterations: 20 }).ok, true);
});

check('K4 同面错绑：锁位图编译漏检（盲区），身份重放必报锁位身份错绑', () => {
  const v = verifyRecipe(loadRecipe('recipe-misbound-twin'), { iterations: 20 });
  assert.equal(v.ok, false);
  assert.equal(v.bitmapBlindSpot, true, '位图无法区分同面不同锁位');
  assert.equal(v.bitmap.ok, true, '位图结构核验被同面蒙蔽');
  assert.ok(v.replay.problems.some((p) => p.includes('锁位身份错绑')));
  assert.ok(v.replay.problems.some((p) => p.includes('重掷建议错绑')));
  assert.ok(v.staleReferences.some((s) => s.kind === 'missing-lock-cell'));
  assert.ok(v.benchmark.replayOverBitmap > 1, '重放成本应高于位图编译');
  assert.equal(v.benchmark.chosenStrategy, 'identity-replay');
});

check('K5 陈旧引用定位：面值漂移与缺失锁格被逐条指出', () => {
  const recipe = loadRecipe('recipe-stale-reference');
  const replay = replayRecipe(recipe);
  const stale = findStaleReferences(recipe, replay);
  const kinds = stale.map((s) => s.kind).sort();
  assert.deepEqual(kinds, ['face-drift', 'face-drift', 'missing-lock-cell']);
  const d0 = stale.find((s) => s.ref === 'd0');
  assert.equal(d0.from, 9);
  assert.equal(d0.to, 2);
  const d4 = stale.find((s) => s.ref === 'd4');
  assert.equal(d4.kind, 'missing-lock-cell');
  const v = verifyRecipe(recipe, { iterations: 20 });
  assert.equal(v.ok, false);
});

check('K6 全锁定仍请求重掷的配方约束：空操作不动骰子、不消耗重掷（未动骰子点数稳定）', () => {
  const cup = createCup({ seed: 42, maxRerolls: 2, clockMode: 'logical' });
  applyAction(cup, { op: 'openRoll' });
  const before = cup.dice.map((d) => d.face);
  for (let i = 0; i < 5; i += 1) applyAction(cup, { op: 'lock', slot: i });
  const drawsBefore = cup.rng.draws;
  const res = applyAction(cup, { op: 'reroll' });
  assert.equal(res.noop, true);
  assert.deepEqual(cup.dice.map((d) => d.face), before);
  assert.equal(cup.rng.draws, drawsBefore);
  assert.equal(getRerollsLeft(cup), 2);
  assert.equal(cup.ledger.allLockedNoops, 1);
  // 配方化：全锁位图编译应判建议不可行（无未锁槽）
  const bitmap = compileLockBitmap({
    id: 'alllocked', title: 't', seed: 42,
    script: [],
    constraint: { lockBitmap: [true, true, true, true, true], rerollUnlockedSlots: [], rerollsConsumable: 0, usedRerolls: 0 },
    expect: { rerollsLeft: 2 },
  });
  assert.equal(bitmap.suggestionFeasible, false);
  assert.equal(bitmap.unlockedSlots.length, 0);
});

check('K7 双策略实测选型记录：身份重放为权威核验，位图仅快速预筛', () => {
  const v = verifyRecipe(loadRecipe('recipe-two-locked'), { iterations: 40 });
  assert.equal(v.benchmark.iterations, 40);
  assert.ok(v.benchmark.bitmapNsPerCheck > 0);
  assert.ok(v.benchmark.replayNsPerCheck > v.benchmark.bitmapNsPerCheck);
  assert.match(v.benchmark.choiceReason, /身份重放/);
});

// ---------- L. 端到端：奖励器与骰杯窗口状态机协同 ----------

check('L1 留存兑奖→撤回→再兑奖整链在同一骰杯上闭环', () => {
  const cup = createCup({ seed: 4706, clockMode: 'logical' });
  applyAction(cup, { op: 'openRoll' });
  applyAction(cup, { op: 'lock', slot: 0 });
  applyAction(cup, { op: 'reroll' });
  const ledger = createRewardLedger(createRewardPolicy({ grantsPerRound: 1 }));
  grantForRound(ledger, cup);
  const first = redeemReward(ledger, cup, 'chance');
  assert.equal(first.ok, true);
  assert.equal(rewardStatus(ledger, cup).canRedeem, false);
  const rv = revokeRetention(ledger, cup, 0);
  assert.equal(rv.ok, true);
  // 撤回后资格退回，可再兑
  const status = rewardStatus(ledger, cup);
  assert.equal(status.remainingGrants, 1);
  // 再次锁定后能重新兑奖
  applyAction(cup, { op: 'lock', slot: 0 });
  const second = redeemReward(ledger, cup, 'chance');
  assert.equal(second.ok, true);
  assert.equal(ledger.redeemedTotal, 2);
  assert.equal(ledger.revokedTotal, 1);
});

check('L2 配方 schema 与必填字段常量稳定，供维护者重建样例', () => {
  assert.equal(RECIPE_SCHEMA, 'dice-pool-recipe/v1');
  assert.deepEqual(REQUIRED_FIELDS, ['id', 'title', 'seed', 'script', 'constraint', 'expect']);
  for (const id of ['recipe-two-locked', 'recipe-sameface-lock-A', 'recipe-sameface-lock-B',
    'recipe-twin-face-A', 'recipe-twin-face-B', 'recipe-stale-reference', 'recipe-misbound-twin', 'recipe-missing-fields']) {
    const r = loadRecipe(id);
    assert.equal(r.schema, RECIPE_SCHEMA);
  }
});

// ---------- 运行器 ----------

export async function runAll({ silent = false } = {}) {
  const results = [];
  let passed = 0;
  for (const c of checks) {
    const t0 = Date.now();
    try {
      await c.fn();
      passed += 1;
      results.push({ name: c.name, ok: true, ms: Date.now() - t0 });
      if (!silent) console.log(`PASS  ${c.name}`);
    } catch (err) {
      results.push({ name: c.name, ok: false, ms: Date.now() - t0, error: err && err.stack ? err.stack : String(err) });
      if (!silent) console.log(`FAIL  ${c.name}\n      ${err && err.message}\n${(err && err.stack) || ''}`);
    }
  }
  const summary = { total: checks.length, passed, failed: checks.length - passed, results };
  if (!silent) console.log(`\n${passed}/${checks.length} maintenance checks passed`);
  return summary;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  runAll().then((s) => process.exit(s.failed === 0 ? 0 : 1));
}
