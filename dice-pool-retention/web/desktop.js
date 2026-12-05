// 虚拟桌面外壳：图标、可拖动窗口、Toast、时钟、项目记录仓库引导，
// 以及“项目记录”和“断言与实际输出”两个内置窗口。骰杯应用在 cup-app.js。

import { createRecordStore, createLocalStorageAdapter } from '../src/core/project.mjs';
import { mountCupApp } from './cup-app.js';
import { mountProbApp } from './prob-app.js';

const layer = document.getElementById('window-layer');
const toastLayer = document.getElementById('toast-layer');
const chipText = document.getElementById('restore-chip-text');
const chip = document.getElementById('restore-chip');
const clockEl = document.getElementById('desktop-clock');
const fileInput = document.getElementById('project-file-input');

function toast(message, kind = 'info', ttl = 4200) {
  const el = document.createElement('div');
  el.className = `toast toast--${kind}`;
  el.textContent = message;
  toastLayer.appendChild(el);
  // 快速连续动作时最多保留 4 条，最早的一条立即让出位置，避免堆叠遮住日志/记分板。
  while (toastLayer.children.length > 4) {
    toastLayer.firstElementChild?.remove();
  }
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, ttl);
}

function download(filename, text) {
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

const storage = createLocalStorageAdapter(window.localStorage);
const store = createRecordStore(storage);

const api = {
  store,
  toast,
  download,
  openApp(id) { return openApp(id); },
  refreshChip,
};
window.Desktop = api;

function refreshChip() {
  const selected = store.getSelected();
  if (selected) {
    chip.classList.remove('is-error');
    chipText.textContent = `已恢复所选记录：${selected.title}`;
    chip.title = selected.id;
  } else {
    chip.classList.add('is-error');
    chipText.textContent = '暂无所选记录（打开“项目记录”可导入项目文件）';
  }
}

// ---------------- 窗口管理 ----------------
const windows = new Map();
let zTop = 30;

const ICON_SVG = {
  cup: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="6" width="18" height="14" rx="3"/><circle cx="8.5" cy="13" r="1.4" fill="currentColor" stroke="none"/><circle cx="15.5" cy="13" r="1.4" fill="currentColor" stroke="none"/><path d="M8 6c0-2.5 8-2.5 8 0"/></svg>',
  records: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 3h9l3 3v15H6z"/><path d="M15 3v3h3"/><line x1="9" y1="11" x2="15" y2="11"/><line x1="9" y1="15" x2="15" y2="15"/></svg>',
  report: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/><path d="M14.5 16.5l1.5 1.5 3-3.5"/></svg>',
  prob: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>',
};

const APPS = {
  cup: {
    title: '可重复使用骰杯 · 骰池保留',
    sub: '锁定身份 / 重掷 / 轮末提交',
    width: 1200, height: 780,
    icon: ICON_SVG.cup,
    mount: mountCupApp,
  },
  records: {
    title: '项目记录',
    sub: '场景项目文件 · 恢复所选记录',
    width: 720, height: 600,
    icon: ICON_SVG.records,
    mount: mountRecordsApp,
  },
  report: {
    title: '断言与实际输出',
    sub: 'output/actual-output.txt · side-by-side.md',
    width: 860, height: 640,
    icon: ICON_SVG.report,
    mount: mountReportApp,
  },
  prob: {
    title: '概率与配方维护',
    sub: '穷举概率 · 并列最高分 · 双策略配方核查',
    width: 920, height: 680,
    icon: ICON_SVG.prob,
    mount: mountProbApp,
  },
};

function focusWindow(id) {
  const win = windows.get(id);
  if (!win) return;
  zTop += 1;
  win.el.style.zIndex = String(zTop);
}

function closeApp(id) {
  const win = windows.get(id);
  if (!win) return;
  win.el.remove();
  windows.delete(id);
}

function makeDraggable(el, handle) {
  let drag = null;
  handle.addEventListener('pointerdown', (ev) => {
    if (ev.target.closest('.win-btn')) return;
    const rect = el.getBoundingClientRect();
    const layerRect = layer.getBoundingClientRect();
    drag = {
      dx: ev.clientX - rect.left,
      dy: ev.clientY - rect.top,
      maxLeft: layerRect.width - 80,
      maxTop: layerRect.height - 44,
    };
    handle.setPointerCapture(ev.pointerId);
  });
  handle.addEventListener('pointermove', (ev) => {
    if (!drag) return;
    const layerRect = layer.getBoundingClientRect();
    let left = ev.clientX - layerRect.left - drag.dx;
    let top = ev.clientY - layerRect.top - drag.dy;
    left = Math.min(Math.max(left, -el.offsetWidth + 120), drag.maxLeft);
    top = Math.min(Math.max(top, 0), drag.maxTop);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  });
  handle.addEventListener('pointerup', () => { drag = null; });
  handle.addEventListener('pointercancel', () => { drag = null; });
}

function openApp(id) {
  if (!APPS[id]) return null;
  if (windows.has(id)) {
    focusWindow(id);
    return windows.get(id);
  }
  const def = APPS[id];
  const el = document.createElement('section');
  el.className = `window window--${id}`;
  el.dataset.window = id;
  const width = Math.min(def.width, window.innerWidth - 24);
  const height = Math.min(def.height, window.innerHeight - 64);
  el.style.width = `${width}px`;
  el.style.height = `${height}px`;
  const cascade = windows.size;
  // 初始位置避开左侧桌面图标列（图标列约占 x<130）。
  el.style.left = `${Math.max(140, Math.min(150 + cascade * 28, window.innerWidth - width - 20))}px`;
  el.style.top = `${Math.max(6, Math.min(58 + cascade * 24, window.innerHeight - height - 12))}px`;
  el.style.zIndex = String(++zTop);
  el.innerHTML = `
    <div class="window-titlebar">
      <span class="window-title-icon">${def.icon}</span>
      <span class="window-title">${def.title}</span>
      <span class="window-title-sub">${def.sub ?? ''}</span>
      <div class="window-controls">
        <button class="win-btn" type="button" data-win="min" aria-label="收起">—</button>
        <button class="win-btn win-btn--close" type="button" data-win="close" aria-label="关闭">✕</button>
      </div>
    </div>
    <div class="window-body"></div>`;
  layer.appendChild(el);
  const body = el.querySelector('.window-body');
  const win = { el, body, def };
  windows.set(id, win);
  makeDraggable(el, el.querySelector('.window-titlebar'));
  el.addEventListener('pointerdown', () => focusWindow(id), true);
  el.querySelector('[data-win="close"]').addEventListener('click', () => closeApp(id));
  el.querySelector('[data-win="min"]').addEventListener('click', () => {
    el.style.display = el.style.display === 'none' ? 'flex' : 'none';
  });
  def.mount(body, api);
  focusWindow(id);
  return win;
}

// ---------------- 项目记录窗口 ----------------
function mountRecordsApp(root, api) {
  root.innerHTML = `
    <div class="records-app">
      <div class="records-toolbar">
        <button class="btn btn--primary" type="button" data-rec="import">导入项目文件（JSON）</button>
        <button class="btn" type="button" data-rec="export">导出当前项目文件</button>
        <button class="btn" type="button" data-rec="reopen-cup">打开骰杯并恢复所选记录</button>
      </div>
      <div class="record-list" id="record-list"></div>
    </div>`;
  const list = root.querySelector('#record-list');

  function render() {
    const records = api.store.records();
    const selectedId = api.store.selectedId();
    if (!records.length) {
      list.innerHTML = '<div class="empty-state">本地还没有项目记录。桌面首次启动会自动载入随项目保存的 dice-pool-retention.scenario.json；也可以导入该文件。</div>';
      return;
    }
    list.innerHTML = records.map((r) => {
      const cells = r.actualLockCells ?? [];
      const cellText = cells.length
        ? cells.map((c) => `${c.slotId}=${c.face}@${c.ownerPlayerId}/#${c.lockedSeq}`).join('，')
        : '（无锁骰格快照）';
      return `
        <article class="record-item ${r.id === selectedId ? 'is-selected' : ''}" data-record-id="${r.id}">
          <div class="record-title">${r.id === selectedId ? '★ ' : ''}${r.title ?? r.id}</div>
          <div class="record-meta">id: ${r.id}${r.referenceInput?.seed != null ? ` · seed: ${r.referenceInput.seed}` : ''}${r.scenario ? ` · 场景: ${r.scenario}` : ''}<br>锁骰格快照: ${cellText}</div>
          <div class="record-actions">
            <button class="btn btn--small btn--primary" type="button" data-rec="restore" data-id="${r.id}">恢复并再取锁骰格</button>
            <button class="btn btn--small" type="button" data-rec="select" data-id="${r.id}">设为所选记录</button>
            <button class="btn btn--small" type="button" data-rec="export-one" data-id="${r.id}">导出项目 JSON</button>
          </div>
        </article>`;
    }).join('');
  }

  root.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-rec]');
    if (!btn) return;
    const kind = btn.dataset.rec;
    if (kind === 'import') {
      fileInput.click();
      return;
    }
    if (kind === 'export') {
      api.download('dice-pool-retention.scenario.json', api.store.exportJson());
      api.toast('项目文件已导出', 'ok');
      return;
    }
    if (kind === 'reopen-cup') {
      api.openApp('cup');
      setTimeout(() => api.cupController?.restoreSelected(), 60);
      return;
    }
    const id = btn.dataset.id;
    if (kind === 'select') {
      api.store.selectRecord(id);
      api.refreshChip();
      render();
      api.toast(`已选择记录：${api.store.getRecord(id).title}`, 'ok');
    } else if (kind === 'restore') {
      api.store.selectRecord(id);
      api.refreshChip();
      render();
      api.openApp('cup');
      setTimeout(() => api.cupController?.restoreRecord(api.store.getRecord(id)), 80);
    } else if (kind === 'export-one') {
      const r = api.store.getRecord(id);
      api.download(`${r.id}.json`, JSON.stringify({ kind: 'dice-pool-retention-project', records: [r], selectedRecordId: r.id }, null, 2));
    }
  });

  render();
  api.recordsApp = { render };
}

