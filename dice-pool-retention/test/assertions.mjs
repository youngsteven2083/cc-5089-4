// 骰池保留 —— 可执行断言集。
// 直接运行: node test/assertions.mjs
// 覆盖：参考输入 vs 独立 Python 预言机、身份锁定、全锁定重掷、放弃反悔复原、
// 种子重放合法选项集、三模块独立、分值来源日志、轮末原子提交、项目文件恢复、
// 单输入变更并排核对、非法动作边界。

import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { runReference, leafDiff, legalSignature } from '../src/core/replay.mjs';
import { createCup, applyAction, legalOptions, readLockedCells, getRerollsLeft, subscribe } from '../src/core/cup.mjs';
import { evaluateCategory, evaluateAll, CATEGORIES } from '../src/core/scoring.mjs';
import { createRecordStore, createMemoryStorage, createLocalStorageAdapter, buildProjectFile, parseProjectFile, refetchLockedCells, STORAGE_KEY, PROJECT_KIND } from '../src/core/project.mjs';
import { createRng } from '../src/core/rng.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const readJson = (p) => JSON.parse(readFileSync(path.join(root, p), 'utf8'));

const refInput = readJson('test/reference-input.json');
const mutInput = readJson('test/mutation-input.json');
const allLockedInput = readJson('test/scenario-alllocked.json');
const undoInput = readJson('test/scenario-undo.json');
const expRef = readJson('test/expected-lock-cells.json');
const expMut = readJson('test/expected-mutation-lock-cells.json');
const expAllLocked = readJson('test/expected-alllocked.json');
const expUndo = readJson('test/expected-undo.json');

const checks = [];
export function check(name, fn) {
  checks.push({ name, fn });
}

const comparableCell = (c) => ({
  slotId: c.slotId, index: c.index, lockIdentity: c.lockIdentity ?? c.slotId,
  face: c.face, ownerPlayerId: c.ownerPlayerId, ownerName: c.ownerName,
  lockedSeq: c.lockedSeq, publicTick: c.publicTick, publicAt: c.publicAt,
});

function seededOpening(seed) {
  const cup = createCup({ seed, clockMode: 'logical' });
  applyAction(cup, { op: 'openRoll' });
  return cup;
}

// ---------- A. 参考输入 × 独立预言机 ----------

check('A1 参考输入结构合法且脚本顺序为 开局→锁d2→重掷→读锁格', () => {
  assert.equal(refInput.schema, 'dice-cup-reference-input/v1');
  assert.deepEqual(refInput.script.map((a) => a.op), ['openRoll', 'lock', 'reroll', 'readLockedCells']);
  assert.equal(refInput.script[1].slot, 2);
  const r = runReference(refInput);
  assert.equal(r.steps.length, 4);
  assert.equal(r.steps[0].ok, true);
});

check('A2 JS 开局五面与 Python 独立预言机逐位一致（含原始 LCG 状态）', () => {
  const r = runReference(refInput);
  assert.deepEqual(r.steps[0].resultSummary.faces, expRef.openingFaces);
  assert.deepEqual(r.cup.events[0].data.faces, expRef.opening.faces);
  const g = createRng(refInput.seed);
  const states = Array.from({ length: 5 }, () => g.nextState());
  assert.deepEqual(states, expRef.opening.states);
});

check('A3 重掷后五面与 RNG 游标（9 抽）和预言机一致', () => {
  const r = runReference(refInput);
  assert.deepEqual(r.finalFaces, expRef.finalFaces);
  assert.equal(r.rng.state, expRef.rngAfter.state);
  assert.equal(r.rng.draws, expRef.rngAfter.draws);
  assert.equal(r.rng.draws, 9); // 开局 5 + 重掷 4；锁定 d2 不抽数
});

