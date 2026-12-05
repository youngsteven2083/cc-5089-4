// 组合判分模块：完全独立于骰池保留位与掷次账。
// 输入只需要五个骰位的面值数组（按槽位身份 d0..d4 排列），
// 输出每个分值的来源骰位、算式与中文解释，供动作日志逐分溯源。

export const CATEGORY_IDS = [
  'ones', 'twos', 'threes', 'fours', 'fives', 'sixes',
  'threeKind', 'fourKind', 'fullHouse', 'smallStraight',
  'largeStraight', 'yahtzee', 'chance',
];

export const CATEGORIES = [
  { id: 'ones', name: '一点', group: 'number', target: 1 },
  { id: 'twos', name: '二点', group: 'number', target: 2 },
  { id: 'threes', name: '三点', group: 'number', target: 3 },
  { id: 'fours', name: '四点', group: 'number', target: 4 },
  { id: 'fives', name: '五点', group: 'number', target: 5 },
  { id: 'sixes', name: '六点', group: 'number', target: 6 },
  { id: 'threeKind', name: '三条', group: 'comb' },
  { id: 'fourKind', name: '四条', group: 'comb' },
  { id: 'fullHouse', name: '满堂红', group: 'comb' },
  { id: 'smallStraight', name: '小顺', group: 'comb' },
  { id: 'largeStraight', name: '大顺', group: 'comb' },
  { id: 'yahtzee', name: '骰王', group: 'comb' },
  { id: 'chance', name: '机会', group: 'comb' },
];

export function categoryById(id) {
  const c = CATEGORIES.find((x) => x.id === id);
  if (!c) throw new Error(`未知组合: ${id}`);
  return c;
}

export function slotLabel(index) {
  return `d${index}`;
}

function validateFaces(faces) {
  if (!Array.isArray(faces) || faces.length !== 5) {
    throw new TypeError('判分需要恰好 5 个骰位面值');
  }
  for (const f of faces) {
    if (!Number.isInteger(f) || f < 1 || f > 6) {
      throw new TypeError(`未掷出或非法面值，不能判分: ${String(f)}`);
    }
  }
}

function countByFace(faces) {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  for (const f of faces) counts[f] += 1;
  return counts;
}

function sum(faces) {
  return faces.reduce((a, b) => a + b, 0);
}

// 生成 “d2=3” 形式的来源描述
function sourceList(faces, indices) {
  return indices.map((i) => ({ slotId: slotLabel(i), index: i, face: faces[i] }));
}

function arithmetic(faces, indices) {
  return indices.map((i) => String(faces[i])).join('+');
}

