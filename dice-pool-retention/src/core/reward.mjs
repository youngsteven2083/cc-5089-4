// 回合奖励器：把“可重复使用骰杯”的骰池例题接入回合奖励。
// 奖励资格是独立于掷次账/保留位的第三本账：一次资格只能兑一次，
// 且必须先用留存骰（至少一枚锁骰格）消耗一次资格，之后才允许撤回保留动作。
// 两条到达同一骰面组合的历史，用“真实下一步奖励金额 + 剩余重掷数”区分：
// 只有仍持有资格且预算未耗尽的历史还可兑奖。

import { evaluateCategory, categoryById } from './scoring.mjs';
import { applyAction, getRerollsLeft, readLockedCells } from './cup.mjs';

export const REWARD_SCHEMA = 'dice-cup-reward-policy/v1';

// 默认奖励表：与 13 个判分组合对齐，金额独立于记分卡分值（奖励是回合外的资格兑换）。
export const DEFAULT_REWARD_TABLE = {
  ones: 1, twos: 2, threes: 3, fours: 4, fives: 5, sixes: 6,
  threeKind: 10,
  fourKind: 20,
  fullHouse: 25,
  smallStraight: 30,
  largeStraight: 40,
  yahtzee: 50,
  chance: 7,
};

export function createRewardPolicy(options = {}) {
  const table = { ...DEFAULT_REWARD_TABLE, ...(options.rewardTable ?? {}) };
  for (const id of Object.keys(table)) {
    if (!Number.isInteger(table[id]) || table[id] < 0) throw new TypeError(`奖励金额必须是非负整数: ${id}`);
  }
  return {
    schema: REWARD_SCHEMA,
    rewardTable: table,
    // 资格每轮发放数；先锁后兑的门槛锁骰数。
    grantsPerRound: options.grantsPerRound ?? 1,
    minLockedToRedeem: options.minLockedToRedeem ?? 1,
    allowRevokeAfterRedeem: options.allowRevokeAfterRedeem ?? true,
  };
}

export function createRewardLedger(policy = createRewardPolicy()) {
  return {
    policy,
    grantsTotal: 0,
    redeemedTotal: 0,
    revokedTotal: 0,
    rounds: {}, // round -> { granted, redemptions: [{seq,categoryId,amount,lockSlots,rerollsLeftAtRedeem}] }
  };
}

function roundAccount(ledger, round) {
  if (!ledger.rounds[round]) {
    ledger.rounds[round] = { granted: 0, redemptions: [] };
  }
  return ledger.rounds[round];
}

// 轮初由骰杯轮次驱动发放资格（与轮末提交解耦：只在新轮首次观察时发放）。
export function grantForRound(ledger, cup) {
  const acc = roundAccount(ledger, cup.round);
  if (acc.granted === 0) {
    acc.granted = ledger.policy.grantsPerRound;
    ledger.grantsTotal += acc.granted;
  }
  return { round: cup.round, granted: acc.granted };
}

export function rewardStatus(ledger, cup) {
  grantForRound(ledger, cup);
  const acc = roundAccount(ledger, cup.round);
  const liveRedemptions = acc.redemptions.filter((r) => !r.revoked);
  const remaining = acc.granted - liveRedemptions.length;
  const lockCells = readLockedCells(cup);
  const rerollsLeft = getRerollsLeft(cup);
  return {
    round: cup.round,
    granted: acc.granted,
    redeemed: liveRedemptions.length,
    remainingGrants: Math.max(0, remaining),
    canRedeem: remaining > 0
      && lockCells.length >= ledger.policy.minLockedToRedeem
      && cup.dice.every((d) => Number.isInteger(d.face)),
    lockCellCount: lockCells.length,
    rerollsLeft,
    redemptions: acc.redemptions.map((r) => ({ ...r })),
  };
}

// 真实“下一步”奖励金额：当场按当前骰面重算，绝不沿用上一轮/上一历史的缓存值。
export function nextRewardAmount(ledger, cup, categoryId) {
  categoryById(categoryId); // 未知组合直接抛错
  const faces = cup.dice.map((d) => d.face);
  if (faces.some((f) => !Number.isInteger(f))) return null;
  const evaluation = evaluateCategory(categoryId, faces);
  const amount = ledger.policy.rewardTable[categoryId] ?? 0;
  return {
    categoryId,
    amount,
    score: evaluation.score,
    formula: evaluation.formula,
    faces: faces.slice(),
    rerollsLeft: getRerollsLeft(cup),
  };
}

