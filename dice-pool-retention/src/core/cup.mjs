// 可重复使用的骰杯：图形应用与可执行断言共用的唯一状态机。
// 三个关注点彼此独立、分别落账：
//   1) 保留位 pool  —— 五个固定骰位身份 d0..d4 上的面值与锁定身份/出处；
//   2) 掷次账 ledger —— 开局掷骰、有效重掷次数与剩余重掷；
//   3) 组合判分     —— 由 scoring.mjs 纯函数完成，本文件只调用并记账。
// 所有随机数只在真正掷骰时从 rng 抽取；放弃重掷、反悔、渲染都不会预掷。

import { createRng, normalizeSeed } from './rng.mjs';
import { CATEGORY_IDS, CATEGORIES, categoryById, evaluateCategory } from './scoring.mjs';

export const DEFAULT_PLAYERS = [
  { id: 'P1', name: '玩家一', color: '#38bdf8' },
  { id: 'P2', name: '玩家二', color: '#fbbf24' },
];

export function freshLedger() {
  return {
    openRolled: false,
    rollEvents: 0,          // 实际发生抽数的掷骰事件数（开局 + 有效重掷）
    openingDraws: 0,        // 开局抽取的骰数
    effectiveRerolls: 0,    // 消耗预算的重掷次数
    rerollRequests: 0,      // 重掷请求总数（含全锁定空操作）
    allLockedNoops: 0,      // 全锁定仍请求重掷的空操作次数
  };
}

export function makeScorecards(players) {
  const cards = {};
  for (const p of players) {
    cards[p.id] = Object.fromEntries(CATEGORY_IDS.map((id) => [id, null]));
  }
  return cards;
}

export function getRerollsLeft(cup) {
  return Math.max(0, cup.config.maxRerolls - cup.ledger.effectiveRerolls);
}

export function createCup(options = {}) {
  const cfg = options.config ?? options;
  const players = Array.isArray(cfg.players) && cfg.players.length
    ? cfg.players.map((p) => ({ ...p }))
    : DEFAULT_PLAYERS.map((p) => ({ ...p }));
  const initialPlayerId = cfg.initialPlayerId ?? players[0].id;
  const diceCount = cfg.diceCount ?? 5;
  const clock = typeof cfg.clock === 'function'
    ? cfg.clock
    : cfg.clockMode === 'logical'
      ? (seq) => `T+${String(seq).padStart(4, '0')}`
      : () => new Date().toISOString();

  const cup = {
    config: {
      seed: normalizeSeed(cfg.seed ?? 0),
      diceCount,
      maxRerolls: cfg.maxRerolls ?? 2,
      players,
      initialPlayerId,
    },
    clock,
    round: 1,
    currentPlayerId: players.some((p) => p.id === initialPlayerId) ? initialPlayerId : players[0].id,
    seq: 0,
    phase: 'await-open', // await-open -> rolling -> scoring -> (commit) await-open
    dice: Array.from({ length: diceCount }, (_, i) => ({ id: `d${i}`, index: i, face: null })),
    locks: Array.from({ length: diceCount }, () => false),
    lockProvenance: Array.from({ length: diceCount }, () => null),
    ledger: freshLedger(),
    rng: createRng(cfg.seed ?? 0),
    checkpoint: null,
    events: [],
    retentionRegister: [],
    scorecards: makeScorecards(players),
    listeners: new Set(),
    stateVersion: 0,
  };
  return cup;
}

export function playerOf(cup, playerId = cup.currentPlayerId) {
  return cup.config.players.find((p) => p.id === playerId) ?? { id: playerId, name: playerId, color: '#94a3b8' };
}

function logEvent(cup, type, message, data = {}) {
  const event = {
    seq: cup.seq,
    type,
    round: cup.round,
    playerId: cup.currentPlayerId,
    tick: cup.seq,
    message,
    data,
  };
  cup.events.push(event);
  return event;
}

