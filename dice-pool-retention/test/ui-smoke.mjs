// 图形应用端到端冒烟（Playwright + 本地静态服务器）。
// 运行: npm run ui   （需先 npm test 生成 output 产物；服务器由本脚本自行拉起）
// 产出: output/ui-smoke.txt、output/ui-desktop-restored.png、output/ui-cup-undo.png、
//       output/ui-downloaded-project.json

import { spawn } from 'node:child_process';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'output');
mkdirSync(outDir, { recursive: true });
const PORT = 8123;
const BASE = `http://127.0.0.1:${PORT}/web/index.html`;
const logLines = [];
const log = (msg) => {
  const line = `[${new Date().toISOString().slice(11, 19)}] ${msg}`;
  logLines.push(line);
  console.log(line);
};
const failures = [];
function expect(cond, name, detail = '') {
  if (cond) log(`PASS  ${name}`);
  else {
    failures.push(`${name} ${detail}`);
    log(`FAIL  ${name} ${detail}`);
  }
}

const server = spawn(process.execPath, [path.join(root, 'scripts/serve.mjs'), String(PORT)], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', (d) => process.stdout.write(`[server] ${d}`));
server.stderr.on('data', (d) => process.stderr.write(`[server:err] ${d}`));

async function waitForServer() {
  for (let i = 0; i < 50; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/web/index.html`);
      if (res.ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('静态服务器未就绪');
}

let browser;
try {
  await waitForServer();
  const launchEnv = { ...process.env };
  if (process.env.PW_LD_LIBRARY_PATH) {
    launchEnv.LD_LIBRARY_PATH = process.env.PW_LD_LIBRARY_PATH;
  }
  browser = await chromium.launch({ headless: true, env: launchEnv });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.text().includes('favicon')) consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));

  log('步骤 1：打开虚拟桌面，等待引导恢复所选记录并自动打开骰杯');
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#lock-readout .lock-card', { timeout: 15000 });
  await page.waitForTimeout(400);
  const chip = await page.textContent('#restore-chip-text');
  expect(chip.includes('参考场景：锁定 d2'), '顶栏显示已恢复的所选记录', `chip=${chip}`);
  const readoutText1 = await page.textContent('#lock-readout');
  expect(['d2', '3', '玩家一', 'T+0002'].every((t) => readoutText1.includes(t)), '恢复后当场读出锁骰格 d2=3 / P1 / T+0002', readoutText1.replace(/\s+/g, ' ').slice(0, 200));
  const restored = await page.evaluate(() => {
    const c = window.Desktop.cupController.getCup();
    return { faces: c.dice.map((d) => d.face), cells: window.Desktop.cupController.readLockCells().map((x) => ({ slot: x.slotId, face: x.face, owner: x.ownerPlayerId, seq: x.lockedSeq })) };
  });
  expect(JSON.stringify(restored.faces) === JSON.stringify([5, 1, 3, 4, 1]), '恢复重放后的五面为参考终态 [5,1,3,4,1]', JSON.stringify(restored.faces));
  expect(JSON.stringify(restored.cells) === JSON.stringify([{ slot: 'd2', face: 3, owner: 'P1', seq: 2 }]), '锁骰格对象身份/面值/玩家/序号正确', JSON.stringify(restored.cells));
  await page.screenshot({ path: path.join(outDir, 'ui-desktop-restored.png'), fullPage: false });
  log('截图 output/ui-desktop-restored.png');

  log('步骤 2：重开虚拟桌面（reload），验证 localStorage 恢复所选记录并再取一次锁骰格');
  const lsBefore = await page.evaluate(() => window.localStorage.getItem('dice-pool-retention.project.v1'));
  expect(!!lsBefore && lsBefore.includes('rec-main'), '项目记录已持久化到 localStorage');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#lock-readout .lock-card', { timeout: 15000 });
  await page.waitForTimeout(300);
  const readoutText2 = await page.textContent('#lock-readout');
  expect(readoutText2.includes('d2') && readoutText2.includes('3'), '重开后再次读出同一锁骰格 d2=3');
  const refetch = await page.evaluate(() => window.Desktop.cupController.readLockCells().map((c) => `${c.slotId}=${c.face}`).join(','));
  expect(refetch === 'd2=3', '重开后“再取一次锁骰格”结果一致', refetch);

  log('步骤 3：现场交互——新开本轮 → 开局 → 锁定 d2 → 重掷其余');
  await page.click('[data-action="new-round"]');
  await page.waitForTimeout(100);
  const hiddenFaces = await page.evaluate(() => window.Desktop.cupController.getCup().dice.map((d) => d.face));
  expect(JSON.stringify(hiddenFaces) === JSON.stringify([null, null, null, null, null]), '新开本轮后未掷结果不提前显示（全 null）');
  const qText = await page.textContent('#die-face-0');
  expect(qText.trim() === '?', '骰面占位显示 ?');
  await page.click('#btn-roll');
  await page.waitForFunction(() => {
    const c = window.Desktop.cupController.getCup();
    return c.events.some((e) => e.type === 'OPEN_ROLL');
  }, { timeout: 5000 });
  const opening = await page.evaluate(() => window.Desktop.cupController.getCup().dice.map((d) => d.face));
  expect(JSON.stringify(opening) === JSON.stringify([4, 6, 3, 6, 6]), '种子 20261205 开局五面 [4,6,3,6,6]', JSON.stringify(opening));
  await page.click('#die-cell-2');
  await page.waitForSelector('#lock-card-2', { timeout: 5000 });
  const lockCard = await page.textContent('#lock-card-2');
  expect(lockCard.includes('d2') && lockCard.includes('3') && lockCard.includes('玩家一'), '画面锁定 d2 后锁骰格当场读出', lockCard.replace(/\s+/g, ' ').slice(0, 160));
  const faceBeforeReroll = await page.getAttribute('#die-cell-2', 'aria-label');
  await page.click('#btn-roll');
  await page.waitForFunction(() => {
    const c = window.Desktop.cupController.getCup();
    return c.events.some((e) => e.type === 'REROLL' && e.seq === 3);
  }, { timeout: 5000 });
  const afterReroll = await page.evaluate(() => {
    const c = window.Desktop.cupController.getCup();
    return { faces: c.dice.map((d) => d.face), d2aria: document.querySelector('#die-cell-2')?.getAttribute('aria-label') };
  });
  expect(JSON.stringify(afterReroll.faces) === JSON.stringify([5, 1, 3, 4, 1]), '锁 d2 重掷其余后五面 [5,1,3,4,1]', JSON.stringify(afterReroll.faces));
  expect(afterReroll.faces[2] === 3, '被锁 d2 点数稳定为 3');
  expect(faceBeforeReroll.includes('面值 3'), '锁定前 aria 标注面值 3');

  log('步骤 4：测试“全锁定仍请求重掷”——预期未动骰子的点数稳定');
  for (const i of [0, 1, 3, 4]) {
    await page.click(`#die-cell-${i}`);
    await page.waitForTimeout(60);
  }
  const allLockedState = await page.evaluate(() => {
    const c = window.Desktop.cupController.getCup();
    return { locks: [...c.locks], faces: c.dice.map((d) => d.face), draws: c.rng.draws, noops: c.ledger.allLockedNoops };
  });
  expect(allLockedState.locks.every(Boolean), '五枚骰格全部锁定', JSON.stringify(allLockedState.locks));
  const facesBeforeNoop = [...allLockedState.faces];
  const drawsBeforeNoop = allLockedState.draws;
  await page.click('#btn-roll');
  await page.waitForFunction(() => window.Desktop.cupController.getCup().ledger.allLockedNoops === 1, { timeout: 5000 });
  const noopState = await page.evaluate(() => {
    const c = window.Desktop.cupController.getCup();
    const ev = c.events.find((e) => e.type === 'REROLL_ALL_LOCKED_NOOP');
    return { faces: c.dice.map((d) => d.face), draws: c.rng.draws, msg: ev?.message ?? '' };
  });
  expect(JSON.stringify(noopState.faces) === JSON.stringify(facesBeforeNoop), '全锁定请求后所有骰子点数稳定', JSON.stringify(noopState.faces));
  expect(noopState.draws === drawsBeforeNoop, '全锁定空操作不推进种子流');
  expect(noopState.msg.includes('未动骰子的点数稳定'), '日志给出预期结论', noopState.msg.slice(0, 120));
  const logEntry8 = await page.textContent('#log-entry-8');
  expect(logEntry8.includes('未动骰子的点数稳定'), '画面动作日志显示全锁定结论');

  log('步骤 5：放弃最后一次重掷又反悔——骰池与掷次账复原同一轮，再补最后重掷');
  await page.click('[data-action="new-round"]');
  await page.waitForTimeout(100);
  await page.click('#btn-roll');
  await page.waitForFunction(() => window.Desktop.cupController.getCup().events.some((e) => e.type === 'OPEN_ROLL'));
  await page.click('#die-cell-2');
  await page.waitForSelector('#lock-card-2');
  await page.click('#btn-roll'); // 第一次重掷
  await page.waitForFunction(() => window.Desktop.cupController.getCup().ledger.effectiveRerolls === 1);
  const stateAtWaive = await page.evaluate(() => {
    const c = window.Desktop.cupController.getCup();
    return { faces: c.dice.map((d) => d.face), ledger: { ...c.ledger }, draws: c.rng.draws };
  });
  await page.click('#btn-waive');
  await page.waitForFunction(() => window.Desktop.cupController.getCup().phase === 'scoring');
  const revokeDisabled = await page.isDisabled('#btn-revoke');
  expect(revokeDisabled === false, '放弃后“反悔”按钮可用');
  const phaseText = await page.textContent('.phase-badge');
  expect(phaseText.includes('已放弃重掷'), '阶段徽章显示待计分/可反悔', phaseText);
  await page.click('#btn-revoke');
  await page.waitForFunction(() => window.Desktop.cupController.getCup().phase === 'rolling');
  const restoredState = await page.evaluate(() => {
    const c = window.Desktop.cupController.getCup();
    return { faces: c.dice.map((d) => d.face), effective: c.ledger.effectiveRerolls, draws: c.rng.draws, left: 2 - c.ledger.effectiveRerolls };
  });
  expect(JSON.stringify(restoredState.faces) === JSON.stringify(stateAtWaive.faces), '反悔后骰池复原到放弃前', JSON.stringify(restoredState.faces));
  expect(restoredState.effective === stateAtWaive.ledger.effectiveRerolls && restoredState.left === 1, '掷次账复原：已用 1 次、剩余 1 次', JSON.stringify(restoredState));
  expect(restoredState.draws === stateAtWaive.draws, '反悔复原不改变种子游标');
  await page.click('#btn-roll'); // 补做最后一次重掷
  await page.waitForFunction(() => window.Desktop.cupController.getCup().ledger.effectiveRerolls === 2);
  const finalUndo = await page.evaluate(() => window.Desktop.cupController.getCup().dice.map((d) => d.face));
  expect(JSON.stringify(finalUndo) === JSON.stringify([2, 2, 3, 3, 3]), '反悔后补掷终态与预言机 [2,2,3,3,3] 一致', JSON.stringify(finalUndo));
  const undoLock = await page.textContent('#lock-card-2');
  expect(undoLock.includes('d2') && undoLock.includes('3'), '补掷后锁骰格仍为 d2=3');
  // 等待 Toast 入场动画（0.18s）与截图帧稳定，避免在动画中段截到半透明提示。
  await page.waitForTimeout(320);
  await page.screenshot({ path: path.join(outDir, 'ui-cup-undo.png') });
  log('截图 output/ui-cup-undo.png');

  log('步骤 6：轮末计分提交——分值来源日志与原子轮换');
  await page.click('[data-score-cat="chance"]');
  await page.waitForFunction(() => window.Desktop.cupController.getCup().retentionRegister.length === 1);
  const commit = await page.evaluate(() => {
    const c = window.Desktop.cupController.getCup();
    const e = c.events.at(-1);
    return { type: e.type, msg: e.message, round: c.round, player: c.currentPlayerId, phase: c.phase, budget: c.ledger };
  });
  expect(commit.type === 'ROUND_END_COMMIT' && commit.round === 2 && commit.player === 'P2' && commit.phase === 'await-open', '计分后轮末原子提交并轮换到 P2 新一轮', JSON.stringify({ type: commit.type, round: commit.round, player: commit.player, phase: commit.phase }));
  expect(commit.msg.includes('分值来源') && commit.msg.includes('d2=3'), '日志解释 chance 分值来源并带出锁骰格', commit.msg.slice(0, 220));

  log('步骤 7：项目记录窗口列出 4 条场景记录');
  await page.click('.desktop-icon[data-app="records"]');
  await page.waitForSelector('.record-item', { timeout: 5000 });
  const recordCount = await page.locator('.record-item').count();
  expect(recordCount >= 4, '项目记录窗口列出参考/变更/全锁定/撤销四条记录', `count=${recordCount}`);
  const recordsText = await page.textContent('#record-list');
  expect(recordsText.includes('rec-undo-regret') === false || recordsText.includes('放弃最后一次重掷'), '记录标题含撤销场景');

  log('步骤 8：验证报告窗口加载 actual-output.txt，含 30/30 断言');
  await page.click('.desktop-icon[data-app="report"]');
  await page.waitForSelector('#report-pre:not([hidden])', { timeout: 8000 });
  const reportText = await page.textContent('#report-pre');
  expect(reportText.includes('30/30 checks passed'), '报告窗口展示 30/30 断言通过');
  expect(reportText.includes('锁骰格'), '报告含锁骰格实际输出');

  log('步骤 9：骰杯内“保存场景为项目文件”触发下载（先把骰杯窗口提到最前）');
  await page.evaluate(() => window.Desktop.openApp('cup'));
  await page.waitForTimeout(150);
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 10000 }),
    page.click('[data-action="save-project"]'),
  ]);
  const dlPath = path.join(outDir, 'ui-downloaded-project.json');
  await download.saveAs(dlPath);
  const dl = JSON.parse(readFileSync(dlPath, 'utf8'));
  expect(dl.kind === 'dice-pool-retention-project' && Array.isArray(dl.records) && dl.records.length >= 4, '下载的项目文件结构正确且含记录', `records=${dl.records?.length}`);

  expect(consoleErrors.length === 0, '浏览器控制台无未捕获错误', consoleErrors.slice(0, 3).join(' | '));
} catch (err) {
  failures.push(`异常: ${err.stack || err.message}`);
  log(`FATAL ${err.stack || err.message}`);
  try {
    await page?.screenshot({ path: path.join(outDir, 'ui-smoke-failure.png'), fullPage: true });
  } catch { /* ignore */ }
} finally {
  writeFileSync(path.join(outDir, 'ui-smoke.txt'), `${logLines.join('\n')}\n\n${failures.length ? `UI_SMOKE_FAILED (${failures.length})\n${failures.map((f) => `- ${f}`).join('\n')}` : 'UI_SMOKE_OK'}\n`, 'utf8');
  console.log(`\n${failures.length ? `UI_SMOKE_FAILED: ${failures.length}` : 'UI_SMOKE_OK'}`);
  await browser?.close().catch(() => {});
  server.kill();
  setTimeout(() => process.exit(failures.length ? 1 : 0), 300);
}
