// 维护任务图形端到端冒烟（Playwright + 本地静态服务器）。
// 覆盖：在可重复使用骰杯窗口操作奖励器（先留存兑奖、再撤回）、重开“只锁两颗骰”
// 示例核对锁定面与可重掷数、概率与配方窗口（穷举概率/并列最高分/双策略核查）、
// 全锁定仍请求重掷复测（未动骰子点数稳定）、同面错绑在窗口被身份重放抓出。
// 运行: PW_LD_LIBRARY_PATH=... node test/ui-smoke-maintenance.mjs

import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'output');
mkdirSync(outDir, { recursive: true });
const PORT = 8124;
const BASE = `http://127.0.0.1:${PORT}/web/index.html`;
const logLines = [];
const log = (msg) => { const line = `[${new Date().toISOString().slice(11, 19)}] ${msg}`; logLines.push(line); console.log(line); };
const failures = [];
function expect(cond, name, detail = '') {
  if (cond) log(`PASS  ${name}`);
  else { failures.push(`${name} ${detail}`); log(`FAIL  ${name} ${detail}`); }
}

const server = spawn(process.execPath, [path.join(root, 'scripts/serve.mjs'), String(PORT)], {
  cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
});
server.stderr.on('data', (d) => process.stderr.write(`[server:err] ${d}`));