check('A4 锁骰格预期值由独立 Python 另算，JS 实际输出逐字段匹配', () => {
  const r = runReference(refInput);
  assert.equal(r.lockCells.length, 1);
  assert.deepEqual(r.lockCells.map(comparableCell), expRef.lockedCells.map(comparableCell));
  assert.equal(r.lockCells[0].slotId, 'd2');
  assert.equal(r.lockCells[0].face, 3);
  assert.equal(r.lockCells[0].ownerPlayerId, 'P1');
  assert.equal(r.lockCells[0].ownerName, '玩家一');
  assert.equal(r.lockCells[0].lockedSeq, 2);
  assert.equal(r.lockCells[0].publicAt, 'T+0002');
});

check('A5 锁定一个骰面再重掷其余：d2 点数稳定，只验证会变动的骰位 [0,1,3,4]', () => {
  const r = runReference(refInput);
  assert.equal(r.finalFaces[2], expRef.openingFaces[2]); // 3 → 3
  const rerollResult = r.steps[2].resultSummary;
  assert.deepEqual(rerollResult.moved.map((m) => m.index), [0, 1, 3, 4]);
  assert.deepEqual(rerollResult.moved, expRef.rerolledPositions);
  assert.deepEqual(rerollResult.kept, [{ slotId: 'd2', index: 2, face: 3 }]);
  assert.deepEqual(expRef.stableLockedSlots, [{ slotId: 'd2', index: 2, openingFace: 3, finalFace: 3 }]);
});

check('A6 种子重放确定性：同输入两次重放，终态/锁格/合法选项集签名完全一致', () => {
  const a = runReference(refInput);
  const b = runReference(refInput);
  assert.deepEqual(b.finalFaces, a.finalFaces);
  assert.deepEqual(b.lockCells, a.lockCells);
  assert.deepEqual(b.rng, a.rng);
  assert.deepEqual(b.legalSignatures, a.legalSignatures);
  assert.equal(b.legalSignatures.length, a.legalSignatures.length);
});

check('A7 重放每一步的合法选项集符合规则（预算/锁定/可计分组合数）', () => {
  const r = runReference(refInput);
  const [s0, s1, s2, s3] = r.legalSets;
  assert.equal(s0.canOpenRoll, true);
  assert.equal(s0.canReroll, false); // 尚未开局
  assert.equal(s0.availableCategories.length, CATEGORIES.length);
  assert.equal(s1.canReroll, true);
  assert.equal(s1.rerollsLeft, 2);
  assert.deepEqual(s1.lockedSlots, []);
  assert.deepEqual(s2.lockedSlots, [2]);
  assert.equal(s2.allLocked, false);
  assert.equal(s2.unlockedCount, 4);
  assert.equal(s2.canReroll, true);
  assert.equal(s3.rerollsLeft, 1); // 一次有效重掷后剩 1 次
  assert.equal(s3.canWaive, true);
  assert.equal(s3.canRevokeWaive, false);
  assert.equal(s3.canScore, true);
});

// ---------- B. 全锁定仍请求重掷 ----------

check('B1 全锁定仍请求重掷：接受为空操作，未动骰子点数稳定，不扣预算不推进种子', () => {
  const cup = createCup({ seed: 42, maxRerolls: 2, clockMode: 'logical' });
  applyAction(cup, { op: 'openRoll' });
  const before = cup.dice.map((d) => d.face);
  for (let i = 0; i < 5; i += 1) applyAction(cup, { op: 'lock', slot: i });
  const rngBefore = cup.rng.snapshot();
  const ledgerBefore = { ...cup.ledger };

  const res = applyAction(cup, { op: 'reroll' });

  assert.equal(res.ok, true, '全锁定请求不应被拒绝');
  assert.equal(res.noop, true);
  assert.deepEqual(res.moved, []);
  assert.deepEqual(cup.dice.map((d) => d.face), before, '未动骰子的点数必须稳定');
  assert.deepEqual(cup.rng.snapshot(), rngBefore, '空操作不得抽取种子');
  assert.equal(cup.ledger.effectiveRerolls, ledgerBefore.effectiveRerolls);
  assert.equal(cup.ledger.allLockedNoops, 1);
  assert.equal(getRerollsLeft(cup), 2, '空操作不消耗重掷次数');
  assert.equal(readLockedCells(cup).length, 5);
  const last = cup.events[cup.events.length - 1];
  assert.equal(last.type, 'REROLL_ALL_LOCKED_NOOP');
  assert.match(last.message, /未动骰子的点数稳定/);
});

