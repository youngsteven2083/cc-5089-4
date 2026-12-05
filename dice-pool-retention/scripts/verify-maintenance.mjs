// 维护任务一键核查与产物生成：
//   1) 穷举 6^5 骰池，校正组合例题概率与并列最高分；
//   2) 跑回合奖励器（先留存兑奖、再撤回、同面历史甄别）；
//   3) 双策略核验全部可执行配方，实测锁位图编译 vs 身份重放并固化选型；
//   4) 定位陈旧引用、验证缺字段起点与修正后版本；
//   5) 执行 test/assertions-maintenance.mjs，写出 output/maintenance-report.{json,md}。
// 运行: node scripts/verify-maintenance.mjs

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { categoryProbabilities, tiedHighestStats, validateComboExample, scoreTable } from '../src/core/enumerate.mjs';
import { verifyRecipe, compareSameFaceRecipes, validateRecipeShape } from '../src/core/recipe.mjs';
import { runAll as runMaintenanceChecks } from '../test/assertions-maintenance.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'output');
mkdirSync(outDir, { recursive: true });

const readJson = (p) => JSON.parse(readFileSync(path.join(root, p), 'utf8'));
const writeText = (p, text) => {
  writeFileSync(path.join(root, p), text, 'utf8');
  console.log(`written ${p}`);
};

// ---- 1. 穷举概率与组合例题校正 ----
const prob = categoryProbabilities();
const ties = tiedHighestStats();
const combos = readJson('test/combo-examples.json');
const comboReport = combos.examples.map((ex) => {
  const v = validateComboExample(ex);
  const table = scoreTable(ex.exampleFaces);
  return {
    id: ex.id,
    categoryId: ex.categoryId,
    exampleFaces: ex.exampleFaces,
    exhaustive: v.exhaustive ?? null,
    topCategories: table.topCategories.map((r) => r.categoryId),
    topIsUnique: table.topCategories.length === 1,
    ok: v.ok,
    knownStale: ex.knownStale === true,
    problems: v.problems,
    fixes: v.fixes,
  };
});

// ---- 2/3. 配方双策略核验 ----
const recipeDir = path.join(root, 'test/recipes');
const recipeFiles = readdirSync(recipeDir).filter((f) => f.endsWith('.json')).sort();
const recipeReports = recipeFiles.map((f) => {
  const recipe = readJson(`test/recipes/${f}`);
  const shape = validateRecipeShape(recipe);
  if (!shape.ok) {
    return { file: f, recipeId: recipe.id ?? null, ok: false, shape, staleReferences: [], problems: shape.problems };
  }
  const v = verifyRecipe(recipe, { iterations: 200 });
  return {
    file: f,
    recipeId: recipe.id,
    ok: v.ok,
    bitmapBlindSpot: v.bitmapBlindSpot,
    bitmapPassed: v.bitmap.ok,
    replayPassed: v.replay.ok,
    staleReferences: v.staleReferences,
    problems: v.problems,
    benchmark: v.benchmark,
  };
});

// 同面孪生对照与错绑实证
const twinA = readJson('test/recipes/recipe-twin-face-A.json');
const twinB = readJson('test/recipes/recipe-twin-face-B.json');
const twinCompare = compareSameFaceRecipes(twinA, twinB);
const misbound = recipeReports.find((r) => r.recipeId === 'recipe-misbound-twin');

// 选型基准：聚合健康配方的耗时，固化“据实测选定”的依据
const healthy = recipeReports.filter((r) => r.benchmark);
const benchSummary = healthy.length ? {
  samples: healthy.length,
  bitmapNsPerCheckAvg: Number((healthy.reduce((s, r) => s + r.benchmark.bitmapNsPerCheck, 0) / healthy.length).toFixed(1)),
  replayNsPerCheckAvg: Number((healthy.reduce((s, r) => s + r.benchmark.replayNsPerCheck, 0) / healthy.length).toFixed(1)),
  replayOverBitmapAvg: Number((healthy.reduce((s, r) => s + r.benchmark.replayOverBitmap, 0) / healthy.length).toFixed(2)),
  chosenStrategy: 'identity-replay',
  bitmapRole: 'fast-pre-filter',
  reason: healthy[0].benchmark.choiceReason,
} : null;

