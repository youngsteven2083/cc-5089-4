// 可重复使用的骰杯应用：运行在虚拟桌面窗口内，与 Node 断言共用 src/core 同一状态机。
// 所有画面只渲染引擎当前状态；未发生的掷骰没有任何结果可显示。

import {
  createCup, applyAction, legalOptions, readLockedCells,
  CATEGORIES, evaluateCategory,
} from '../src/core/index.mjs';
import { runReference } from '../src/core/replay.mjs';
import { buildProjectFile } from '../src/core/project.mjs';
import {
  createRewardPolicy, createRewardLedger, rewardStatus, redeemReward,
  revokeRetention, nextRewardAmount,
} from '../src/core/reward.mjs';
import { categoryProbabilities } from '../src/core/enumerate.mjs';

const PIP_LAYOUT = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

const TYPE_LABEL = {
  OPEN_ROLL: '开局掷骰',
  LOCK_DIE: '锁定骰格',
  UNLOCK_DIE: '解除锁定',
  REROLL: '重掷',
  REROLL_ALL_LOCKED_NOOP: '全锁定空掷',
  WAIVE_REROLL: '放弃重掷',
  REVOKE_WAIVE: '反悔复原',
  ROUND_END_COMMIT: '轮末提交',
  ACTION_REJECTED: '动作拒绝',
};

const PHASE_LABEL = {
  'await-open': '待开局 · 骰面尚未掷出',
  rolling: '滚动中 · 可锁定 / 重掷',
  scoring: '已放弃重掷 · 待计分（可反悔）',
};

const LOCK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function formatPublicAt(at) {
  if (!at) return '—';
  if (String(at).startsWith('T+')) return at;
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return String(at);
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}

function pipsHtml(face) {
  const on = new Set(PIP_LAYOUT[face] ?? []);
  let html = '';
  for (let i = 0; i < 9; i += 1) {
    html += `<span class="pip-cell">${on.has(i) ? '<span class="pip"></span>' : ''}</span>`;
  }
  return html;
}

