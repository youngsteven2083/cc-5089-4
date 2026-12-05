// 穷举概率与组合例题模块：与骰杯状态机、判分函数解耦，只用 scoring.mjs 的纯函数。
// 小骰池（5 枚六面骰，6^5 = 7776 种有序骰池）全量枚举，校正手写例题中的
// 命中概率、期望分与“并列最高分”——并列时不得把单一组合写成唯一最高分。

import { CATEGORIES, CATEGORY_IDS, evaluateCategory } from './scoring.mjs';

export const DICE_FACE_COUNT = 6;

// 6^5 个有序骰池：按槽位身份 d0..d4 逐位枚举，与判分输入的槽位顺序一致。
export function enumerateOutcomes(diceCount = 5) {
  const outcomes = [];
  const faces = new Array(diceCount).fill(1);
  for (;;) {
    outcomes.push(faces.slice());
    let i = diceCount - 1;
    while (i >= 0 && faces[i] === DICE_FACE_COUNT) {
      faces[i] = 1;
      i -= 1;
    }
    if (i < 0) break;
    faces[i] += 1;
  }
  return outcomes;
}

// 每个组合的命中数、概率（按有序骰池等概率 1/6^5）、总分与条件期望分。
export function categoryProbabilities(diceCount = 5) {
  const outcomes = enumerateOutcomes(diceCount);
  const total = outcomes.length;
  const stats = {};
  for (const id of CATEGORY_IDS) stats[id] = { categoryId: id, total, hit: 0, scoreSum: 0 };
  for (const faces of outcomes) {
    for (const cat of CATEGORIES) {
      const r = evaluateCategory(cat.id, faces);
      stats[cat.id].scoreSum += r.score;
      if (r.score > 0) stats[cat.id].hit += 1;
    }
  }
  for (const id of CATEGORY_IDS) {
    const s = stats[id];
    s.probability = s.hit / total;
    s.expectedScore = s.scoreSum / total;
    s.conditionalScore = s.hit > 0 ? s.scoreSum / s.hit : 0;
  }
  return { total, stats };
}

// 当前骰池上全部组合的实际分值；并列最高分以数组返回（并列时长度大于 1）。
export function scoreTable(faces) {
  const rows = CATEGORIES.map((cat) => {
    const r = evaluateCategory(cat.id, faces);
    return {
      categoryId: cat.id,
      categoryName: cat.name,
      score: r.score,
      formula: r.formula,
      explanation: r.explanation,
      matchedSlots: r.matchedSlots,
    };
  });
  const max = rows.reduce((m, r) => Math.max(m, r.score), 0);
  const top = rows.filter((r) => r.score === max);
  return { faces: faces.slice(), rows, maxScore: max, topCategories: top };
}

// 全量统计“最高分并列”：返回并列样例计数与按并列组合集合分组的计数。
export function tiedHighestStats(diceCount = 5) {
  const outcomes = enumerateOutcomes(diceCount);
  const tieFaces = [];
  const groups = new Map();
  for (const faces of outcomes) {
    const table = scoreTable(faces);
    if (table.topCategories.length >= 2) {
      const key = table.topCategories.map((r) => r.categoryId).join('+');
      groups.set(key, (groups.get(key) ?? 0) + 1);
      if (tieFaces.length < 12) tieFaces.push({ faces: faces.slice(), maxScore: table.maxScore, winners: table.topCategories.map((r) => r.categoryId) });
    }
  }
  return {
    total: outcomes.length,
    tiedCount: tieFaces.length >= 12 ? outcomes.filter((f) => scoreTable(f).topCategories.length >= 2).length : undefined,
    tieGroups: [...groups.entries()].map(([key, count]) => ({ winners: key.split('+'), count }))
      .sort((a, b) => b.count - a.count),
    samples: tieFaces,
  };
}

// 校验一条手写组合例题：穷举表必须能证实它的概率/期望分，并纠正“唯一最高分”表述。
// expected 可给 probability、expectedScore、exampleFaces、claimedTopCategory。
export function validateComboExample(example) {
  const { stats } = categoryProbabilities(example.diceCount ?? 5);
  const problems = [];
  const fixes = [];
  const s = stats[example.categoryId];
  if (!s) return { ok: false, problems: ['例题缺少可识别的 categoryId'], fixes: [] };

  // 例题允许保留 6 位以内的四舍五入概率；容差按所给小数位自适应。
  const roundedTolerance = (x) => {
    const decimals = String(x).split('.')[1]?.length ?? 0;
    return Math.max(5e-13, 0.5 * 10 ** -decimals);
  };
  if (example.probability !== undefined && Math.abs(example.probability - s.probability) > roundedTolerance(example.probability)) {
    problems.push(`概率陈旧：例题写 ${example.probability}，穷举校正为 ${s.probability.toFixed(6)}（${s.hit}/${s.total}）`);
    fixes.push({ field: 'probability', from: example.probability, to: s.probability });
  }
  if (example.expectedScore !== undefined && Math.abs(example.expectedScore - s.expectedScore) > roundedTolerance(example.expectedScore)) {
    problems.push(`期望分陈旧：例题写 ${example.expectedScore}，穷举校正为 ${s.expectedScore.toFixed(4)}`);
    fixes.push({ field: 'expectedScore', from: example.expectedScore, to: s.expectedScore });
  }
  if (Array.isArray(example.exampleFaces)) {
    const table = scoreTable(example.exampleFaces);
    const winnerIds = table.topCategories.map((r) => r.categoryId);
    if (example.claimedTopCategory && !winnerIds.includes(example.claimedTopCategory)) {
      problems.push(`最高分归属错误：${JSON.stringify(example.exampleFaces)} 的最高分 ${table.maxScore} 属于 ${winnerIds.join('、')}，不含例题声称的 ${example.claimedTopCategory}`);
      fixes.push({ field: 'claimedTopCategory', from: example.claimedTopCategory, to: winnerIds });
    }
    if (example.claimedTopCategory && winnerIds.length >= 2 && example.topIsUnique === true) {
      problems.push(`并列最高分被写成唯一：${JSON.stringify(example.exampleFaces)} 上 ${winnerIds.join('、')} 同为 ${table.maxScore} 分`);
      fixes.push({ field: 'topIsUnique', from: true, to: false, tiedWinners: winnerIds });
    }
  }
  return {
    ok: problems.length === 0,
    categoryId: example.categoryId,
    exhaustive: { hit: s.hit, total: s.total, probability: s.probability, expectedScore: s.expectedScore },
    problems,
    fixes,
  };
}