check('B2 全锁定空操作后解锁一枚再重掷：预算未被吞，只有新解锁骰位变动', () => {
  const cup = createCup({ seed: 42, maxRerolls: 2, clockMode: 'logical' });
  applyAction(cup, { op: 'openRoll' });
  const before = cup.dice.map((d) => d.face);
  for (let i = 0; i < 5; i += 1) applyAction(cup, { op: 'lock', slot: i });
  applyAction(cup, { op: 'reroll' }); // 全锁定空操作
  applyAction(cup, { op: 'unlock', slot: 3 });
  const res = applyAction(cup, { op: 'reroll' });
  assert.equal(res.ok, true);
  assert.equal(res.noop, false);
  assert.deepEqual(res.moved.map((m) => m.index), [3]);
  assert.equal(cup.ledger.effectiveRerolls, 1);
  assert.equal(getRerollsLeft(cup), 1);
  for (const i of [0, 1, 2, 4]) assert.equal(cup.dice[i].face, before[i], `锁定位 d${i} 必须保持`);
});

check('B3 项目附带的全锁定场景输入与 Python 预言机一致：五格锁骰格与稳定点数', () => {
  const r = runReference(allLockedInput);
  assert.deepEqual(r.lockCells.map(comparableCell), expAllLocked.lockedCells.map(comparableCell));
  assert.deepEqual(r.finalFaces, expAllLocked.finalFaces);
  assert.equal(r.lockCells.length, 5);
  assert.deepEqual(r.rng, expAllLocked.rngAfter); // 只有开局 5 抽，空重掷零抽数
  const noop = r.events.find((e) => e.type === 'REROLL_ALL_LOCKED_NOOP');
  assert.ok(noop);
  assert.match(noop.message, /未动骰子的点数稳定/);
});

// ---------- C. 放弃最后一次重掷又反悔 ----------

check('C1 放弃最后一次重掷后反悔：骰池与掷次账复原到同一轮', () => {
  const cup = createCup({ seed: refInput.seed, maxRerolls: 2, clockMode: 'logical' });
  applyAction(cup, { op: 'openRoll' });
  applyAction(cup, { op: 'lock', slot: 2 });
  applyAction(cup, { op: 'reroll' }); // 用掉 1 次，剩最后 1 次
  const before = {
    faces: cup.dice.map((d) => d.face),
    locks: [...cup.locks],
    provenance: cup.lockProvenance.map((p) => (p ? { ...p } : null)),
    ledger: { ...cup.ledger },
    rng: cup.rng.snapshot(),
    phase: cup.phase,
    player: cup.currentPlayerId,
  };
  assert.equal(getRerollsLeft(cup), 1);

  const waive = applyAction(cup, { op: 'waive' });
  assert.equal(waive.ok, true);
  assert.equal(cup.phase, 'scoring');
  assert.notEqual(cup.checkpoint, null);
  assert.equal(legalOptions(cup).canRevokeWaive, true);

  const revoke = applyAction(cup, { op: 'revoke' });
  assert.equal(revoke.ok, true);
  assert.equal(cup.phase, before.phase);
  assert.equal(cup.checkpoint, null);
  assert.equal(cup.currentPlayerId, before.player);
  assert.deepEqual(cup.dice.map((d) => d.face), before.faces);
  assert.deepEqual(cup.locks, before.locks);
  assert.deepEqual(cup.lockProvenance, before.provenance);
  assert.deepEqual(cup.ledger, before.ledger);
  assert.deepEqual(cup.rng.snapshot(), before.rng);
  assert.equal(getRerollsLeft(cup), 1, '最后一次重掷额度必须复原');
  const types = cup.events.map((e) => e.type);
  assert.ok(types.includes('WAIVE_REROLL') && types.includes('REVOKE_WAIVE'));
});