function reject(cup, seq, code, error, extra = {}) {
  cup.seq = seq;
  const event = logEvent(cup, 'ACTION_REJECTED', `动作被拒绝（${code}）：${error}`, { code, error, ...extra });
  cup.stateVersion += 1;
  emit(cup);
  return { ok: false, code, error, event };
}

export function subscribe(cup, fn) {
  cup.listeners.add(fn);
  return () => cup.listeners.delete(fn);
}

export function emit(cup) {
  for (const fn of cup.listeners) fn(cup);
}

export function resolveSlotIndex(cup, ref) {
  if (typeof ref === 'number' && Number.isInteger(ref)) {
    if (ref < 0 || ref >= cup.config.diceCount) throw new Error(`骰位越界: ${ref}`);
    return ref;
  }
  if (typeof ref === 'string') {
    const m = /^d(\d+)$/i.exec(ref.trim());
    if (m) {
      const i = Number(m[1]);
      if (i >= 0 && i < cup.config.diceCount) return i;
    }
    const asNum = Number(ref);
    if (Number.isInteger(asNum) && asNum >= 0 && asNum < cup.config.diceCount) return asNum;
  }
  throw new Error(`无法识别的骰位身份: ${String(ref)}`);
}

// 锁骰格当场读出：只认槽位身份（d{index}），附所属玩家与公开时点。
export function readLockedCells(cup) {
  const cells = [];
  for (let i = 0; i < cup.config.diceCount; i += 1) {
    if (!cup.locks[i]) continue;
    const meta = cup.lockProvenance[i];
    const owner = meta ? playerOf(cup, meta.playerId) : playerOf(cup);
    cells.push({
      slotId: cup.dice[i].id,
      index: i,
      lockIdentity: cup.dice[i].id,
      face: cup.dice[i].face,
      ownerPlayerId: owner.id,
      ownerName: owner.name,
      ownerColor: owner.color,
      lockedSeq: meta?.lockedSeq ?? null,
      publicTick: meta?.lockedSeq ?? null,
      publicAt: meta?.publicAt ?? null,
    });
  }
  return cells.sort((a, b) => a.index - b.index);
}

export function currentFaces(cup) {
  return cup.dice.map((d) => d.face);
}

// 合法选项集：种子重放时逐步比对，保证同一输入交出同一组可执行选项。
export function legalOptions(cup) {
  const l = cup.ledger;
  const left = getRerollsLeft(cup);
  const lockedSlots = [];
  const unlockedSlots = [];
  cup.dice.forEach((d, i) => {
    if (cup.locks[i]) lockedSlots.push(i);
    else unlockedSlots.push(i);
  });
  const allLocked = cup.locks.every(Boolean);
  const canRoll = cup.phase === 'await-open' && !l.openRolled;
  const canReroll = cup.phase === 'rolling' && l.openRolled && left > 0;
  const canToggleLock = cup.phase === 'rolling' && l.openRolled;
  const used = cup.scorecards[cup.currentPlayerId] ?? {};
  return {
    phase: cup.phase,
    round: cup.round,
    currentPlayerId: cup.currentPlayerId,
    canOpenRoll: canRoll,
    canReroll,
    rerollsLeft: left,
    rerollsBudget: cup.config.maxRerolls,
    canToggleLock,
    lockableSlots: canToggleLock ? cup.dice.filter((d) => d.face !== null).map((d) => d.index) : [],
    lockedSlots,
    unlockedSlots,
    allLocked,
    unlockedCount: unlockedSlots.length,
    canWaive: cup.phase === 'rolling' && l.openRolled,
    canRevokeWaive: cup.phase === 'scoring' && cup.checkpoint !== null,
    canScore: (cup.phase === 'rolling' || cup.phase === 'scoring') && l.openRolled && cup.dice.every((d) => d.face !== null),
    availableCategories: CATEGORIES.filter((c) => used[c.id] === null || used[c.id] === undefined).map((c) => c.id),
    lockedCells: readLockedCells(cup),
  };
}