export function mountCupApp(root, api) {
  root.innerHTML = `
    <div class="cup-app">
      <div class="cup-toolbar">
        <label class="field">种子
          <input id="cup-seed" type="number" min="0" step="1" value="20261205" aria-label="骰杯种子" />
        </label>
        <button class="btn" type="button" data-action="new-round">新开本轮（按种子）</button>
        <label class="field">所选记录
          <select id="cup-record-select" aria-label="项目记录"></select>
        </label>
        <button class="btn btn--primary" type="button" data-action="restore-record">恢复记录 · 再取锁骰格</button>
        <button class="btn" type="button" data-action="save-project">保存场景为项目文件</button>
        <button class="btn" type="button" data-action="import-project">导入项目文件</button>
      </div>
      <div class="cup-grid">
        <div class="cup-stage">
          <section class="panel">
            <div class="round-bar" id="cup-round-bar"></div>
          </section>
          <section class="panel">
            <h2 class="panel-title">骰池 · 点击骰格锁定/解锁<span class="panel-hint">按身份 d0–d4 结算，不按面值</span></h2>
            <div class="dice-row" id="dice-row"></div>
            <div class="controls-row" style="margin-top:12px">
              <button class="btn btn--primary btn--roll" type="button" data-action="roll" id="btn-roll">开局掷骰</button>
              <button class="btn btn--warn" type="button" data-action="waive" id="btn-waive">放弃最后一次重掷</button>
              <button class="btn btn--ok" type="button" data-action="revoke" id="btn-revoke">反悔 · 复原同一轮</button>
              <span class="controls-hint" id="controls-hint"></span>
            </div>
          </section>
          <section class="panel">
            <h2 class="panel-title">掷次账（独立台账）<span class="panel-hint">保留位 · 重掷次数 · 判分互不耦合</span></h2>
            <div class="ledger-grid" id="ledger-grid"></div>
            <div class="ledger-foot" id="ledger-foot"></div>
          </section>
        </div>
        <div class="cup-side">
          <section class="panel">
            <h2 class="panel-title">锁骰格 · 当场读出<span class="panel-hint">所属玩家 + 公开时点</span></h2>
            <div class="lock-readout" id="lock-readout"></div>
          </section>
          <section class="panel">
            <h2 class="panel-title">回合奖励器<span class="panel-hint">先留存兑奖，再允许撤回</span></h2>
            <div class="reward-panel" id="reward-panel"></div>
          </section>
          <section class="panel">
            <h2 class="panel-title">组合判分<span class="panel-hint">分值来源写入动作日志</span></h2>
            <div class="score-grid" id="score-grid"></div>
            <div class="score-total-line"><span>当前玩家记分卡总分</span><b id="score-total">0</b></div>
          </section>
          <section class="panel log-panel">
            <h2 class="panel-title">动作日志 · 本轮次序</h2>
            <ol class="action-log" id="action-log"></ol>
          </section>
        </div>
      </div>
    </div>`;

  const $ = (sel) => root.querySelector(sel);
  const seedInput = $('#cup-seed');
  const recordSelect = $('#cup-record-select');
  const roundBar = $('#cup-round-bar');
  const diceRow = $('#dice-row');
  const btnRoll = $('#btn-roll');
  const btnWaive = $('#btn-waive');
  const btnRevoke = $('#btn-revoke');
  const controlsHint = $('#controls-hint');
  const ledgerGrid = $('#ledger-grid');
  const ledgerFoot = $('#ledger-foot');
  const lockReadout = $('#lock-readout');
  const scoreGrid = $('#score-grid');
  const scoreTotal = $('#score-total');
  const actionLog = $('#action-log');

  let cup = createCup({ seed: Number(seedInput.value) || 0 });
  let currentRecordId = null;
  const rewardPolicy = createRewardPolicy();
  let rewardLedger = createRewardLedger(rewardPolicy);
  const probTable = categoryProbabilities().stats;

  function playerName(id) {
    return cup.config.players.find((p) => p.id === id)?.name ?? id;
  }

  function renderRecordOptions() {
    const records = api.store.records();
    recordSelect.innerHTML = records.length
      ? records.map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.title)}</option>`).join('')
      : '<option value="">（本地暂无记录）</option>';
    const wanted = currentRecordId ?? api.store.selectedId();
    if (wanted && records.some((r) => r.id === wanted)) recordSelect.value = wanted;
  }

  function renderRoundBar(legal) {
    const player = cup.config.players.find((p) => p.id === cup.currentPlayerId) ?? cup.config.players[0];
    roundBar.innerHTML = `
      <span class="round-pill">第 ${cup.round} 轮</span>
      <span class="player-badge" style="background:${player.color}"><span class="player-dot"></span>${escapeHtml(player.name)}（${escapeHtml(player.id)}）行动</span>
      <span class="phase-badge" data-phase="${cup.phase}">${PHASE_LABEL[cup.phase] ?? cup.phase}</span>
      <span class="round-pill" style="background:#f1f5f9;color:#475569">种子 ${cup.config.seed}</span>`;
    return player;
  }

  function renderDice() {
    diceRow.innerHTML = cup.dice.map((d, i) => {
      const locked = cup.locks[i];
      const meta = cup.lockProvenance[i];
      const owner = meta ? cup.config.players.find((p) => p.id === meta.playerId) : null;
      const ownerColor = owner?.color ?? '#2563eb';
      const face = d.face == null
        ? '<span class="die-question">?</span>'
        : pipsHtml(d.face);
      const ownerLine = locked
        ? `${escapeHtml(owner?.name ?? meta.playerId)} · 第 ${meta.lockedSeq} 步<br>${escapeHtml(formatPublicAt(meta.publicAt))}`
        : '点击锁定此格';
      return `
        <button type="button" class="die-cell ${locked ? 'is-locked' : ''}" id="die-cell-${i}"
          data-action="toggle-lock" data-slot="${i}" aria-pressed="${locked}"
          aria-label="骰位 ${d.id}，面值 ${d.face ?? '未掷出'}，${locked ? '已锁定' : '未锁定'}"
          style="--owner:${ownerColor}">
          <span class="die ${d.face == null ? 'die--unrolled' : ''}" id="die-face-${i}">${face}</span>
          <span class="die-slot">${d.id}${locked ? ' · 已锁' : ''}</span>
          <span class="die-lock-tag">${LOCK_SVG}<span>${locked ? escapeHtml(owner?.name ?? '已锁') : '锁定'}</span></span>
          <span class="die-owner-line">${ownerLine}</span>
        </button>`;
    }).join('');
  }

  function renderControls(legal) {
    if (legal.canOpenRoll) {
      btnRoll.textContent = '开局掷骰（5 枚）';
      btnRoll.disabled = false;
    } else if (legal.canReroll) {
      btnRoll.textContent = legal.allLocked
        ? `请求重掷（全锁定 · 空操作）`
        : `重掷未锁骰位（剩余 ${legal.rerollsLeft}）`;
      btnRoll.disabled = false;
    } else if (cup.phase === 'scoring') {
      btnRoll.textContent = '重掷不可用（先计分或反悔）';
      btnRoll.disabled = true;
    } else {
      btnRoll.textContent = `重掷（剩余 ${legal.rerollsLeft}）`;
      btnRoll.disabled = true;
    }
    btnWaive.disabled = !legal.canWaive;
    btnWaive.textContent = `放弃最后一次重掷（剩 ${legal.rerollsLeft}）`;
    btnRevoke.disabled = !legal.canRevokeWaive;
    if (cup.phase === 'scoring') {
      controlsHint.textContent = '已放弃剩余重掷：可在右侧选择组合计分结束本轮（轮末提交），或点击“反悔”把骰池与掷次账复原到放弃前的同一轮。放弃期间没有预掷任何结果。';
    } else if (cup.phase === 'await-open') {
      controlsHint.textContent = '骰面尚未掷出，画面只显示占位；点击“开局掷骰”后种子流才产生五枚骰面。';
    } else {
      controlsHint.textContent = '点击任意骰格按身份锁定/解锁（同面值的另一枚不会被连带锁定）；锁定骰位在重掷时点数稳定。尚未执行的掷骰不会提前显示。';
    }
  }

  function renderLedger(legal) {
    const l = cup.ledger;
    ledgerGrid.innerHTML = `
      <div class="ledger-item"><span class="ledger-k">重掷预算</span><span class="ledger-v">${cup.config.maxRerolls} <small>次/轮</small></span></div>
      <div class="ledger-item"><span class="ledger-k">已用有效重掷</span><span class="ledger-v">${l.effectiveRerolls}</span></div>
      <div class="ledger-item"><span class="ledger-k">剩余重掷</span><span class="ledger-v">${legal.rerollsLeft}</span></div>
      <div class="ledger-item"><span class="ledger-k">全锁定空操作</span><span class="ledger-v">${l.allLockedNoops}</span></div>`;
    ledgerFoot.textContent = `开局抽数 ${l.openingDraws} · 种子流累计抽数 ${cup.rng.draws} · LCG state ${cup.rng.state} · 动作序号 #${cup.seq} · 轮末提交记录 ${cup.retentionRegister.length} 条`;
  }

  function renderLockCells() {
    const cells = readLockedCells(cup);
    if (!cells.length) {
      lockReadout.innerHTML = '<div class="empty-state">当前没有锁定骰格。<br>点击上方骰面即可按骰位身份锁定；锁骰格会在此当场读出<b>格位 / 面值 / 锁定身份 / 所属玩家 / 公开时点</b>。</div>';
      return;
    }
    lockReadout.innerHTML = cells.map((c) => `
      <div class="lock-card" id="lock-card-${c.index}" style="--owner:${c.ownerColor}">
        <div class="lock-card-head">
          <span class="lock-card-title">${c.slotId} 锁骰格</span>
          <span class="lock-face-chip" data-lock-face="${c.index}">${c.face ?? '?'}</span>
          <span class="lock-card-owner"><span class="player-dot" style="background:${c.ownerColor}"></span>${escapeHtml(c.ownerName)}（${escapeHtml(c.ownerPlayerId)}）</span>
          <span class="lock-card-time">公开时点 第 ${c.lockedSeq} 步 · ${escapeHtml(formatPublicAt(c.publicAt))}</span>
        </div>
        <div class="lock-card-fields">
          <span>锁定身份：<b>${c.lockIdentity}</b>（槽位 #${c.index}，按身份而非面值结算）</span>
          <span>当前面值：<b data-lock-face-value="${c.index}">${c.face ?? '未掷出'}</b></span>
        </div>
      </div>`).join('');
  }

  function renderScores(legal) {
    const faces = cup.dice.map((d) => d.face);
    const ready = faces.every((f) => Number.isInteger(f));
    const card = cup.scorecards[cup.currentPlayerId] ?? {};
    scoreGrid.innerHTML = CATEGORIES.map((cat) => {
      const used = card[cat.id];
      let scoreText = '—';
      if (used) scoreText = used.score;
      else if (ready) scoreText = evaluateCategory(cat.id, faces).score;
      const disabled = !legal.canScore || used;
      return `
        <button type="button" class="score-btn ${used ? 'score-btn--used' : ''}"
          data-action="score" data-category="${cat.id}" ${disabled ? 'disabled' : ''}
          title="${escapeHtml(cat.name)}${used ? `：已计 ${used.score} 分` : ''}">
          <span class="cat-name">${escapeHtml(cat.name)}</span>
          <span class="cat-score" data-score-cat="${cat.id}">${scoreText}</span>
        </button>`;
    }).join('');
    const total = Object.values(card).reduce((sum, item) => sum + (item?.score ?? 0), 0);
    scoreTotal.textContent = `${total} 分`;
  }

  function renderLog() {
    actionLog.innerHTML = cup.events.map((e) => {
      const tone = e.type === 'ROUND_END_COMMIT' || e.type === 'REVOKE_WAIVE' ? 'log-entry--score'
        : e.type === 'ACTION_REJECTED' ? 'log-entry--reject'
        : e.type === 'REROLL_ALL_LOCKED_NOOP' ? 'log-entry--noop'
        : e.type === 'WAIVE_REROLL' ? 'log-entry--warn' : '';
      return `
        <li class="log-entry ${tone}" id="log-entry-${e.seq}">
          <div class="log-head">
            <span class="log-seq">#${String(e.seq).padStart(2, '0')}</span>
            <span class="log-type log-type--${e.type}">${TYPE_LABEL[e.type] ?? e.type}</span>
            <span class="log-player">${escapeHtml(playerName(e.playerId))} · 第${e.round}轮</span>
          </div>
          <div class="log-msg">${escapeHtml(e.message)}</div>
        </li>`;
    }).join('');
    actionLog.scrollTop = actionLog.scrollHeight;
  }

  function renderReward() {
    const panel = $('#reward-panel');
    const status = rewardStatus(rewardLedger, cup);
    const ready = cup.dice.every((d) => Number.isInteger(d.face));
    // 真实下一步奖励金额：当场按当前骰面重算 chance（演示默认组合），不使用历史缓存。
    let quote = null;
    if (ready) {
      try { quote = nextRewardAmount(rewardLedger, cup, 'chance'); } catch { quote = null; }
    }
    const liveRedemptions = status.redemptions.filter((r) => !r.revoked);
    panel.innerHTML = `
      <div class="reward-grid">
        <div class="reward-item"><span class="ledger-k">本回合资格</span><span class="ledger-v">${status.remainingGrants}/${status.granted}</span></div>
        <div class="reward-item"><span class="ledger-k">留存锁骰格</span><span class="ledger-v">${status.lockCellCount} 枚</span></div>
        <div class="reward-item"><span class="ledger-k">剩余重掷</span><span class="ledger-v">${status.rerollsLeft}</span></div>
        <div class="reward-item"><span class="ledger-k">下一步奖励(chance)</span><span class="ledger-v">${quote ? quote.amount : '—'}</span></div>
      </div>
      <div class="reward-actions">
        <button class="btn btn--small btn--primary" type="button" data-action="redeem-reward"
          ${status.canRedeem ? '' : 'disabled'}>用留存骰消耗一次奖励资格</button>
        <button class="btn btn--small btn--warn" type="button" data-action="revoke-retention"
          ${liveRedemptions.length && status.lockCellCount ? '' : 'disabled'}>撤回保留并退回资格</button>
      </div>
      <div class="reward-hint" id="reward-hint">${status.canRedeem
        ? '满足兑奖门槛：仍有资格且至少一枚锁骰格；兑奖后才允许撤回保留动作。'
        : status.remainingGrants === 0
          ? '本回合资格已兑完（撤回保留可退回资格）。'
          : '须先锁定至少一枚留存骰并完成掷骰，才能消耗奖励资格。'}</div>
      <ul class="reward-log">
        ${status.redemptions.map((r) => `<li class="${r.revoked ? 'is-revoked' : ''}">
          #${r.seq} 「${r.categoryId}」奖励 ${r.amount} · 留存 ${r.lockSlots.join('、')} · 兑时剩重掷 ${r.rerollsLeftAtRedeem}
          ${r.revoked ? `· 已撤回(第${r.revokedSeq}步退回)` : ''}
        </li>`).join('')}
      </ul>`;
  }

  function renderAll() {
    const legal = legalOptions(cup);
    renderRoundBar(legal);
    renderDice();
    renderControls(legal);
    renderLedger(legal);
    renderLockCells();
    renderReward();
    renderScores(legal);
    renderLog();
  }

  function restoreRecord(record, { silent = false } = {}) {
    if (!record || !record.referenceInput) {
      if (!silent) api.toast('该记录没有可重放的参考输入', 'warn');
      return false;
    }
    const run = runReference(record.referenceInput);
    cup = run.cup;
    rewardLedger = createRewardLedger(rewardPolicy);
    currentRecordId = record.id;
    seedInput.value = record.referenceInput.seed;
    renderRecordOptions();
    recordSelect.value = record.id;
    renderAll();
    const cells = run.lockCells;
    // silent 用于桌面启动时的自动恢复：外壳已有一条恢复提示，这里不再重复弹 Toast。
    if (!silent) {
      api.toast(
        `已恢复《${record.title}》并再取锁骰格：${cells.length ? cells.map((c) => `${c.slotId}=${c.face}（${c.ownerName}）`).join('、') : '无锁定格'}`,
        'ok',
      );
    }
    return true;
  }

  function handleAction(action, btn) {
    if (action === 'new-round') {
      const seed = Number(seedInput.value);
      if (!Number.isInteger(seed)) { api.toast('请输入整数种子', 'err'); return; }
      cup = createCup({ seed: seed >>> 0 });
      rewardLedger = createRewardLedger(rewardPolicy);
      currentRecordId = null;
      renderRecordOptions();
      renderAll();
      api.toast(`已按种子 ${seed >>> 0} 新开本轮；骰面未掷出，不会提前显示结果`, 'info');
      return;
    }
    if (action === 'restore-record') {
      const id = recordSelect.value;
      const record = api.store.getRecord(id) ?? api.store.getSelected();
      if (record) {
        api.store.selectRecord(record.id);
        api.refreshChip?.();
        restoreRecord(record);
      }
      return;
    }
    if (action === 'save-project') {
      const file = buildProjectFile({
        records: api.store.records(),
        selectedRecordId: api.store.selectedId(),
        source: 'desktop-cup-save',
      });
      api.download('dice-pool-retention.scenario.json', JSON.stringify(file, null, 2));
      api.toast('场景已随项目文件导出（本地记录也已持久化，重开桌面自动恢复）', 'ok');
      return;
    }
    if (action === 'import-project') {
      document.getElementById('project-file-input')?.click();
      return;
    }

    if (action === 'redeem-reward') {
      const res = redeemReward(rewardLedger, cup, 'chance');
      if (!res.ok) api.toast(`兑奖未执行：${res.error}（${res.code}）`, 'err');
      else api.toast(`已用留存骰 ${res.redemption.lockSlots.join('、')} 消耗奖励资格，获得 ${res.redemption.amount} 奖励`, 'ok');
      renderAll();
      return;
    }
    if (action === 'revoke-retention') {
      const firstLocked = cup.locks.findIndex(Boolean);
      const res = revokeRetention(rewardLedger, cup, firstLocked);
      if (!res.ok) api.toast(`撤回未执行：${res.error}（${res.code}）`, 'err');
      else api.toast(`已撤回 ${res.slotId} 的保留并解锁，奖励 ${res.refundedAmount} 资格退回（剩 ${res.grantsAfterRevoke}）`, 'warn');
      renderAll();
      return;
    }

    let result;
    if (action === 'roll') result = applyAction(cup, { op: 'roll' });
    else if (action === 'toggle-lock') result = applyAction(cup, { op: 'toggleLock', slot: Number(btn.dataset.slot) });
    else if (action === 'waive') result = applyAction(cup, { op: 'waive' });
    else if (action === 'revoke') result = applyAction(cup, { op: 'revoke' });
    else if (action === 'score') result = applyAction(cup, { op: 'score', category: btn.dataset.category });
    else return;

    if (!result.ok) {
      api.toast(`动作未执行：${result.error ?? result.code}`, 'err');
    } else if (action === 'roll' && result.kind === 'reroll' && result.noop) {
      api.toast('全锁定重掷为空操作：未动骰子的点数稳定，不消耗重掷次数', 'warn');
    } else if (action === 'waive') {
      api.toast(`已放弃剩余 ${result.rerollsLeft} 次重掷，可点“反悔”复原同一轮`, 'warn');
    } else if (action === 'revoke') {
      api.toast(`已反悔复原：骰池与掷次账回到放弃前，剩余重掷 ${result.rerollsLeft} 次`, 'ok');
    } else if (action === 'score') {
      api.toast(`轮末提交：「${result.evaluation.categoryName}」${result.evaluation.score} 分；保留位与掷次账已同时更新并轮换`, 'ok');
    }
    renderAll();
  }

  root.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-action]');
    if (!btn || !root.contains(btn)) return;
    handleAction(btn.dataset.action, btn);
  });

  recordSelect.addEventListener('change', () => {
    currentRecordId = recordSelect.value || null;
  });

  api.cupController = {
    getCup: () => cup,
    getRewardLedger: () => rewardLedger,
    getRewardStatus: () => rewardStatus(rewardLedger, cup),
    restoreRecord,
    restoreSelected: () => {
      const record = api.store.getSelected();
      if (record) restoreRecord(record);
      else api.toast('本地没有所选记录，请先导入项目文件', 'warn');
    },
    readLockCells: () => readLockedCells(cup),
    probTable,
  };

  renderRecordOptions();
  const selected = api.store.getSelected();
  if (selected?.referenceInput) {
    restoreRecord(selected, { silent: true });
  } else {
    renderAll();
  }
}