// ---------------- 验证报告窗口 ----------------
function mountReportApp(root, api) {
  root.innerHTML = `
    <div class="report-app">
      <div class="report-tabs">
        <button class="btn btn--small btn--primary" type="button" data-report="actual-output.txt">实际输出 + 30 项断言</button>
        <button class="btn btn--small" type="button" data-report="side-by-side.md">锁骰格并排核对</button>
        <button class="btn btn--small" type="button" data-report="canonical-trace.json">完整重放轨迹 JSON</button>
      </div>
      <div class="report-loading" id="report-loading">正在加载报告…</div>
      <pre class="report-pre" id="report-pre" hidden></pre>
    </div>`;
  const pre = root.querySelector('#report-pre');
  const loading = root.querySelector('#report-loading');

  async function load(name) {
    loading.hidden = false;
    loading.textContent = `正在加载 /output/${name} …`;
    pre.hidden = true;
    try {
      const res = await fetch(`/output/${name}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      pre.textContent = text;
      loading.hidden = true;
      pre.hidden = false;
    } catch (err) {
      loading.textContent = `无法加载 ${name}（${err.message}）。请先运行 npm test 生成 output/ 产物，并通过 npm start 打开桌面。`;
    }
  }
  root.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-report]');
    if (btn) load(btn.dataset.report);
  });
  load('actual-output.txt');
}

// ---------------- 全局交互与启动 ----------------
document.querySelectorAll('.desktop-icon').forEach((icon) => {
  icon.addEventListener('click', () => openApp(icon.dataset.app));
});
document.getElementById('btn-open-cup').addEventListener('click', () => openApp('cup'));

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    api.store.replaceProject(text);
    api.refreshChip();
    api.recordsApp?.render();
    api.toast(`项目文件已导入：${file.name}，所选记录已恢复`, 'ok');
    const cupWin = windows.get('cup');
    if (cupWin) setTimeout(() => api.cupController?.restoreSelected(), 80);
    else openApp('cup');
  } catch (err) {
    api.toast(`项目文件解析失败：${err.message}`, 'err');
  } finally {
    fileInput.value = '';
  }
});

function tickClock() {
  clockEl.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
}
setInterval(tickClock, 1000);
tickClock();

refreshChip();

// 启动：优先载入随项目保存的场景文件作为种子记录（localStorage 已有则只补新记录），
// 然后恢复所选记录并直接打开骰杯——即“重开虚拟桌面后恢复所选记录，再取一次锁骰格”。
fetch('/project/dice-pool-retention.scenario.json')
  .then((r) => (r.ok ? r.json() : null))
  .then((file) => {
    if (file) {
      try {
        store.mergeSeedProject(file);
        refreshChip();
      } catch (err) {
        console.warn('种子项目文件合并失败', err);
      }
    }
    bootOpenCup();
  })
  .catch(() => bootOpenCup());

function bootOpenCup() {
  const selected = store.getSelected();
  if (selected) {
    toast(`虚拟桌面已恢复所选记录：${selected.title}`, 'ok', 5200);
    openApp('cup');
  } else {
    toast('欢迎来到骰池保留虚拟桌面：单击左侧“可重复使用骰杯”图标即可打开', 'info', 5200);
  }
}