check('C2 放弃期间不预掷：种子游标不动、不存在未来重掷结果', () => {
  const cup = createCup({ seed: 7, maxRerolls: 2, clockMode: 'logical' });
  applyAction(cup, { op: 'openRoll' }); // 5 抽
  applyAction(cup, { op: 'lock', slot: 0 });
  applyAction(cup, { op: 'reroll' }); // 4 抽 -> 共 9
  assert.equal(cup.rng.draws, 9);
  applyAction(cup, { op: 'waive' });
  assert.equal(cup.rng.draws, 9, '放弃动作不得预抽最后一次重掷');
  assert.equal(cup.events.filter((e) => e.type === 'REROLL').length, 1);
  // 状态里没有任何“待揭晓”的骰面字段
  assert.equal(cup.dice.every((d) => Number.isInteger(d.face)), true);
  assert.equal(cup.ledger.effectiveRerolls, 1);
});

check('C3 反悔后补做最后重掷，与不经放弃的直走路径结果逐位一致', () => {
  const buildDirect = () => {
    const c = createCup({ seed: refInput.seed, maxRerolls: 2, clockMode: 'logical' });
    applyAction(c, { op: 'openRoll' });
    applyAction(c, { op: 'lock', slot: 2 });
    applyAction(c, { op: 'reroll' });
    return c;
  };
  const direct = buildDirect();
  const directLegal = legalSignature(legalOptions(direct));
  const directLast = applyAction(direct, { op: 'reroll' });

  const detour = buildDirect();
  applyAction(detour, { op: 'waive' });
  applyAction(detour, { op: 'revoke' });
  const detourLegal = legalSignature(legalOptions(detour));
  const detourLast = applyAction(detour, { op: 'reroll' });

  assert.equal(detourLegal, directLegal, '反悔复原后合法选项集与直走路径相同');
  assert.deepEqual(detour.dice.map((d) => d.face), direct.dice.map((d) => d.face));
  assert.deepEqual(detour.rng.snapshot(), direct.rng.snapshot());
  assert.deepEqual(detourLast.moved, directLast.moved);
});

check('C4 撤销场景脚本（waive→revoke→补掷）终态与独立预言机一致，锁骰格仍为 d2=3', () => {
  const r = runReference(undoInput);
  assert.deepEqual(r.finalFaces, expUndo.finalFaces);
  assert.deepEqual(r.lockCells.map(comparableCell), expUndo.lockedCells.map(comparableCell));
  assert.equal(r.lockCells[0].slotId, 'd2');
  assert.equal(r.lockCells[0].face, 3);
  assert.deepEqual(r.rng, expUndo.rngAfter); // 5 + 4 + 4 = 13 抽，waive/revoke 零抽数
  assert.deepEqual(r.events.map((e) => e.type), ['OPEN_ROLL', 'LOCK_DIE', 'REROLL', 'WAIVE_REROLL', 'REVOKE_WAIVE', 'REROLL']);
});

// ---------- D. 锁定身份而非面值 ----------

