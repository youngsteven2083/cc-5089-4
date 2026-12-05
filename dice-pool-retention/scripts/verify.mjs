// 一键验证与产物生成：
//   1) 调用独立 Python 预言机生成两份锁骰格预期；
//   2) 用 JS 引擎重放，生成 output/side-by-side.{json,md} 与 output/canonical-trace.json；
//   3) 保存项目文件 project/dice-pool-retention.scenario.json（桌面重开后恢复它）；
//   4) 执行 test/assertions.mjs，把断言输出与实际锁骰格写入 output/actual-output.txt。
// 运行: npm test  或  node scripts/verify.mjs

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runReference, leafDiff } from '../src/core/replay.mjs';
import { buildProjectFile } from '../src/core/project.mjs';
import { applyAction } from '../src/core/cup.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'output');
const projectDir = path.join(root, 'project');
mkdirSync(outDir, { recursive: true });
mkdirSync(projectDir, { recursive: true });

const readJson = (p) => JSON.parse(readFileSync(path.join(root, p), 'utf8'));
const writeText = (p, text) => {
  writeFileSync(path.join(root, p), text, 'utf8');
  console.log(`written ${p}`);
};

function runOracle(inputRel, expectedRel) {
  const proc = spawnSync('python3', ['-I', path.join(root, 'tools/oracle.py'), path.join(root, inputRel), path.join(root, expectedRel)], { encoding: 'utf8' });
  if (proc.status !== 0) {
    console.error(proc.stdout, proc.stderr);
    throw new Error(`Python 预言机失败: ${inputRel}`);
  }
  return proc.stdout.trim();
}

const oracleLog = [
  runOracle('test/reference-input.json', 'test/expected-lock-cells.json'),
  runOracle('test/mutation-input.json', 'test/expected-mutation-lock-cells.json'),
  runOracle('test/scenario-alllocked.json', 'test/expected-alllocked.json'),
  runOracle('test/scenario-undo.json', 'test/expected-undo.json'),
].join('\n');

const refInput = readJson('test/reference-input.json');
const mutInput = readJson('test/mutation-input.json');
const allLockedInput = readJson('test/scenario-alllocked.json');
const undoInput = readJson('test/scenario-undo.json');
const expRef = readJson('test/expected-lock-cells.json');
const expMut = readJson('test/expected-mutation-lock-cells.json');
const expAll = readJson('test/expected-alllocked.json');
const expUndo = readJson('test/expected-undo.json');

const refRun = runReference(refInput);
const mutRun = runReference(mutInput);
const allRun = runReference(allLockedInput);
const undoRun = runReference(undoInput);

// 维护任务新增记录：可执行配方与奖励场景统一转成桌面可重放的项目记录。
function buildMaintenanceRecords() {
  const recipeIds = [
    'recipe-two-locked',
    'recipe-twin-face-A',
    'recipe-twin-face-B',
    'recipe-sameface-lock-A',
    'recipe-sameface-lock-B',
    'recipe-misbound-twin',
    'recipe-stale-reference',
    'recipe-missing-fields-repaired',
  ];
  const records = recipeIds.map((id) => {
    const recipe = readJson(`test/recipes/${id}.json`);
    const run = runReference(recipe);
    return {
      id: `rec-${id}`,
      title: recipe.title,
      scenario: `recipe:${id}`,
      createdAt: new Date().toISOString(),
      referenceInput: recipe,
      actualLockCells: run.lockCells.map(cellBrief),
      actualFinalFaces: run.finalFaces,
      rng: run.rng,
      recipeConstraint: recipe.constraint,
      recipeExpect: recipe.expect,
    };
  });
  for (const id of ['reward-history-A', 'reward-history-B']) {
    const input = readJson(`test/reward/${id}.json`);
    const run = runReference(input);
    records.push({
      id: `rec-${id}`,
      title: input.title,
      scenario: `reward:${id}`,
      createdAt: new Date().toISOString(),
      referenceInput: input,
      actualLockCells: run.lockCells.map(cellBrief),
      actualFinalFaces: run.finalFaces,
      rng: run.rng,
      rewardExpect: input.rewardExpect,
    });
  }
  return records;
}