// 消耗一次奖励资格：前置门槛是“留存骰”——必须先有锁骰格，再允许兑奖。
// 返回带检查点的兑换记录，供随后撤回保留动作时回滚资格。
export function redeemReward(ledger, cup, categoryId, seq = cup.seq) {
  const status = rewardStatus(ledger, cup);
  if (status.remainingGrants <= 0) {
    return { ok: false, code: 'NO_REWARD_GRANT', error: '本回合奖励资格已兑完' };
  }
  const lockCells = readLockedCells(cup);
  if (lockCells.length < ledger.policy.minLockedToRedeem) {
    return { ok: false, code: 'RETAINED_DICE_REQUIRED', error: '须先用留存骰（锁骰格）消耗一次奖励资格' };
  }
  if (!cup.dice.every((d) => Number.isInteger(d.face))) {
    return { ok: false, code: 'DICE_NOT_READY', error: '骰面未全部掷出，不能兑奖' };
  }
  const quote = nextRewardAmount(ledger, cup, categoryId);
  const redemption = {
    redemptionId: `RW-r${cup.round}-seq${seq}`,
    seq,
    round: cup.round,
    categoryId,
    amount: quote.amount,
    scoreAtRedeem: quote.score,
    lockSlots: lockCells.map((c) => c.slotId),
    lockFaces: lockCells.map((c) => ({ slotId: c.slotId, face: c.face })),
    rerollsLeftAtRedeem: quote.rerollsLeft,
    revoked: false,
  };
  roundAccount(ledger, cup.round).redemptions.push(redemption);
  ledger.redeemedTotal += 1;
  return { ok: true, kind: 'rewardRedeem', redemption, quote };
}

// 撤回保留动作（解锁）的准入：只有本回合已经用留存骰兑过奖，才允许走这条撤回路径，
// 撤回同时把那次资格退回，避免“兑奖后解锁白拿”。
export function revokeRetention(ledger, cup, slotRef, seq = cup.seq) {
  if (!ledger.policy.allowRevokeAfterRedeem) {
    return { ok: false, code: 'REVOKE_DISABLED', error: '奖励策略不允许兑奖后撤回保留' };
  }
  const acc = roundAccount(ledger, cup.round);
  const live = acc.redemptions.filter((r) => !r.revoked);
  if (live.length === 0) {
    return { ok: false, code: 'REDEEM_FIRST', error: '须先用留存骰消耗一次奖励资格，再允许撤回保留动作' };
  }
  const idx = typeof slotRef === 'number' ? slotRef : Number(String(slotRef).replace(/^d/i, ''));
  if (!Number.isInteger(idx) || idx < 0 || idx >= cup.config.diceCount) {
    return { ok: false, code: 'BAD_SLOT', error: `无法识别的骰位身份: ${String(slotRef)}` };
  }
  if (!cup.locks[idx]) {
    return { ok: false, code: 'NOT_LOCKED', error: `骰位 d${idx} 当前未锁定，无可撤回的保留动作` };
  }
  const redemption = live.at(-1);
  if (!redemption.lockSlots.includes(`d${idx}`)) {
    return { ok: false, code: 'SLOT_NOT_RETAINED_FOR_REWARD', error: `d${idx} 不在本次兑奖留存的锁骰格 ${redemption.lockSlots.join('、')} 中` };
  }
  // 通过骰杯引擎真正撤回保留动作（解锁并清出处信息），保证锁骰格当场读出同步变化。
  const unlock = applyAction(cup, { op: 'unlock', slot: idx });
  if (!unlock.ok) {
    return { ok: false, code: unlock.code, error: unlock.error };
  }
  redemption.revoked = true;
  redemption.revokedSeq = seq;
  ledger.revokedTotal += 1;
  return {
    ok: true,
    kind: 'retentionRevoke',
    slot: idx,
    slotId: `d${idx}`,
    refundedRedemptionId: redemption.redemptionId,
    refundedAmount: redemption.amount,
    // 撤回已把该笔兑换标记 revoked，rewardStatus 不再计入，剩余资格即当场重算值。
    grantsAfterRevoke: rewardStatus(ledger, cup).remainingGrants,
  };
}

// 同面历史甄别：两条历史可到达完全相同的骰面组合，但奖励可用性不同。
// 只认真实下一步奖励金额（当场重算）与剩余重掷数，不认缓存的历史结论。
// 两条历史须分别带自己的奖励账本，避免资格发放跨账本串账。
export function distinguishHistories(entryA, entryB, categoryId) {
  const { ledger: ledgerA, cup: cupA } = entryA;
  const { ledger: ledgerB, cup: cupB } = entryB;
  const quoteA = nextRewardAmount(ledgerA, cupA, categoryId);
  const quoteB = nextRewardAmount(ledgerB, cupB, categoryId);
  const statusA = rewardStatus(ledgerA, cupA);
  const statusB = rewardStatus(ledgerB, cupB);
  const sameFaces = JSON.stringify(quoteA.faces) === JSON.stringify(quoteB.faces);
  const describe = (status, quote) => ({
    sameFaces,
    nextAmount: quote.amount,
    rerollsLeft: quote.rerollsLeft,
    remainingGrants: status.remainingGrants,
    lockCellCount: status.lockCellCount,
    canRedeemNow: status.canRedeem,
    redeemable: status.canRedeem,
  });
  const a = describe(statusA, quoteA);
  const b = describe(statusB, quoteB);
  return {
    categoryId,
    sameFaces,
    historyA: a,
    historyB: b,
    // 只有“仍有资格 + 满足留存门槛 + 预算状态可继续”的历史还可兑奖。
    onlyOneRedeemable: a.redeemable !== b.redeemable,
    distinguishableBy: ['nextRewardAmount', 'rerollsLeft'],
  };
}
