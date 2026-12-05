// 参考输入重放器：同一份输入（种子 + 动作脚本）必须确定性地重建同一轮，
// 并在每一步记录合法选项集，用于“种子重放须保住合法选项集”的断言。

import { createCup, applyAction, legalOptions, readLockedCells } from './cup.mjs';

export const REFERENCE_INPUT_SCHEMA = 'dice-cup-reference-input/v1';

export function normalizeInput(input) {
  if (!input || typeof input !== 'object') throw new TypeError('参考输入必须是对象');
  if (!Number.isInteger(input.seed)) throw new TypeError('参考输入缺少整数 seed');
  if (!Array.isArray(input.script)) throw new TypeError('参考输入缺少 script 数组');
  return {
    schema: input.schema ?? REFERENCE_INPUT_SCHEMA,
    title: input.title ?? '未命名参考场景',
    seed: input.seed >>> 0,
    diceCount: input.diceCount ?? 5,
    maxRerolls: input.maxRerolls ?? 2,
    players: input.players,
    initialPlayerId: input.initialPlayerId,
    clockMode: input.clockMode ?? 'logical',
    script: input.script.map((a) => ({ ...a })),
  };
}

// 把合法选项集压成可深比较的纯数据（锁格读出也包含在内）。
export function legalSignature(options) {
  return JSON.stringify(options, (key, value) => {
    if (key === 'lockedCells') return value.map((c) => ({
      slotId: c.slotId, index: c.index, face: c.face,
      ownerPlayerId: c.ownerPlayerId, lockedSeq: c.lockedSeq, publicTick: c.publicTick,
    }));
    return value;
  });
}

export function runReference(rawInput) {
  const input = normalizeInput(rawInput);
  const cup = createCup({
    seed: input.seed,
    diceCount: input.diceCount,
    maxRerolls: input.maxRerolls,
    players: input.players,
    initialPlayerId: input.initialPlayerId,
    clockMode: input.clockMode,
  });

  const steps = [];
  const legalSets = [legalOptions(cup)];

  for (const action of input.script) {
    const before = legalOptions(cup);
    const result = applyAction(cup, action);
    const after = legalOptions(cup);
    steps.push({
      action: { ...action },
      ok: result.ok,
      code: result.code ?? null,
      kind: result.kind ?? null,
      resultSummary: summarizeResult(result),
      legalBefore: before,
      legalAfter: after,
    });
    legalSets.push(after);
  }

  const lockCells = readLockedCells(cup);
  return {
    input,
    cup,
    steps,
    legalSets,
    legalSignatures: legalSets.map(legalSignature),
    lockCells,
    finalFaces: cup.dice.map((d) => d.face),
    rng: cup.rng.snapshot(),
    events: cup.events.map((e) => ({ ...e })),
    register: cup.retentionRegister.map((r) => ({ ...r })),
  };
}

function summarizeResult(result) {
  if (!result.ok) return { ok: false, code: result.code, error: result.error };
  const out = { ok: true, kind: result.kind };
  if (result.faces) out.faces = result.faces;
  if (result.moved) out.moved = result.moved;
  if (result.kept) out.kept = result.kept;
  if (result.noop !== undefined) out.noop = result.noop;
  if (result.rerollsLeft !== undefined) out.rerollsLeft = result.rerollsLeft;
  if (result.lockCell) out.lockCell = result.lockCell;
  if (result.evaluation) {
    out.categoryId = result.evaluation.categoryId;
    out.score = result.evaluation.score;
    out.explanation = result.evaluation.explanation;
  }
  return out;
}

// 计算“只改一处输入”的叶子差异，供并排核对与防误改断言。
export function leafDiff(a, b, path = '') {
  const diffs = [];
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') {
    if (JSON.stringify(a) !== JSON.stringify(b)) diffs.push({ path: path || '$', from: a, to: b });
    return diffs;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const p = path ? `${path}.${k}` : k;
    if (!(k in a)) diffs.push({ path: p, from: undefined, to: b[k] });
    else if (!(k in b)) diffs.push({ path: p, from: a[k], to: undefined });
    else diffs.push(...leafDiff(a[k], b[k], p));
  }
  return diffs;
}