const cellBrief = (c) => ({
  slotId: c.slotId, index: c.index, lockIdentity: c.lockIdentity ?? c.slotId,
  face: c.face, ownerPlayerId: c.ownerPlayerId, ownerName: c.ownerName,
  lockedSeq: c.lockedSeq, publicTick: c.publicTick ?? c.lockedSeq, publicAt: c.publicAt,
});

const diffs = leafDiff(refInput, mutInput);
const sideBySide = {
  generatedAt: new Date().toISOString(),
  rule: '两个输入仅允许一处叶子差异；本次差异如下',
  leafDiffs: diffs,
  inputs: {
    A_reference: { file: 'test/reference-input.json', seed: refInput.seed },
    B_single_change: { file: 'test/mutation-input.json', seed: mutInput.seed },
  },
  rows: [
    { item: '唯一变更输入', A: `seed=${refInput.seed}`, B: `seed=${mutInput.seed}` },
    { item: '锁定格位（身份）', A: refRun.lockCells.map(cellBrief), B: mutRun.lockCells.map(cellBrief) },
    { item: '所属玩家 / 公开时点', A: `${refRun.lockCells[0].ownerName} / seq${refRun.lockCells[0].lockedSeq} / ${refRun.lockCells[0].publicAt}`, B: `${mutRun.lockCells[0].ownerName} / seq${mutRun.lockCells[0].lockedSeq} / ${mutRun.lockCells[0].publicAt}` },
    { item: '锁骰格实际面值（JS）', A: refRun.lockCells[0].face, B: mutRun.lockCells[0].face },
    { item: '锁骰格预期面值（Python 独立预言机）', A: expRef.lockedCells[0].face, B: expMut.lockedCells[0].face },
    { item: '开局五面', A: expRef.openingFaces, B: expMut.openingFaces },
    { item: '重掷后五面', A: refRun.finalFaces, B: mutRun.finalFaces },
    { item: '接收重掷抽数的骰位', A: expRef.rerolledPositions.map((s) => s.slotId), B: expMut.rerolledPositions.map((s) => s.slotId) },
    { item: '面值实际发生变化的骰位', A: expRef.valueChangedSlots.map((s) => `${s.slotId}:${s.from}→${s.to}`), B: expMut.valueChangedSlots.map((s) => `${s.slotId}:${s.from}→${s.to}`) },
    { item: 'RNG 终态 / 抽数', A: `${refRun.rng.state} / ${refRun.rng.draws}`, B: `${mutRun.rng.state} / ${mutRun.rng.draws}` },
    { item: '锁骰格逐字段匹配预言机', A: JSON.stringify(refRun.lockCells.map(cellBrief)) === JSON.stringify(expRef.lockedCells.map(cellBrief)), B: JSON.stringify(mutRun.lockCells.map(cellBrief)) === JSON.stringify(expMut.lockedCells.map(cellBrief)) },
  ],
  allLockedScenario: {
    input: 'test/scenario-alllocked.json',
    expected: expAll.lockedCells.map(cellBrief),
    actual: allRun.lockCells.map(cellBrief),
    noopEvent: allRun.events.find((e) => e.type === 'REROLL_ALL_LOCKED_NOOP')?.message ?? null,
    facesStable: JSON.stringify(allRun.finalFaces) === JSON.stringify(expAll.finalFaces),
  },
  undoScenario: {
    input: 'test/scenario-undo.json',
    expectedFinalFaces: expUndo.finalFaces,
    actualFinalFaces: undoRun.finalFaces,
    eventTypes: undoRun.events.map((e) => e.type),
    finalLockCells: undoRun.lockCells.map(cellBrief),
  },
};

writeText('output/side-by-side.json', JSON.stringify(sideBySide, null, 2) + '\n');

