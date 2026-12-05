// 概率与配方维护窗口：展示 6^5 穷举概率、并列最高分校正，并对项目记录里的
// 可执行配方跑双策略核验（锁位图编译 vs 身份重放），定位陈旧引用与同面错绑。

import { categoryProbabilities, tiedHighestStats, scoreTable } from '../src/core/enumerate.mjs';
import { verifyRecipe } from '../src/core/recipe.mjs';
import { CATEGORIES } from '../src/core/scoring.mjs';

const CAT_NAME = Object.fromEntries(CATEGORIES.map((c) => [c.id, c.name]));

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

export function mountProbApp(root) {
  const { total, stats } = categoryProbabilities();
  const ties = tiedHighestStats();
  const tiedTotal = ties.tieGroups.reduce((n, g) => n + g.count, 0);

  root.innerHTML = `
    <div class="prob-app">
      <p class="prob-banner">
        穷举 <b>${total}</b> 个有序骰池（按槽位身份 d0..d4，等概率 1/${total}）。
        其中 <span class="prob-tie">${tiedTotal}</span> 个骰池的最高分由多个组合并列，
        例题与奖励建议必须列出全部并列组合，不得只报一个。
      </p>
      <div class="prob-tabs">
        <button class="btn btn--small btn--primary" type="button" data-probtab="table">穷举概率表</button>
        <button class="btn btn--small" type="button" data-probtab="tie">并列最高分</button>
        <button class="btn btn--small" type="button" data-probtab="recipe">配方核查</button>
      </div>
      <div id="prob-body"></div>
    </div>`;

  const body = root.querySelector('#prob-body');

  function renderTable() {
    const rows = Object.entries(stats).map(([id, s]) => `
      <tr>
        <td>${escapeHtml(CAT_NAME[id])} <small>(${id})</small></td>
        <td>${s.hit}</td>
        <td>${s.probability.toFixed(6)}</td>
        <td>${s.expectedScore.toFixed(4)}</td>
        <td>${s.conditionalScore.toFixed(4)}</td>
      </tr>`).join('');
    body.innerHTML = `
      <table class="prob-table">
        <thead><tr><th>组合</th><th>命中数</th><th>概率</th><th>期望分</th><th>命中条件均分</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <p class="prob-banner" style="margin-top:8px">概率与期望分均由穷举当场计算，用于校正手写例题；四舍五入到 6 位小数。</p>`;
  }

  function renderTie() {
    const groupHtml = ties.tieGroups.map((g) => `
      <li>并列组合 ${g.winners.map((w) => escapeHtml(CAT_NAME[w] ?? w)).join('、')}：<b>${g.count}</b> 个骰池</li>`).join('');
    const sampleHtml = ties.samples.map((s) => {
      const t = scoreTable(s.faces);
      return `<li>骰面 [${s.faces.join(',')}] → 最高分 ${s.maxScore}，并列：${t.topCategories.map((r) => escapeHtml(r.categoryName)).join('、')}</li>`;
    }).join('');
    body.innerHTML = `
      <p class="prob-banner">并列最高分分组（共 ${tiedTotal}/${total} 个骰池）：</p>
      <ul class="reward-log">${groupHtml}</ul>
      <p class="prob-banner" style="margin-top:10px">样例（穷举校正“唯一最高分”的错误表述）：</p>
      <ul class="reward-log">${sampleHtml}</ul>`;
  }

  function renderRecipe() {
    const records = window.Desktop?.store?.records() ?? [];
    const recipeRecords = records.filter((r) => typeof r.scenario === 'string' && r.scenario.startsWith('recipe:'));
    if (!recipeRecords.length) {
      body.innerHTML = '<div class="empty-state">项目仓库里还没有可执行配方记录。请先运行 npm test 生成项目文件并重开桌面。</div>';
      return;
    }
    const items = recipeRecords.map((r) => {
      // 项目记录包了一层元数据；核验前还原为纯配方（referenceInput 即原始可执行配方）。
      const recipe = r.referenceInput;
      let verdict;
      try {
        const v = verifyRecipe(recipe, { iterations: 30 });
        verdict = {
          ok: v.ok,
          bitmapBlindSpot: v.bitmapBlindSpot,
          bitmap: v.bitmap?.ok,
          replay: v.replay?.ok,
          stale: v.staleReferences?.length ?? 0,
          problems: v.problems,
          bench: v.benchmark,
          missing: v.shape && !v.shape.ok ? v.shape.missingFields : null,
        };
      } catch (err) {
        verdict = { ok: false, error: err.message };
      }
      const status = verdict.missing
        ? `缺字段：${verdict.missing.join('、')}`
        : `${verdict.ok ? '通过' : '失败'} · 位图${verdict.bitmap ? '过' : '拦'} · 重放${verdict.replay ? '过' : '拦'} · 陈旧引用${verdict.stale}${verdict.bitmapBlindSpot ? ' · 位图盲区' : ''}`;
      return `<li class="${verdict.ok ? '' : 'is-revoked'}">
        <b>${escapeHtml(r.id)}</b><br><small>${escapeHtml(status)}</small>
        ${verdict.problems?.length ? `<pre class="prob-problems">${escapeHtml(verdict.problems.join('\n'))}</pre>` : ''}
        ${verdict.bench ? `<small>位图 ${verdict.bench.bitmapNsPerCheck}ns vs 重放 ${verdict.bench.replayNsPerCheck}ns（${verdict.bench.replayOverBitmap}×），选定 ${verdict.bench.chosenStrategy}</small>` : ''}
      </li>`;
    }).join('');
    body.innerHTML = `
      <p class="prob-banner">对项目仓库中的可执行配方逐一跑双策略核验：身份重放为权威，锁位图仅快速预筛。</p>
      <ul class="reward-log" style="max-height:420px">${items}</ul>`;
  }

  root.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-probtab]');
    if (!btn) return;
    root.querySelectorAll('[data-probtab]').forEach((b) => b.classList.toggle('btn--primary', b === btn));
    const tab = btn.dataset.probtab;
    if (tab === 'table') renderTable();
    else if (tab === 'tie') renderTie();
    else renderRecipe();
  });

  renderTable();
}