async function waitForServer() {
  for (let i = 0; i < 50; i += 1) {
    try { const res = await fetch(`http://127.0.0.1:${PORT}/web/index.html`); if (res.ok) return; } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('静态服务器未就绪');
}

let browser;
try {
  await waitForServer();
  const launchEnv = { ...process.env };
  if (process.env.PW_LD_LIBRARY_PATH) launchEnv.LD_LIBRARY_PATH = process.env.PW_LD_LIBRARY_PATH;
  browser = await chromium.launch({ headless: true, env: launchEnv });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (msg) => { if (msg.type() === 'error' && !msg.text().includes('favicon')) consoleErrors.push(msg.text()); });
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));

  log('步骤 1：打开桌面并恢复所选记录，骰杯窗口出现奖励器面板');
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#reward-panel', { timeout: 15000 });
  const rewardText0 = await page.textContent('#reward-panel');
  expect(rewardText0.includes('本回合资格'), '奖励器面板渲染资格/留存/剩余重掷/下一步奖励', rewardText0.replace(/\s+/g, ' ').slice(0, 160));

  log('步骤 2：新开本轮 → 开局 → 锁 d0 → 重掷，验证无留存不能兑奖、有留存可兑');
  await page.click('[data-action="new-round"]');
  await page.fill('#cup-seed', '4706');
  await page.click('[data-action="new-round"]');
  await page.click('#btn-roll');
  await page.waitForFunction(() => window.Desktop.cupController.getCup().events.some((e) => e.type === 'OPEN_ROLL'));
  // 未锁定先看兑奖按钮：无留存骰时必须禁用（门槛在 UI 生效）。
  const btnRedeemDisabledBefore = await page.isDisabled('[data-action="redeem-reward"]');
  expect(btnRedeemDisabledBefore, '无锁骰格时兑奖按钮禁用');
  await page.click('#die-cell-0');
  await page.waitForSelector('#lock-card-0');
  await page.click('#btn-roll'); // 第一次重掷，剩 1
  await page.waitForFunction(() => window.Desktop.cupController.getCup().ledger.effectiveRerolls === 1);
  const btnRedeemEnabled = await page.isDisabled('[data-action="redeem-reward"]');
  expect(btnRedeemEnabled === false, '锁定并掷骰后兑奖按钮可用');
  const statusBefore = await page.evaluate(() => window.Desktop.cupController.getRewardStatus());
  expect(statusBefore.canRedeem === true && statusBefore.remainingGrants === 1 && statusBefore.rerollsLeft === 1,
    '兑奖前：资格 1、剩余重掷 1、有留存', JSON.stringify(statusBefore));

  log('步骤 3：用留存骰消耗一次奖励资格，再撤回保留并退回资格');
  await page.click('[data-action="redeem-reward"]');
  await page.waitForFunction(() => window.Desktop.cupController.getRewardStatus().remainingGrants === 0);
  const afterRedeem = await page.evaluate(() => {
    const cup = window.Desktop.cupController.getCup();
    const st = window.Desktop.cupController.getRewardStatus();
    return { grants: st.remainingGrants, lock0: cup.locks[0], redemptions: st.redemptions.length };
  });
  expect(afterRedeem.grants === 0 && afterRedeem.lock0 === true && afterRedeem.redemptions === 1, '兑奖消耗资格且锁骰格仍在', JSON.stringify(afterRedeem));
  await page.click('[data-action="revoke-retention"]');
  await page.waitForFunction(() => window.Desktop.cupController.getRewardStatus().remainingGrants === 1);
  const afterRevoke = await page.evaluate(() => {
    const cup = window.Desktop.cupController.getCup();
    const st = window.Desktop.cupController.getRewardStatus();
    const revoked = st.redemptions.every((r) => r.revoked === true);
    return { grants: st.remainingGrants, lock0: cup.locks[0], revoked };
  });
  expect(afterRevoke.grants === 1 && afterRevoke.lock0 === false && afterRevoke.revoked, '撤回后解锁并退回资格', JSON.stringify(afterRevoke));
  await page.screenshot({ path: path.join(outDir, 'ui-maintenance-reward.png') });

  log('步骤 4：重开“只锁两颗骰”示例，核对锁定面与可重掷数');
  const twoLockedId = 'rec-recipe-two-locked';
  await page.evaluate((id) => {
    window.Desktop.store.selectRecord(id);
    window.Desktop.openApp('cup');
  }, twoLockedId);
  await page.waitForTimeout(120);
  await page.evaluate(() => window.Desktop.cupController.restoreSelected());
  await page.waitForSelector('#lock-card-0', { timeout: 8000 });
  await page.waitForSelector('#lock-card-2', { timeout: 8000 });
  const twoLock = await page.evaluate(() => {
    const cup = window.Desktop.cupController.getCup();
    return {
      cells: window.Desktop.cupController.readLockCells().map((c) => ({ slot: c.slotId, face: c.face })),
      faces: cup.dice.map((d) => d.face),
      rerollsLeft: cup.config.maxRerolls - cup.ledger.effectiveRerolls,
      unlocked: cup.dice.map((d, i) => (cup.locks[i] ? -1 : i)).filter((i) => i >= 0),
    };
  });
  expect(JSON.stringify(twoLock.cells) === JSON.stringify([{ slot: 'd0', face: 2 }, { slot: 'd2', face: 2 }]),
    '只锁两颗：锁骰格 d0=2、d2=2', JSON.stringify(twoLock.cells));
  expect(twoLock.rerollsLeft === 1, '只锁两颗示例可重掷数为 1', String(twoLock.rerollsLeft));
  expect(JSON.stringify(twoLock.faces) === JSON.stringify([2, 1, 2, 2, 3]), '只锁两颗终面 [2,1,2,2,3]', JSON.stringify(twoLock.faces));
  expect(JSON.stringify(twoLock.unlocked) === JSON.stringify([1, 3, 4]), '未锁可重掷槽位为 d1、d3、d4（建议未错绑）', JSON.stringify(twoLock.unlocked));

  log('步骤 5：概率与配方维护窗口——穷举概率、并列最高分、双策略核查');
  await page.click('.desktop-icon[data-app="prob"]');
  await page.waitForSelector('.prob-table', { timeout: 8000 });
  const probText = await page.textContent('.prob-app');
  expect(probText.includes('7776') && probText.includes('0.000772'), '穷举概率表展示 7776 骰池与骰王概率', probText.replace(/\s+/g, ' ').slice(0, 120));
  await page.click('[data-probtab="tie"]');
  await page.waitForFunction(() => document.querySelector('#prob-body')?.textContent.includes('1230'));
  const tieText = await page.textContent('#prob-body');
  expect(tieText.includes('1380') && tieText.includes('三条') && tieText.includes('机会'), '并列最高分窗口显示 1380 与三条+机会分组', tieText.replace(/\s+/g, ' ').slice(0, 160));
  await page.click('[data-probtab="recipe"]');
  await page.waitForFunction(() => document.querySelector('#prob-body')?.textContent.includes('recipe-misbound-twin'), null, { timeout: 8000 });
  const recipeText = await page.textContent('#prob-body');
  expect(recipeText.includes('位图盲区'), '同面错绑配方在窗口被标为位图盲区', recipeText.replace(/\s+/g, ' ').slice(0, 200));
  expect(recipeText.includes('recipe-stale-reference') && recipeText.includes('陈旧引用'), '陈旧引用配方在窗口被定位', recipeText.replace(/\s+/g, ' ').slice(0, 200));
  await page.screenshot({ path: path.join(outDir, 'ui-maintenance-prob-recipe.png') });

  log('步骤 6：复测最易漏掉的条件——全锁定仍请求重掷，未动骰子点数稳定');
  await page.evaluate(() => window.Desktop.openApp('cup'));
  await page.waitForTimeout(100);
  await page.click('[data-action="new-round"]');
  await page.fill('#cup-seed', '42');
  await page.click('[data-action="new-round"]');
  await page.click('#btn-roll');
  await page.waitForFunction(() => window.Desktop.cupController.getCup().events.some((e) => e.type === 'OPEN_ROLL'));
  const allFacesBefore = await page.evaluate(() => window.Desktop.cupController.getCup().dice.map((d) => d.face));
  for (let i = 0; i < 5; i += 1) {
    await page.click(`#die-cell-${i}`);
    await page.waitForTimeout(40);
  }
  await page.waitForFunction(() => window.Desktop.cupController.getCup().locks.every(Boolean));
  const drawsBefore = await page.evaluate(() => window.Desktop.cupController.getCup().rng.draws);
  await page.click('#btn-roll'); // 全锁定空操作
  await page.waitForFunction(() => window.Desktop.cupController.getCup().ledger.allLockedNoops === 1);
  const allLockResult = await page.evaluate(() => {
    const cup = window.Desktop.cupController.getCup();
    const ev = cup.events.find((e) => e.type === 'REROLL_ALL_LOCKED_NOOP');
    return { faces: cup.dice.map((d) => d.face), draws: cup.rng.draws, left: cup.config.maxRerolls - cup.ledger.effectiveRerolls, msg: ev?.message ?? '' };
  });
  expect(JSON.stringify(allLockResult.faces) === JSON.stringify(allFacesBefore), '全锁定空操作后未动骰子点数稳定', JSON.stringify(allLockResult.faces));
  expect(allLockResult.draws === drawsBefore, '空操作不推进种子流');
  expect(allLockResult.left === 2, '空操作不消耗重掷次数（仍剩 2）');
  expect(allLockResult.msg.includes('未动骰子的点数稳定'), '约束“未动骰子的点数稳定”写入日志', allLockResult.msg.slice(0, 80));
  await page.screenshot({ path: path.join(outDir, 'ui-maintenance-alllocked.png') });

  expect(consoleErrors.length === 0, '浏览器控制台无未捕获错误', consoleErrors.slice(0, 3).join(' | '));
} catch (err) {
  failures.push(`异常: ${err.stack || err.message}`);
  log(`FATAL ${err.stack || err.message}`);
  try { await page?.screenshot({ path: path.join(outDir, 'ui-maintenance-failure.png'), fullPage: true }); } catch { /* ignore */ }
} finally {
  writeFileSync(path.join(outDir, 'ui-smoke-maintenance.txt'),
    `${logLines.join('\n')}\n\n${failures.length ? `UI_MAINTENANCE_FAILED (${failures.length})\n${failures.map((f) => `- ${f}`).join('\n')}` : 'UI_MAINTENANCE_OK'}\n`, 'utf8');
  console.log(`\n${failures.length ? `UI_MAINTENANCE_FAILED: ${failures.length}` : 'UI_MAINTENANCE_OK'}`);
  await browser?.close().catch(() => {});
  server.kill();
  setTimeout(() => process.exit(failures.length ? 1 : 0), 300);
}