const md = [];
md.push('# 锁骰格并排核对（只改可重复使用骰杯的一处输入）');
md.push('');
md.push(`生成时间：${sideBySide.generatedAt}`);
md.push('');
md.push(`- 输入 A：\`test/reference-input.json\`，seed=${refInput.seed}`);
md.push(`- 输入 B：\`test/mutation-input.json\`，seed=${mutInput.seed}`);
md.push(`- 叶子差异（必须恰好一处）：\`${diffs.map((d) => `${d.path}: ${JSON.stringify(d.from)} → ${JSON.stringify(d.to)}`).join('；')}\``);
md.push('');
md.push('| 核对项 | A 参考输入 | B 仅改 seed |');
md.push('| --- | --- | --- |');
for (const row of sideBySide.rows) {
  const fmt = (v) => (typeof v === 'object' ? '`' + JSON.stringify(v) + '`' : String(v));
  md.push(`| ${row.item} | ${fmt(row.A)} | ${fmt(row.B)} |`);
}
md.push('');
md.push('## 附加：全锁定仍请求重掷');
md.push('');
md.push(`- 预期结论：未动骰子的点数稳定；实际五面 ${JSON.stringify(allRun.finalFaces)}，预言机 ${JSON.stringify(expAll.finalFaces)}，一致=${sideBySide.allLockedScenario.facesStable}`);
md.push(`- 日志：${sideBySide.allLockedScenario.noopEvent}`);
md.push('');
md.push('## 附加：放弃最后一次重掷又反悔');
md.push('');
md.push(`- 事件次序：${sideBySide.undoScenario.eventTypes.join(' → ')}`);
md.push(`- 复原后继续最后重掷的终态：实际 ${JSON.stringify(sideBySide.undoScenario.actualFinalFaces)}，预言机 ${JSON.stringify(sideBySide.undoScenario.expectedFinalFaces)}`);
md.push(`- 最终锁骰格：${JSON.stringify(sideBySide.undoScenario.finalLockCells)}`);
md.push('');
writeText('output/side-by-side.md', md.join('\n'));

const trace = {
  generatedAt: sideBySide.generatedAt,
  reference: {
    input: refInput,
    oracleExpected: expRef,
    actualLockCells: refRun.lockCells.map(cellBrief),
    actualFinalFaces: refRun.finalFaces,
    rng: refRun.rng,
    events: refRun.events,
    steps: refRun.steps.map((s) => ({ action: s.action, ok: s.ok, resultSummary: s.resultSummary })),
  },
  mutation: {
    input: mutInput,
    oracleExpected: expMut,
    actualLockCells: mutRun.lockCells.map(cellBrief),
    actualFinalFaces: mutRun.finalFaces,
    rng: mutRun.rng,
  },
  allLocked: {
    input: allLockedInput,
    oracleExpected: expAll,
    actualLockCells: allRun.lockCells.map(cellBrief),
    actualFinalFaces: allRun.finalFaces,
    events: allRun.events.map((e) => ({ seq: e.seq, type: e.type, message: e.message, data: e.data })),
  },
  undoRegret: {
    input: undoInput,
    oracleExpected: expUndo,
    actualLockCells: undoRun.lockCells.map(cellBrief),
    actualFinalFaces: undoRun.finalFaces,
    events: undoRun.events.map((e) => ({ seq: e.seq, type: e.type, message: e.message, data: e.data })),
  },
};
writeText('output/canonical-trace.json', JSON.stringify(trace, null, 2) + '\n');

// 项目文件：桌面虚拟环境重开后从 localStorage 恢复所选记录；
// 首次启动若 localStorage 为空，web/desktop.js 会 fetch 本文件并入仓库。
const project = buildProjectFile({
  selectedRecordId: 'rec-main',
  source: 'scripts/verify.mjs',
  records: [
    {
      id: 'rec-main',
      title: refInput.title,
      scenario: 'lock-one-reroll-rest',
      createdAt: new Date().toISOString(),
      referenceInput: refInput,
      oracleExpected: expRef,
      actualLockCells: refRun.lockCells.map(cellBrief),
      actualFinalFaces: refRun.finalFaces,
      rng: refRun.rng,
      sideBySideWith: 'rec-mutation-seed',
    },
    {
      id: 'rec-mutation-seed',
      title: '单输入变更对照：仅 seed 改为 20261206',
      scenario: 'single-input-mutation',
      createdAt: new Date().toISOString(),
      referenceInput: mutInput,
      oracleExpected: expMut,
      actualLockCells: mutRun.lockCells.map(cellBrief),
      actualFinalFaces: mutRun.finalFaces,
      rng: mutRun.rng,
      differsFrom: 'rec-main',
      leafDiffs: diffs,
    },
    {
      id: 'rec-all-locked',
      title: '附加测试：全锁定仍请求重掷',
      scenario: 'all-locked-reroll',
      createdAt: new Date().toISOString(),
      referenceInput: allLockedInput,
      oracleExpected: expAll,
      actualLockCells: allRun.lockCells.map(cellBrief),
      actualFinalFaces: allRun.finalFaces,
      expectedConclusion: '未动骰子的点数稳定',
    },
    {
      id: 'rec-undo-regret',
      title: '附加测试：放弃最后一次重掷又反悔复原同一轮',
      scenario: 'waive-revoke-restore',
      createdAt: new Date().toISOString(),
      referenceInput: undoInput,
      oracleExpected: expUndo,
      actualLockCells: undoRun.lockCells.map(cellBrief),
      actualFinalFaces: undoRun.finalFaces,
      eventTypes: undoRun.events.map((e) => e.type),
    },
    ...buildMaintenanceRecords(),
  ],
});
writeText('project/dice-pool-retention.scenario.json', JSON.stringify(project, null, 2) + '\n');