export function evaluateCategory(categoryId, faces) {
  validateFaces(faces);
  const cat = categoryById(categoryId);
  const counts = countByFace(faces);
  const total = sum(faces);
  const allIndices = [0, 1, 2, 3, 4];
  const base = {
    categoryId: cat.id,
    categoryName: cat.name,
    faces: faces.slice(),
    score: 0,
    matchedSlots: [],
    formula: '',
    explanation: '',
  };

  if (cat.group === 'number') {
    const target = cat.target;
    const matched = allIndices.filter((i) => faces[i] === target);
    const n = matched.length;
    const score = target * n;
    return {
      ...base,
      score,
      matchedSlots: sourceList(faces, matched),
      formula: n > 0
        ? `${target} × ${n} = ${score}`
        : `${target} × 0 = 0`,
      explanation: n > 0
        ? `数字格「${cat.name}」只结算面值 ${target}：来源骰位 ${matched.map((i) => slotLabel(i)).join('、')}（${matched.map((i) => `${slotLabel(i)}=${target}`).join('、')}），共 ${n} 枚，${target}×${n}=${score}。`
        : `数字格「${cat.name}」：当前骰池 ${faces.map((f, i) => `${slotLabel(i)}=${f}`).join('、')} 中没有面值 ${target} 的骰位，计 0 分。`,
    };
  }

  if (cat.id === 'chance') {
    return {
      ...base,
      score: total,
      matchedSlots: sourceList(faces, allIndices),
      formula: faces.join('+') + ` = ${total}`,
      explanation: `「机会」汇总全部五个骰位：${faces.map((f, i) => `${slotLabel(i)}=${f}`).join('、')}；算式 ${faces.join('+')}=${total}。`,
    };
  }

  const maxCount = Math.max(...counts);
  const faceOfCount = (n) => counts.findIndex((c) => c === n);

  if (cat.id === 'threeKind') {
    const face = faceOfCount(3) || faceOfCount(4) || faceOfCount(5);
    if (maxCount >= 3) {
      const matched = allIndices.filter((i) => faces[i] === face);
      return {
        ...base,
        score: total,
        matchedSlots: sourceList(faces, matched),
        formula: `三条源 ${matched.map((i) => slotLabel(i)).join('+')}（均为 ${face}）；五枚总和 ${arithmetic(faces, allIndices)} = ${total}`,
        explanation: `「三条」：骰位 ${matched.map((i) => slotLabel(i)).join('、')} 同为面值 ${face}，构成三条（按骰位身份锁定来源，不按面值笼统合并）；五枚总和 ${faces.join('+')}=${total}，得 ${total} 分。`,
      };
    }
    return {
      ...base,
      matchedSlots: [],
      formula: '无同面三枚 → 0',
      explanation: `「三条」需要至少三枚同面：当前 ${faces.map((f, i) => `${slotLabel(i)}=${f}`).join('、')}，最大同面数为 ${maxCount}，计 0 分。`,
    };
  }

  if (cat.id === 'fourKind') {
    const face = faceOfCount(4) || faceOfCount(5);
    if (maxCount >= 4) {
      const matched = allIndices.filter((i) => faces[i] === face);
      return {
        ...base,
        score: total,
        matchedSlots: sourceList(faces, matched),
        formula: `四条源 ${matched.map((i) => slotLabel(i)).join('+')}（均为 ${face}）；五枚总和 ${faces.join('+')} = ${total}`,
        explanation: `「四条」：骰位 ${matched.map((i) => slotLabel(i)).join('、')} 同为面值 ${face}，构成四条；五枚总和 ${faces.join('+')}=${total}，得 ${total} 分。`,
      };
    }
    return {
      ...base,
      formula: '无同面四枚 → 0',
      explanation: `「四条」需要至少四枚同面：当前最大同面数为 ${maxCount}（${faces.map((f, i) => `${slotLabel(i)}=${f}`).join('、')}），计 0 分。`,
    };
  }

  if (cat.id === 'fullHouse') {
    const tripleFace = counts.findIndex((c) => c === 3);
    const pairFace = counts.findIndex((c, idx) => c === 2 && idx !== tripleFace);
    if (tripleFace >= 1 && pairFace >= 1) {
      const tripleSlots = allIndices.filter((i) => faces[i] === tripleFace);
      const pairSlots = allIndices.filter((i) => faces[i] === pairFace);
      return {
        ...base,
        score: 25,
        matchedSlots: [...sourceList(faces, tripleSlots), ...sourceList(faces, pairSlots)],
        formula: `${tripleFace}×3（${tripleSlots.map((i) => slotLabel(i)).join(',')}）+ ${pairFace}×2（${pairSlots.map((i) => slotLabel(i)).join(',')}）= 25`,
        explanation: `「满堂红」：${tripleSlots.map((i) => slotLabel(i)).join('、')} 为 ${tripleFace} 三枚，${pairSlots.map((i) => slotLabel(i)).join('、')} 为 ${pairFace} 两枚，3+2 组合成立，固定 25 分。`,
      };
    }
    return {
      ...base,
      formula: '非 3+2 → 0',
      explanation: `「满堂红」需要 3+2 结构：当前计数 ${counts.slice(1).map((c, f) => `面值${f + 1}:${c}枚`).join('，')}，计 0 分。`,
    };
  }

  const unique = [...new Set(faces)].sort((a, b) => a - b);
  const hasRun = (run) => run.every((v) => unique.includes(v));

  if (cat.id === 'smallStraight') {
    const runs = [[1, 2, 3, 4], [2, 3, 4, 5], [3, 4, 5, 6]];
    const hit = runs.find(hasRun);
    if (hit) {
      const usedSlots = allIndices.filter((i) => hit.includes(faces[i]));
      return {
        ...base,
        score: 30,
        matchedSlots: sourceList(faces, usedSlots),
        formula: `连续四面 ${hit.join('-')}（来源 ${usedSlots.map((i) => slotLabel(i)).join('、')}）= 30`,
        explanation: `「小顺」：骰池包含连续四面 ${hit.join('、')}（对应骰位 ${usedSlots.map((i) => `${slotLabel(i)}=${faces[i]}`).join('、')}），固定 30 分。`,
      };
    }
    return {
      ...base,
      formula: '无连续四面 → 0',
      explanation: `「小顺」需要 1-2-3-4 / 2-3-4-5 / 3-4-5-6 之一：当前面值集合 {${unique.join(',')}}，计 0 分。`,
    };
  }

  if (cat.id === 'largeStraight') {
    const runs = [[1, 2, 3, 4, 5], [2, 3, 4, 5, 6]];
    const hit = runs.find((run) => run.every((v) => faces.includes(v)));
    if (hit) {
      return {
        ...base,
        score: 40,
        matchedSlots: sourceList(faces, allIndices),
        formula: `连续五面 ${hit.join('-')}（${faces.map((f, i) => `${slotLabel(i)}=${f}`).join('、')}）= 40`,
        explanation: `「大顺」：五个骰位恰为连续五面 ${hit.join('、')}，固定 40 分。`,
      };
    }
    return {
      ...base,
      formula: '无连续五面 → 0',
      explanation: `「大顺」需要 1-2-3-4-5 或 2-3-4-5-6：当前 ${faces.map((f, i) => `${slotLabel(i)}=${f}`).join('、')}，计 0 分。`,
    };
  }

  if (cat.id === 'yahtzee') {
    const face = faces[0];
    if (faces.every((f) => f === face)) {
      return {
        ...base,
        score: 50,
        matchedSlots: sourceList(faces, allIndices),
        formula: `五枚同为 ${face}（d0..d4）= 50`,
        explanation: `「骰王」：五个骰位 d0..d4 的面值均为 ${face}（按身份逐位核对一致），固定 50 分。`,
      };
    }
    return {
      ...base,
      formula: '五枚不同面 → 0',
      explanation: `「骰王」需要五枚同面：当前 ${faces.map((f, i) => `${slotLabel(i)}=${f}`).join('、')}，计 0 分。`,
    };
  }

  return base;
}

export function evaluateAll(faces) {
  const out = {};
  for (const c of CATEGORIES) out[c.id] = evaluateCategory(c.id, faces);
  return out;
}