// ---- 放弃最后一次重掷的检查点（只保存本轮对局切片，审计日志另行追加） ----
function takeRoundSlice(cup) {
  return {
    round: cup.round,
    currentPlayerId: cup.currentPlayerId,
    phase: cup.phase,
    dice: cup.dice.map((d) => ({ ...d })),
    locks: [...cup.locks],
    lockProvenance: cup.lockProvenance.map((p) => (p ? { ...p } : null)),
    ledger: { ...cup.ledger },
    rng: cup.rng.snapshot(),
    scorecards: JSON.parse(JSON.stringify(cup.scorecards)),
  };
}

function restoreRoundSlice(cup, slice) {
  cup.round = slice.round;
  cup.currentPlayerId = slice.currentPlayerId;
  cup.phase = slice.phase;
  cup.dice = slice.dice.map((d) => ({ ...d }));
  cup.locks = [...slice.locks];
  cup.lockProvenance = slice.lockProvenance.map((p) => (p ? { ...p } : null));
  cup.ledger = { ...slice.ledger };
  cup.rng.restore(slice.rng);
  cup.scorecards = JSON.parse(JSON.stringify(slice.scorecards));
}

function freshDice(cup) {
  return Array.from({ length: cup.config.diceCount }, (_, i) => ({ id: `d${i}`, index: i, face: null }));
}

function nextPlayerId(cup) {
  const idx = cup.config.players.findIndex((p) => p.id === cup.currentPlayerId);
  return cup.config.players[(idx + 1) % cup.config.players.length].id;
}

// 轮末原子提交：保留位账（本轮定格骰面 + 锁骰格出处）与掷次账重置在同一动作、
// 同一条 ROUND_END_COMMIT 事件中落账，外部观察不到“只变一半”的中间态。
function commitRoundEnd(cup, seq, categoryId) {
  const player = playerOf(cup);
  const faces = currentFaces(cup);
  const evaluation = evaluateCategory(categoryId, faces);
  const cat = categoryById(categoryId);
  const card = cup.scorecards[cup.currentPlayerId];
  if (card[categoryId] !== null && card[categoryId] !== undefined) {
    return reject(cup, seq, 'CATEGORY_USED', `组合「${cat.name}」本轮记分卡已使用`);
  }

  const lockCells = readLockedCells(cup);
  const ledgerAtEnd = { ...cup.ledger, rerollsLeft: getRerollsLeft(cup) };
  const recordId = `R${cup.round}-${player.id}-seq${seq}`;
  const retentionEntry = {
    recordId,
    round: cup.round,
    playerId: player.id,
    playerName: player.name,
    committedSeq: seq,
    committedAt: cup.clock(seq),
    retainedFaces: cup.dice.map((d) => ({ slotId: d.id, index: d.index, face: d.face })),
    lockCells,
    ledgerAtEnd,
    score: {
      categoryId: evaluation.categoryId,
      categoryName: evaluation.categoryName,
      score: evaluation.score,
      formula: evaluation.formula,
      explanation: evaluation.explanation,
      matchedSlots: evaluation.matchedSlots,
    },
  };
  cup.retentionRegister.push(retentionEntry);
  card[categoryId] = { score: evaluation.score, round: cup.round, seq, breakdown: evaluation };

  // 同一提交内轮换到下一轮：骰池清空为未掷状态、锁身份清空、掷次账复原预算。
  const finishedRound = cup.round;
  const nextPlayer = nextPlayerId(cup);
  cup.round += 1;
  cup.currentPlayerId = nextPlayer;
  cup.phase = 'await-open';
  cup.dice = freshDice(cup);
  cup.locks = Array.from({ length: cup.config.diceCount }, () => false);
  cup.lockProvenance = Array.from({ length: cup.config.diceCount }, () => null);
  cup.ledger = freshLedger();
  cup.checkpoint = null;
  cup.stateVersion += 1;

  const event = logEvent(
    cup,
    'ROUND_END_COMMIT',
    `第 ${finishedRound} 轮由 ${player.name} 以「${cat.name}」结算 ${evaluation.score} 分；`
      + `轮末同一提交写入骰池保留记录 ${recordId}（定格骰面 ${faces.map((f, i) => `d${i}=${f}`).join('、')}，锁骰格 ${lockCells.length} 枚），`
      + `并把掷次账复原为新轮预算 ${cup.config.maxRerolls} 次重掷，交接给 ${playerOf(cup, nextPlayer).name}。分值来源：${evaluation.explanation}`,
    {
      commit: {
        retentionRegisterAppended: true,
        retentionRecordId: recordId,
        retainedFaces: retentionEntry.retainedFaces,
        lockCellCount: lockCells.length,
        ledgerReset: true,
        ledgerAtEnd,
        newRerollsBudget: cup.config.maxRerolls,
        poolReset: true,
        nextRound: cup.round,
        nextPlayerId: nextPlayer,
        singleAtomicCommit: true,
      },
      score: evaluation,
    },
  );
  emit(cup);
  return { ok: true, kind: 'score', categoryId, evaluation, retentionEntry, event };
}

