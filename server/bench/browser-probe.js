/* global window, document, requestAnimationFrame -- page.evaluate や addInitScript の中身はブラウザで動く */
/**
 * ブラウザで入室し、入力のもたつきを測る（run.js から使う）。
 *
 * - 文字を入れてから、次の画面の描画が終わるまでの時間（1文字ごと）
 * - 長い処理（50ms 以上、画面が固まる処理）の回数と合計
 * - 1秒あたりの描画回数と、100ms 以上描画が止まった回数
 */
const { chromium } = require('playwright');
const { summarize } = require('./lib/stats');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function openBrowser({ url, docId }) {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript(() => {
    try {
      localStorage.setItem('chatment-guide-seen', 'true');
      // 慎重モードを切る（ほかの人が書いた行を編集するたびに確認の画面が出て、入力が止まるため）
      localStorage.setItem('chatment-cautious-mode', 'false');
    } catch {}
    const perf = { keyLatency: [], longTasks: [], frames: 0, stalls: 0 };
    window.__perf = perf;
    // 文字を入れるたびに（日本語は keydown が来ないことがあるので beforeinput で見る）
    document.addEventListener('beforeinput', () => {
      const t = performance.now();
      requestAnimationFrame(() => setTimeout(() => perf.keyLatency.push(performance.now() - t), 0));
    }, true);
    try {
      new PerformanceObserver((list) => { for (const e of list.getEntries()) perf.longTasks.push(e.duration); })
        .observe({ type: 'longtask', buffered: true });
    } catch {}
    let last = performance.now();
    const frame = (now) => {
      perf.frames++;
      if (now - last > 100) perf.stalls++;
      last = now;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${url}/#${docId}`);
  await page.waitForSelector('#user-setup', { timeout: 30000 });
  await page.fill('input[placeholder="ニックネームを入力..."]', '測定する人');
  const selects = page.locator('.user-setup-form select');
  await selects.nth(0).selectOption({ index: 1 });
  await selects.nth(1).selectOption({ index: 1 });
  await page.locator('.user-setup-form button[type=submit]').click();
  await page.waitForSelector('#app', { timeout: 30000 });
  await wait(1500);
  return { browser, page, errors };
}

/**
 * durationMs のあいだ、チャットと文書に交互に入力し続ける（1秒に約4文字）。
 * cpuProfilePath を渡すと、そのあいだのブラウザの CPU プロファイルを保存する
 * （Chrome の DevTools の Performance タブなどで開ける。どの関数が重いかを調べるとき）。
 */
async function typeFor(page, durationMs, { cpuProfilePath = null } = {}) {
  let cdp = null;
  if (cpuProfilePath) {
    cdp = await page.context().newCDPSession(page);
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
    await cdp.send('Profiler.start');
  }
  await page.evaluate(() => {
    const perf = window.__perf;
    perf.keyLatency = []; perf.longTasks = []; perf.frames = 0; perf.stalls = 0;
    perf.startedAt = performance.now();
  });
  const end = Date.now() + durationMs;
  let round = 0;
  let failedRounds = 0;
  while (Date.now() < end) {
    // 画面がとても重いときなどに操作が失敗しても、測定は続ける（失敗した回数は結果に出す）
    try {
      if (round % 2 === 0) {
        await page.locator('#chat-input-textarea').click({ timeout: 10000 });
        await page.keyboard.type('ブラウザからの測定用の投稿です', { delay: 250 });
        await page.keyboard.press('Enter');
      } else {
        const blocks = page.locator('.doc-block__content');
        const count = await blocks.count();
        await blocks.nth(Math.max(0, count - 2)).click({ timeout: 10000 });
        await page.keyboard.type('文書への入力の測定', { delay: 250 });
        await page.locator('#chat-input-textarea').click({ timeout: 10000 }); // 入力欄を離れると保存される
      }
    } catch {
      failedRounds++;
      await page.keyboard.press('Escape').catch(() => {});
    }
    round++;
    await wait(500);
  }
  if (cdp) {
    const { profile } = await cdp.send('Profiler.stop');
    require('fs').writeFileSync(cpuProfilePath, JSON.stringify(profile));
    await cdp.detach();
  }
  const raw = await page.evaluate(() => {
    const perf = window.__perf;
    return {
      seconds: (performance.now() - perf.startedAt) / 1000,
      keyLatency: perf.keyLatency,
      longTasks: perf.longTasks,
      frames: perf.frames,
      stalls: perf.stalls,
    };
  });
  return { ...raw, failedRounds };
}

function summarizeBrowser(raw, errors) {
  return {
    keyToFrameMs: summarize(raw.keyLatency),
    longTasks: { count: raw.longTasks.length, totalMs: Math.round(raw.longTasks.reduce((a, b) => a + b, 0)), ...summarize(raw.longTasks) },
    fps: Math.round((raw.frames / raw.seconds) * 10) / 10,
    stallsOver100ms: raw.stalls,
    failedRounds: raw.failedRounds,
    pageErrors: errors,
  };
}

module.exports = { openBrowser, typeFor, summarizeBrowser };