check('D1 同面值双骰只锁定被点槽位身份；孪生面值槽位仍会被重掷', () => {
  let seed = 1;
  let faces;
  for (; seed < 200000; seed += 1) {
    const c = seededOpening(seed);
    faces = c.dice.map((d) => d.face);
    const seen = new Set();
    let dup = null;
    for (const f of faces) {
      if (seen.has(f)) { dup = f; break; }
      seen.add(f);
    }
    if (dup !== null) break;
  }
  const dupFace = faces.find((f, i) => faces.indexOf(f) !== i);
  const twinIndices = faces.map((f, i) => (f === dupFace ? i : -1)).filter((i) => i >= 0);
  assert.ok(twinIndices.length >= 2);
  const lockedIndex = twinIndices[0];
  const twinIndex = twinIndices[1];

  const cup = createCup({ seed, clockMode: 'logical' });
  applyAction(cup, { op: 'openRoll' });
  applyAction(cup, { op: 'lock', slot: lockedIndex });
  const lockedFaceBefore = cup.dice[lockedIndex].face;
  assert.equal(cup.dice[twinIndex].face, lockedFaceBefore, '前提：两骰面值相同');

  const res = applyAction(cup, { op: 'reroll' });
  assert.equal(cup.dice[lockedIndex].face, lockedFaceBefore, '被锁身份点数不变');
  assert.ok(res.moved.every((m) => m.index !== lockedIndex));
  assert.ok(res.moved.some((m) => m.index === twinIndex), '同面值的另一身份未被连带锁定');
  assert.equal(readLockedCells(cup)[0].slotId, `d${lockedIndex}`);
  assert.equal(cup.lockProvenance[lockedIndex].playerId, 'P1');
});

check('D2 锁位引用支持槽位序号与 d{index} 身份字符串两种写法', () => {
  const cup = createCup({ seed: 11, clockMode: 'logical' });
  applyAction(cup, { op: 'openRoll' });
  assert.equal(applyAction(cup, { op: 'lock', slotId: 'd3' }).ok, true);
  assert.equal(cup.locks[3], true);
  assert.equal(applyAction(cup, { op: 'unlock', slot: 'd3' }).ok, true);
  assert.equal(cup.locks[3], false);
  const bad = applyAction(cup, { op: 'lock', slot: 'd9' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'BAD_SLOT');
});

// ---------- E. 三模块独立 + 分值来源 ----------

check('E1 判分模块独立于骰杯：13 个组合分值与来源算式正确', () => {
  assert.equal(CATEGORIES.length, 13);
  assert.equal(evaluateCategory('yahtzee', [6, 6, 6, 6, 6]).score, 50);
  assert.equal(evaluateCategory('fullHouse', [2, 2, 5, 5, 5]).score, 25);
  assert.equal(evaluateCategory('smallStraight', [1, 2, 3, 4, 6]).score, 30);
  assert.equal(evaluateCategory('largeStraight', [2, 3, 4, 5, 6]).score, 40);
  assert.equal(evaluateCategory('fourKind', [4, 4, 4, 4, 1]).score, 17);
  const tk = evaluateCategory('threeKind', [3, 3, 3, 5, 2]);
  assert.equal(tk.score, 16);
  assert.match(tk.formula, /3\+3\+3\+5\+2 = 16/);
  assert.match(tk.explanation, /d0、d1、d2/);
  assert.equal(evaluateCategory('ones', [1, 1, 2, 3, 4]).score, 2);
  assert.equal(evaluateCategory('chance', [1, 2, 3, 4, 5]).score, 15);
  assert.equal(evaluateCategory('yahtzee', [1, 2, 3, 4, 5]).score, 0);
  assert.equal(Object.keys(evaluateAll([1, 1, 1, 1, 1])).length, 13);
  assert.throws(() => evaluateCategory('chance', [1, 2, 3, 4, null]), /不能判分/);
});

check('E2 动作日志在轮末计分中解释每个分值来源（含锁骰格归属）', () => {
  const r = runReference(refInput); // 终态 [5,1,3,4,1]，d2=3 锁定，剩 1 次重掷
  const res = applyAction(r.cup, { op: 'score', category: 'chance' });
  assert.equal(res.ok, true);
  assert.equal(res.evaluation.score, 14);
  const commit = r.cup.events[r.cup.events.length - 1];
  assert.equal(commit.type, 'ROUND_END_COMMIT');
  assert.match(commit.message, /d0=5/);
  assert.match(commit.message, /d2=3/);
  assert.match(commit.message, /5\+1\+3\+4\+1=14/);
  assert.match(commit.message, /分值来源/);
  const entry = r.cup.retentionRegister.at(-1);
  assert.equal(entry.score.categoryId, 'chance');
  assert.equal(entry.score.score, 14);
  assert.equal(entry.score.matchedSlots.length, 5);
  assert.equal(r.cup.scorecards.P1.chance.score, 14);
});

check('E3 轮末同一提交同时落账保留骰面与掷次账，并轮换到下一玩家新一轮', () => {
  const r = runReference(refInput);
  const notifications = [];
  subscribe(r.cup, (cup) => notifications.push(cup.stateVersion));
  applyAction(r.cup, { op: 'score', category: 'threeKind' }); // [5,1,3,4,1] 无三条 -> 0
  const commit = r.cup.events.at(-1);
  assert.equal(commit.type, 'ROUND_END_COMMIT');
  const c = commit.data.commit;
  assert.equal(c.singleAtomicCommit, true);
  assert.equal(c.retentionRegisterAppended, true);
  assert.equal(c.ledgerReset, true);
  assert.equal(c.poolReset, true);
  assert.equal(c.newRerollsBudget, 2);

  const entry = r.cup.retentionRegister.at(-1);
  assert.deepEqual(entry.retainedFaces.map((f) => f.face), [5, 1, 3, 4, 1]);
  assert.equal(entry.lockCells.length, 1);
  assert.equal(entry.lockCells[0].slotId, 'd2');
  assert.equal(entry.lockCells[0].ownerPlayerId, 'P1');
  assert.equal(entry.ledgerAtEnd.effectiveRerolls, 1);
  assert.equal(entry.ledgerAtEnd.rerollsLeft, 1);

  // 提交后的活状态：新一轮、新玩家、未掷骰、预算复原
  assert.equal(r.cup.round, 2);
  assert.equal(r.cup.currentPlayerId, 'P2');
  assert.equal(r.cup.phase, 'await-open');
  assert.deepEqual(r.cup.dice.map((d) => d.face), [null, null, null, null, null]);
  assert.ok(r.cup.locks.every((v) => v === false));
  assert.ok(r.cup.lockProvenance.every((p) => p === null));
  assert.equal(r.cup.ledger.effectiveRerolls, 0);
  assert.equal(getRerollsLeft(r.cup), 2);
  assert.equal(r.cup.checkpoint, null);
  // 计分提交只触发一次监听通知（提交函数末尾统一 emit，外部看不到半提交态）
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0], r.cup.stateVersion);
});