// 动作入口：action = { op, ... }，op 也兼容 type 字段。
export function applyAction(cup, rawAction) {
  const action = rawAction ?? {};
  const op = String(action.op ?? action.type ?? '').toLowerCase();

  // 只读动作不占动作序号、不改状态、不产生日志。
  if (op === 'read-locked-cells' || op === 'readlockedcells') {
    return { ok: true, kind: 'readLockedCells', lockCells: readLockedCells(cup) };
  }

  // 通用掷骰：未开局则开局，否则按重掷处理。
  if (op === 'roll') {
    if (!cup.ledger.openRolled) return applyAction(cup, { ...action, op: 'openRoll' });
    return applyAction(cup, { ...action, op: 'reroll' });
  }

  const seq = ++cup.seq;

  switch (op) {
    case 'openroll':
    case 'open': {
      if (cup.phase !== 'await-open' || cup.ledger.openRolled) {
        return reject(cup, seq, 'OPEN_ALREADY_DONE', '本轮开局掷骰已经完成');
      }
      const faces = [];
      for (const d of cup.dice) {
        d.face = cup.rng.drawFace();
        faces.push(d.face);
      }
      cup.ledger.openRolled = true;
      cup.ledger.rollEvents = 1;
      cup.ledger.openingDraws = cup.config.diceCount;
      cup.phase = 'rolling';
      cup.stateVersion += 1;
      const event = logEvent(cup, 'OPEN_ROLL',
        `开局掷骰（种子 ${cup.config.seed}）：${faces.map((f, i) => `d${i}=${f}`).join('、')}；消耗种子流 ${cup.config.diceCount} 次抽数。`,
        { faces: faces.slice(), rng: cup.rng.snapshot() });
      emit(cup);
      return { ok: true, kind: 'openRoll', faces: faces.slice(), event };
    }

    case 'lock':
    case 'unlock':
    case 'togglelock': {
      let index;
      try {
        index = resolveSlotIndex(cup, action.slot ?? action.index ?? action.slotId);
      } catch (err) {
        return reject(cup, seq, 'BAD_SLOT', err.message);
      }
      if (cup.phase !== 'rolling' || !cup.ledger.openRolled) {
        return reject(cup, seq, 'LOCK_NOT_ALLOWED', '只有开局掷出后的滚动阶段可以锁定骰位');
      }
      const wantLock = op === 'lock' ? true : op === 'unlock' ? false : !cup.locks[index];
      if (cup.locks[index] === wantLock) {
        return reject(cup, seq, 'LOCK_STATE_UNCHANGED',
          `骰位 ${cup.dice[index].id} ${wantLock ? '已处于锁定' : '已处于未锁定'}状态`);
      }
      cup.locks[index] = wantLock;
      if (wantLock) {
        const owner = playerOf(cup);
        cup.lockProvenance[index] = {
          playerId: owner.id,
          playerName: owner.name,
          color: owner.color,
          lockedSeq: seq,
          publicAt: cup.clock(seq),
        };
      } else {
        cup.lockProvenance[index] = null;
      }
      cup.stateVersion += 1;
      const cell = wantLock ? readLockedCells(cup).find((c) => c.index === index) : null;
      const event = logEvent(cup, wantLock ? 'LOCK_DIE' : 'UNLOCK_DIE',
        wantLock
          ? `${playerOf(cup).name} 锁定骰格 ${cup.dice[index].id}（身份锁定，面值 ${cup.dice[index].face}）；公开时点 第 ${seq} 步 / ${cup.lockProvenance[index].publicAt}。`
          : `${playerOf(cup).name} 解除骰格 ${cup.dice[index].id} 的锁定（面值 ${cup.dice[index].face}）。`,
        { slotIndex: index, slotId: cup.dice[index].id, locked: wantLock, lockCell: cell });
      emit(cup);
      return { ok: true, kind: wantLock ? 'lock' : 'unlock', slotIndex: index, lockCell: cell, event };
    }

    case 'reroll': {
      if (!cup.ledger.openRolled) {
        return reject(cup, seq, 'OPEN_REQUIRED', '请先完成开局掷骰');
      }
      if (cup.phase !== 'rolling') {
        return reject(cup, seq, 'NOT_ROLLING', `当前阶段为 ${cup.phase}，不能重掷`);
      }
      const left = getRerollsLeft(cup);
      if (left <= 0) {
        return reject(cup, seq, 'NO_REROLLS_LEFT', `本轮 ${cup.config.maxRerolls} 次重掷已用完`);
      }
      cup.ledger.rerollRequests += 1;
      const unlocked = cup.dice.map((d, i) => (cup.locks[i] ? -1 : i)).filter((i) => i >= 0);

      if (unlocked.length === 0) {
        // 全锁定仍请求重掷：接受请求但零抽数、零位移、不扣预算。
        cup.ledger.allLockedNoops += 1;
        cup.stateVersion += 1;
        const kept = cup.dice.map((d) => ({ slotId: d.id, index: d.index, face: d.face }));
        const event = logEvent(cup, 'REROLL_ALL_LOCKED_NOOP',
          `全部 ${cup.config.diceCount} 个骰位均已锁定，仍收到重掷请求：本次为空操作，未动骰子的点数稳定（${kept.map((k) => `${k.slotId}=${k.face}`).join('、')}）；不抽取种子、不消耗重掷次数（剩余 ${left} 次）。`,
          { noop: true, moved: [], kept, rerollsLeft: left, rng: cup.rng.snapshot() });
        emit(cup);
        return { ok: true, kind: 'reroll', noop: true, moved: [], kept, rerollsLeft: left, event };
      }

      const moved = [];
      for (const i of unlocked) {
        const from = cup.dice[i].face;
        const to = cup.rng.drawFace();
        cup.dice[i].face = to;
        moved.push({ slotId: cup.dice[i].id, index: i, from, to });
      }
      cup.ledger.effectiveRerolls += 1;
      cup.ledger.rollEvents += 1;
      cup.stateVersion += 1;
      const afterLeft = getRerollsLeft(cup);
      const kept = cup.dice
        .map((d, i) => (cup.locks[i] ? { slotId: d.id, index: i, face: d.face } : null))
        .filter(Boolean);
      const event = logEvent(cup, 'REROLL',
        `重掷 ${unlocked.length} 枚未锁骰位：变动 ${moved.map((m) => `${m.slotId}:${m.from}→${m.to}`).join('、')}；`
          + `锁定身份不动：${kept.map((k) => `${k.slotId}=${k.face}`).join('、') || '无'}；掷次账更新，剩余重掷 ${afterLeft} 次。`,
        { moved, kept, drawnSlots: unlocked, rerollsUsed: cup.ledger.effectiveRerolls, rerollsLeft: afterLeft, rng: cup.rng.snapshot() });
      emit(cup);
      return { ok: true, kind: 'reroll', noop: false, moved, kept, rerollsLeft: afterLeft, event };
    }

    case 'waive':
    case 'waive-reroll':
    case 'give-up-reroll': {
      if (cup.phase !== 'rolling' || !cup.ledger.openRolled) {
        return reject(cup, seq, 'WAIVE_NOT_ALLOWED', '只有滚动阶段可以放弃剩余重掷');
      }
      const left = getRerollsLeft(cup);
      cup.checkpoint = { slice: takeRoundSlice(cup), takenAtSeq: seq };
      cup.phase = 'scoring';
      cup.stateVersion += 1;
      const event = logEvent(cup, 'WAIVE_REROLL',
        `${playerOf(cup).name} 放弃最后/剩余的 ${left} 次重掷，当前骰面定格进入计分选择；此动作不抽数、不改账，并留下反悔检查点。`,
        { rerollsLeft: left, checkpointSeq: seq, rng: cup.rng.snapshot() });
      emit(cup);
      return { ok: true, kind: 'waive', rerollsLeft: left, event };
    }

    case 'revoke':
    case 'undo-waive':
    case 'regret': {
      if (cup.phase !== 'scoring' || !cup.checkpoint) {
        return reject(cup, seq, 'NO_CHECKPOINT', '当前没有可反悔的“放弃重掷”检查点');
      }
      const snapshot = cup.checkpoint;
      restoreRoundSlice(cup, snapshot.slice);
      cup.checkpoint = null;
      cup.stateVersion += 1;
      const cells = readLockedCells(cup);
      const event = logEvent(cup, 'REVOKE_WAIVE',
        `反悔成功：骰池（骰面与按身份锁定的锁骰格 ${cells.length} 枚）与掷次账已复原到放弃前的同一轮，剩余重掷 ${getRerollsLeft(cup)} 次；放弃期间没有预掷任何结果，种子流位置 ${cup.rng.draws} 抽不变。`,
        { restored: true, rerollsLeft: getRerollsLeft(cup), lockCells: cells, rng: cup.rng.snapshot() });
      emit(cup);
      return { ok: true, kind: 'revoke', rerollsLeft: getRerollsLeft(cup), lockCells: cells, event };
    }

    case 'score':
    case 'choose-category':
    case 'settle': {
      const categoryId = action.category ?? action.categoryId ?? action.combo;
      if (!categoryId) return reject(cup, seq, 'NO_CATEGORY', '缺少 category');
      if (!CATEGORIES.some((c) => c.id === categoryId)) {
        return reject(cup, seq, 'UNKNOWN_CATEGORY', `未知组合: ${String(categoryId)}`);
      }
      if (cup.phase !== 'rolling' && cup.phase !== 'scoring') {
        return reject(cup, seq, 'SCORE_NOT_ALLOWED', `当前阶段 ${cup.phase} 不能计分`);
      }
      if (!cup.ledger.openRolled || cup.dice.some((d) => d.face === null)) {
        return reject(cup, seq, 'DICE_NOT_READY', '尚有未掷出的骰位，不能计分');
      }
      return commitRoundEnd(cup, seq, categoryId);
    }

    default:
      return reject(cup, seq, 'UNKNOWN_OP', `未知动作: ${String(op)}`);
  }
}

// 供 UI / 报告使用的可序列化视图（不含监听器）。
export function cupView(cup) {
  return {
    config: { ...cup.config, players: cup.config.players.map((p) => ({ ...p })) },
    round: cup.round,
    currentPlayerId: cup.currentPlayerId,
    phase: cup.phase,
    seq: cup.seq,
    dice: cup.dice.map((d) => ({ ...d })),
    locks: [...cup.locks],
    lockCells: readLockedCells(cup),
    ledger: { ...cup.ledger, rerollsLeft: getRerollsLeft(cup) },
    rng: cup.rng.snapshot(),
    legal: legalOptions(cup),
    events: cup.events.map((e) => ({ ...e, data: e.data ? JSON.parse(JSON.stringify(e.data)) : undefined })),
    retentionRegister: cup.retentionRegister.map((r) => ({ ...r })),
    scorecards: JSON.parse(JSON.stringify(cup.scorecards)),
    hasCheckpoint: cup.checkpoint !== null,
    stateVersion: cup.stateVersion,
  };
}