const report = {
  generatedAt: new Date().toISOString(),
  exhaustion: {
    orderedOutcomes: prob.total,
    tiedHighestOutcomes: ties.tieGroups.reduce((n, g) => n + g.count, 0),
    tieGroups: ties.tieGroups,
    probabilities: Object.fromEntries(Object.entries(prob.stats).map(([id, s]) => [
      id,
      { hit: s.hit, probability: Number(s.probability.toFixed(6)), expectedScore: Number(s.expectedScore.toFixed(4)) },
    ])),
  },
  comboExamples: comboReport,
  recipes: recipeReports,
  twinFaceComparison: {
    sameFaceMultiset: twinCompare.sameFaceMultiset,
    distinctSuggestion: twinCompare.distinctSuggestion,
    misbound: twinCompare.misbound,
    a: { lockedSlots: twinCompare.a.lockedSlots, unlockedSlots: twinCompare.a.unlockedSlots },
    b: { lockedSlots: twinCompare.b.lockedSlots, unlockedSlots: twinCompare.b.unlockedSlots },
  },
  misbindingEvidence: misbound ? {
    recipeId: misbound.recipeId,
    bitmapPassedButReplayFailed: misbound.bitmapPassed && !misbound.replayPassed,
    bitmapBlindSpot: misbound.bitmapBlindSpot,
    replayProblems: misbound.problems,
  } : null,
  strategyBenchmark: benchSummary,
};
writeText('output/maintenance-report.json', JSON.stringify(report, null, 2) + '\n');

// Markdown 摘要
const md = [];
md.push('# 骰池保留维护核查报告');
md.push('');
md.push(`生成时间：${report.generatedAt}`);
md.push('');
md.push('## 1. 穷举概率（6^5=7776 个有序骰池）与并列最高分');
md.push('');
md.push(`- 并列最高分骰池：${report.exhaustion.tiedHighestOutcomes}/${report.exhaustion.orderedOutcomes}`);
for (const g of report.exhaustion.tieGroups) md.push(`  - ${g.winners.join(' + ')}：${g.count} 个`);
md.push('');
md.push('| 组合 | 命中 | 概率 | 期望分 |');
md.push('| --- | ---: | ---: | ---: |');
for (const [id, s] of Object.entries(report.exhaustion.probabilities)) {
  md.push(`| ${id} | ${s.hit} | ${s.probability} | ${s.expectedScore} |`);
}
md.push('');
md.push('### 组合例题校正');
md.push('');
for (const r of comboReport) {
  const tag = r.ok ? 'OK' : (r.knownStale ? 'STALE（预期被校正）' : 'FAIL');
  md.push(`- ${tag} ${r.id}：最高分组合 [${r.topCategories.join('、')}]${r.problems.length ? `；${r.problems.join('；')}` : ''}`);
}
md.push('');
md.push('## 2. 可执行配方双策略核验');
md.push('');
md.push('| 配方 | 总判定 | 位图 | 身份重放 | 位图盲区 | 陈旧引用 |');
md.push('| --- | --- | --- | --- | --- | ---: |');
for (const r of recipeReports) {
  md.push(`| ${r.recipeId ?? r.file} | ${r.ok ? '通过' : '失败'} | ${r.bitmapPassed === undefined ? '—' : r.bitmapPassed ? '过' : '拦'} | ${r.replayPassed === undefined ? '形状缺失' : r.replayPassed ? '过' : '拦'} | ${r.bitmapBlindSpot ? '是' : '否'} | ${r.staleReferences.length} |`);
}
md.push('');
md.push('### 同面不同锁位与错绑实证');
md.push('');
md.push(`- 孪生配方终面多集合相同：${twinCompare.sameFaceMultiset}；重掷建议不同：${twinCompare.distinctSuggestion}`);
if (report.misbindingEvidence) {
  md.push(`- 错绑样例：位图编译 ${report.misbindingEvidence.bitmapPassed ? '通过（漏检）' : '拦截'}，身份重放失败并报：${report.misbindingEvidence.replayProblems.join('；')}`);
}
md.push('');
md.push('## 3. 策略实测选型');
md.push('');
if (benchSummary) {
  md.push(`- 锁位图编译平均 ${benchSummary.bitmapNsPerCheckAvg} ns/次，身份重放平均 ${benchSummary.replayNsPerCheckAvg} ns/次（${benchSummary.replayOverBitmapAvg}×）`);
  md.push(`- 选定：**${benchSummary.chosenStrategy}** 为权威核验，锁位图仅作 ${benchSummary.bitmapRole === 'fast-pre-filter' ? '快速预筛' : benchSummary.bitmapRole}`);
  md.push(`- 依据：${benchSummary.reason}`);
}
md.push('');
writeText('output/maintenance-report.md', md.join('\n') + '\n');

// ---- 4. 跑可执行维护断言 ----
const summary = await runMaintenanceChecks();
if (summary.failed !== 0) {
  console.error(`\n维护核查存在 ${summary.failed} 项失败`);
  process.exit(1);
}
console.log(`\nverify-maintenance: ${summary.passed}/${summary.total} 维护断言通过；报告已写入 output/maintenance-report.{json,md}`);