check('E4 记分卡按玩家独立：P1 已用组合在 P1 下一轮不可再选，P2 不受影响', () => {
  const cup = createCup({ seed: refInput.seed, clockMode: 'logical' });
  applyAction(cup, { op: 'openRoll' });
  applyAction(cup, { op: 'score', category: 'chance' }); // P1 第1轮
  assert.equal(cup.currentPlayerId, 'P2');
  applyAction(cup, { op: 'openRoll' });
  const p2Legal = legalOptions(cup);
  assert.ok(p2Legal.availableCategories.includes('chance'));
  applyAction(cup, { op: 'score', category: 'ones' }); // P2 第2轮
  assert.equal(cup.currentPlayerId, 'P1');
  applyAction(cup, { op: 'openRoll' });
  const p1Legal = legalOptions(cup);
  assert.ok(!p1Legal.availableCategories.includes('chance'), 'P1 的 chance 已记分');
  assert.ok(p1Legal.availableCategories.includes('ones'), 'ones 是 P2 用的，不影响 P1');
  const reused = applyAction(cup, { op: 'score', category: 'chance' });
  assert.equal(reused.ok, false);
  assert.equal(reused.code, 'CATEGORY_USED');
  assert.equal(cup.retentionRegister.length, 2);
  assert.deepEqual(cup.retentionRegister.map((r) => r.playerId), ['P1', 'P2']);
});

// ---------- F. 项目文件 / 桌面重开恢复 ----------