// 执行可执行断言（独立进程，等价于直接 node test/assertions.mjs）。
const assertionProc = spawnSync('node', [path.join(root, 'test/assertions.mjs')], { encoding: 'utf8' });
const assertionOutput = [assertionProc.stdout, assertionProc.stderr].filter(Boolean).join('\n');
process.stdout.write(assertionOutput);

const actualOutput = [];
actualOutput.push('============================================================');
actualOutput.push(' 骰池保留 · 可重复使用骰杯 —— 可执行断言与实际输出');
actualOutput.push(` 生成时间: ${new Date().toISOString()}`);
actualOutput.push(` Node: ${process.version} | Python: ${spawnSync('python3', ['--version'], { encoding: 'utf8' }).stdout.trim()}`);
actualOutput.push('============================================================');
actualOutput.push('');
actualOutput.push('## 1. 独立 Python 预言机输出（tools/oracle.py）');
actualOutput.push(oracleLog);
actualOutput.push('');
actualOutput.push('## 2. 锁骰格实际输出（JS 引擎当场读出）');
for (const [label, run, expected] of [
  ['A 参考输入 seed=20261205', refRun, expRef],
  ['B 单输入变更 seed=20261206', mutRun, expMut],
  ['C 全锁定请求重掷 seed=42', allRun, expAll],
  ['D 放弃→反悔→补重掷 seed=20261205', undoRun, expUndo],
]) {
  actualOutput.push(`--- ${label} ---`);
  actualOutput.push(`actual lockCells: ${JSON.stringify(run.lockCells.map(cellBrief), null, 2)}`);
  actualOutput.push(`oracle lockCells: ${JSON.stringify(expected.lockedCells.map(cellBrief), null, 2)}`);
  actualOutput.push(`finalFaces: ${JSON.stringify(run.finalFaces)} | rng: ${JSON.stringify(run.rng)}`);
  actualOutput.push('');
}
actualOutput.push('## 3. 单输入并排核对（output/side-by-side.md）');
actualOutput.push(md.join('\n'));
actualOutput.push('');
actualOutput.push('## 4. 可执行断言结果（node test/assertions.mjs）');
actualOutput.push(assertionOutput.trimEnd());
actualOutput.push('');
actualOutput.push(`## 5. 产物清单`);
for (const f of ['test/reference-input.json', 'test/mutation-input.json', 'test/scenario-alllocked.json', 'test/scenario-undo.json', 'test/expected-lock-cells.json', 'test/expected-mutation-lock-cells.json', 'test/expected-alllocked.json', 'test/expected-undo.json', 'test/assertions.mjs', 'tools/oracle.py', 'output/side-by-side.json', 'output/side-by-side.md', 'output/canonical-trace.json', 'project/dice-pool-retention.scenario.json']) {
  actualOutput.push(`  - ${f} ${existsSync(path.join(root, f)) ? 'OK' : 'MISSING'}`);
}
writeText('output/actual-output.txt', actualOutput.join('\n') + '\n');

if (assertionProc.status !== 0) {
  console.error('\nverify: 断言存在失败，详见 output/actual-output.txt');
  process.exit(1);
}
console.log('\nverify: 全部通过；实际输出已写入 output/actual-output.txt');