check('F1 项目文件构建与解析往返保持记录与锁骰格', () => {
  const r = runReference(refInput);
  const record = { id: 'rec-main', title: refInput.title, referenceInput: refInput, actualLockCells: r.lockCells };
  const file = buildProjectFile({ records: [record], selectedRecordId: 'rec-main', source: 'assertion' });
  const text = JSON.stringify(file);
  const parsed = parseProjectFile(text);
  assert.equal(parsed.kind, PROJECT_KIND);
  assert.equal(parsed.selectedRecordId, 'rec-main');
  assert.equal(parsed.records[0].actualLockCells[0].face, 3);
  assert.deepEqual(parsed.records[0].actualLockCells[0].slotId, 'd2');
});

check('F2 记录仓库持久化：重开桌面（新仓库实例 + 同一存储）恢复所选记录并再取锁骰格', () => {
  const storage = createMemoryStorage();
  const store1 = createRecordStore(storage);
  const r = runReference(refInput);
  store1.upsertRecord({ id: 'rec-main', title: refInput.title, referenceInput: refInput, actualLockCells: r.lockCells });
  store1.selectRecord('rec-main');
  assert.ok(storage.getItem(STORAGE_KEY).includes('dice-pool-retention-project'));

  const store2 = createRecordStore(storage); // 模拟虚拟桌面重开
  assert.equal(store2.selectedId(), 'rec-main');
  const selected = store2.getSelected();
  assert.equal(selected.id, 'rec-main');
  const refetch = refetchLockedCells(selected, runReference);
  assert.equal(refetch.replayOk, true);
  assert.deepEqual(refetch.lockCells, selected.actualLockCells);
  assert.equal(refetch.lockCells[0].face, 3);
  assert.deepEqual(refetch.rng, expRef.rngAfter);
});

check('F3 浏览器 localStorage 适配器与内存仓库行为一致', () => {
  const fakeLs = new Map();
  const ls = { getItem: (k) => (fakeLs.has(k) ? fakeLs.get(k) : null), setItem: (k, v) => fakeLs.set(k, String(v)), removeItem: (k) => fakeLs.delete(k) };
  const adapter = createLocalStorageAdapter(ls);
  const store = createRecordStore(adapter, 'test.key');
  store.upsertRecord({ id: 'r1', referenceInput: refInput });
  const reopened = createRecordStore(createLocalStorageAdapter(ls), 'test.key');
  assert.equal(reopened.selectedId(), 'r1');
  assert.equal(reopened.getRecord('r1').id, 'r1');
});

check('F4 随项目保存的 project/dice-pool-retention.scenario.json 与当前引擎重放一致', () => {
  const projectPath = path.join(root, 'project', 'dice-pool-retention.scenario.json');
  assert.ok(existsSync(projectPath), '项目文件应由 scripts/verify.mjs 生成');
  const project = parseProjectFile(readFileSync(projectPath, 'utf8'));
  assert.equal(project.kind, PROJECT_KIND);
  const selected = project.records.find((r) => r.id === project.selectedRecordId) ?? project.records[0];
  const replay = runReference(selected.referenceInput);
  assert.deepEqual(replay.lockCells.map(comparableCell), selected.actualLockCells.map(comparableCell));
  const mutationRecord = project.records.find((r) => r.id === 'rec-mutation-seed');
  assert.ok(mutationRecord, '项目文件应包含单输入变更对照记录');
  const mutReplay = runReference(mutationRecord.referenceInput);
  assert.deepEqual(mutReplay.lockCells.map(comparableCell), mutationRecord.actualLockCells.map(comparableCell));
});

// ---------- G. 只改一处输入的并排核对 ----------

check('G1 变更输入与参考输入仅 seed 一个叶子不同', () => {
  const diffs = leafDiff(refInput, mutInput);
  assert.deepEqual(diffs.map((d) => d.path), ['seed']);
  assert.equal(diffs[0].from, 20261205);
  assert.equal(diffs[0].to, 20261206);
});

check('G2 变更侧锁骰格符合其独立预言机，并排数据可核对', () => {
  const rm = runReference(mutInput);
  assert.deepEqual(rm.lockCells.map(comparableCell), expMut.lockedCells.map(comparableCell));
  assert.equal(rm.lockCells[0].face, 2); // 新种子开局 d2=2，锁定保持
  assert.deepEqual(rm.finalFaces, expMut.finalFaces);
  // 接收重掷抽数的位置固定为未锁升序 [0,1,3,4]
  assert.deepEqual(rm.steps[2].resultSummary.moved.map((m) => m.index), [0, 1, 3, 4]);
  // 但“面值实际变化”的只有 d1,d3（d0 4→4、d4 4→4 抽到同值）
  assert.deepEqual(expMut.valueChangedSlots.map((s) => s.index), [1, 3]);
  assert.deepEqual(expMut.rerolledPositions.map((s) => s.index), [0, 1, 3, 4]);
});

check('G3 两侧锁骰格并排：同一锁定身份 d2、同一玩家/时点，面值随唯一种子输入变化', () => {
  const a = runReference(refInput);
  const b = runReference(mutInput);
  const rowA = a.lockCells[0];
  const rowB = b.lockCells[0];
  assert.equal(rowA.slotId, rowB.slotId);
  assert.equal(rowA.ownerPlayerId, rowB.ownerPlayerId);
  assert.equal(rowA.lockedSeq, rowB.lockedSeq);
  assert.notEqual(rowA.face, rowB.face);
  assert.equal(rowA.face, expRef.lockedCells[0].face);
  assert.equal(rowB.face, expMut.lockedCells[0].face);
});

// ---------- H. 边界与动作日志 ----------

check('H1 非法动作返回错误码且不改变骰池/掷次账', () => {
  const cup = createCup({ seed: 5, maxRerolls: 1, clockMode: 'logical' });
  const early = applyAction(cup, { op: 'reroll' });
  assert.equal(early.ok, false);
  assert.equal(early.code, 'OPEN_REQUIRED');
  const lockedBeforeOpen = applyAction(cup, { op: 'lock', slot: 0 });
  assert.equal(lockedBeforeOpen.ok, false);
  assert.equal(lockedBeforeOpen.code, 'LOCK_NOT_ALLOWED');

  applyAction(cup, { op: 'openRoll' });
  applyAction(cup, { op: 'lock', slot: 0 });
  applyAction(cup, { op: 'reroll' }); // 用尽唯一重掷
  const snapshot = cup.rng.snapshot();
  const exhausted = applyAction(cup, { op: 'reroll' });
  assert.equal(exhausted.ok, false);
  assert.equal(exhausted.code, 'NO_REROLLS_LEFT');
  assert.deepEqual(cup.rng.snapshot(), snapshot);
  assert.equal(getRerollsLeft(cup), 0);

  const badCat = applyAction(cup, { op: 'score', category: 'not-a-category' });
  assert.equal(badCat.ok, false);
  assert.equal(badCat.code, 'UNKNOWN_CATEGORY');
});

check('H2 本轮动作日志次序连续、类型齐全、每条带来源数据', () => {
  const r = runReference(refInput);
  assert.deepEqual(r.events.map((e) => e.seq), [1, 2, 3]);
  assert.deepEqual(r.events.map((e) => e.type), ['OPEN_ROLL', 'LOCK_DIE', 'REROLL']);
  for (const e of r.events) {
    assert.equal(e.round, 1);
    assert.equal(e.playerId, 'P1');
    assert.ok(typeof e.message === 'string' && e.message.length > 0);
    assert.ok(e.data && typeof e.data === 'object');
  }
  assert.match(r.events[2].message, /d2=3/);
});

check('H3 空项目仓库与损坏存储可安全初始化', () => {
  const store = createRecordStore(createMemoryStorage());
  assert.deepEqual(store.records(), []);
  assert.equal(store.getSelected(), null);
  const broken = createRecordStore({ getItem: () => '{not json', setItem() {}, removeItem() {} });
  assert.deepEqual(broken.records(), []);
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
  if (!silent) console.log(`\n${passed}/${checks.length} checks passed`);
  return summary;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  runAll().then((s) => process.exit(s.failed === 0 ? 0 : 1));
}
