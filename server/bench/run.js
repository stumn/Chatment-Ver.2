#!/usr/bin/env node
/**
 * 負荷測定：偽の参加者をつないで操作を流し、サーバー・通信・ブラウザの数値を測る。
 *
 *   node bench/run.js                       # 200人・60秒・normal・既存の投稿300件
 *   node bench/run.js --users 200 --duration 60 --profile heavy --seed 1500 --browser
 *
 * 使い方と、数値の見方は bench/README.md を参照。
 */
const path = require('path');
const fs = require('fs');
const { fork } = require('child_process');
const { io } = require('socket.io-client');
const { LoroDoc } = require('loro-crdt');

// ─── 引数 ───
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i !== -1 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const config = {
  users: Number(arg('users', 200)),
  duration: Number(arg('duration', 60)),
  profile: arg('profile', 'normal'),
  seed: Number(arg('seed', 300)),
  ramp: Number(arg('ramp', 20)),
  warmup: Number(arg('warmup', 10)),
  port: Number(arg('port', 3200)),
  browser: args.includes('--browser'),
  // 偽の参加者を動かすプロセスの数（1つに詰め込むと、偽の参加者の側が詰まって測定が乱れる）
  botProcs: Number(arg('bot-procs', 2)),
  // 止める操作（drag,chat,reaction,edit をカンマ区切りで）。どの操作が重いかを切り分けるときに使う
  disable: (arg('disable', '') || '').split(',').filter(Boolean),
  out: arg('out', null),
  // ブラウザの CPU プロファイルの保存先（--browser のときだけ）。どの処理が重いかを調べるとき
  cpuProfile: arg('cpu-profile', null),
};
const BASE = `http://127.0.0.1:${config.port}`;
// 画面のビルド。関数名を読める形で調べたいときは、別に作ったビルドを BENCH_CLIENT_DIST で指定する
const CLIENT_DIST = process.env.BENCH_CLIENT_DIST || path.join(__dirname, '..', '..', 'client', 'dist');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...m) => console.log(`[bench ${new Date().toISOString().slice(11, 19)}]`, ...m);

/**
 * 子プロセスに送って、決まった返事を待つ。
 * 子プロセスが途中で終わったときや、返事が来ないときは、止まったままにせず理由を出して失敗する。
 */
function request(child, msg, replyType, timeoutMs = 120000) {
  const name = path.basename(child.spawnfile === process.execPath ? child.spawnargs[1] || 'child' : child.spawnfile);
  return new Promise((resolve, reject) => {
    const done = () => {
      child.off('message', onMessage);
      child.off('exit', onExit);
      clearTimeout(timer);
    };
    const onMessage = (reply) => {
      if (reply.type === replyType) { done(); resolve(reply); }
    };
    const onExit = (code, signal) => {
      done();
      reject(new Error(`${name} が途中で終わりました（終了コード ${code}${signal ? `、${signal}` : ''}）。「${msg.type}」の返事を待っていました。`));
    };
    const timer = setTimeout(() => {
      done();
      reject(new Error(`${name} から「${msg.type}」の返事が ${timeoutMs / 1000}秒 来ませんでした（処理が詰まっている可能性があります。--bot-procs を増やすか、人数を減らしてください）。`));
    }, timeoutMs);
    child.on('message', onMessage);
    child.once('exit', onExit);
    child.send(msg);
  });
}

/**
 * 実験の途中を想定して、既存の投稿・リアクション・文書の行を入れておく。
 * 行の項目は画面の schema.ts（チャットの投稿・文書の行）と同じにしている。
 * schema.ts の関数を使わないのは、行が1000を超えると1件ごとに時間がかかり、準備が終わらないため
 * （この遅さ自体も測定の結果として報告している）。
 */
async function seedRoom(docId, count) {
  if (count <= 0) return;
  const { LoroMap, LoroText } = require('loro-crdt');
  const socket = io(BASE, { transports: ['websocket'], forceNew: true });
  await new Promise((r) => socket.once('connect', r));
  socket.emit('client-device', 'mobile'); // 仕切りの集計に入れない
  socket.emit('login', { userName: '準備' });
  const snap = new Promise((r) => socket.once('sync-snapshot', r));
  socket.emit('join-doc', { docId });
  const doc = new LoroDoc();
  doc.import(new Uint8Array(await snap));
  const from = doc.oplogVersion();
  const stream = doc.getMovableList('stream');
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    const n = i % 150;
    const isDoc = i % 5 === 4;
    const map = stream.insertContainer(stream.length, new LoroMap());
    map.set('blockId', `${isDoc ? 'blk' : 'chat'}-seed-${i}`);
    map.set('type', isDoc ? 'doc' : 'chat');
    map.set('indent', 0);
    map.set('emphasis', 0);
    map.set('subAuthors', JSON.stringify([]));
    map.setContainer('content', new LoroText()).insert(0, isDoc ? `文書の行 ${i}：講義のまとめと補足` : `これまでの投稿 ${i}：講義についての感想や質問`);
    map.set('author', `過去の参加者${n}`);
    map.set('authorRealName', `past${n}`);
    map.set('authorUserId', `past-${n}`);
    map.set('timestamp', now - (count - i) * 1000);
    map.setContainer('reactions', new LoroMap());
    const emoji = map.setContainer('emojiReactions', new LoroMap());
    for (let r = 0; r < i % 4; r++) emoji.set(`past-${r}|👍`, true);
  }
  doc.commit({ message: 'bench:seed' });

  // 1つの更新にまとめて送り、サーバーの文書に入ったことを確かめる
  const expected = doc.getMovableList('stream').length;
  socket.emit('send-update', { docId, update: doc.export({ mode: 'update', from }) });
  for (let tries = 0; ; tries++) {
    await wait(300);
    const check = new LoroDoc();
    check.import(new Uint8Array(await (await fetch(`${BASE}/api/snapshot/${docId}`)).arrayBuffer()));
    const length = check.getMovableList('stream').length;
    if (length >= expected) {
      log(`seeded ${count} posts（行の数 ${length}、文書 ${Math.round(check.export({ mode: 'snapshot' }).byteLength / 1024)}KB）`);
      break;
    }
    if (tries > 50) throw new Error(`準備の投稿がサーバーに入りませんでした（${length}/${expected}）`);
  }
  socket.disconnect();
}

/** 偽の参加者のプロセスごとの結果を1つにまとめる（回数・量は合計、CPU は最大、詰まりは最大） */
function mergeBotReports(reports) {
  const sumMaps = (key) => reports.reduce((acc, r) => {
    for (const [k, v] of Object.entries(r[key])) acc[k] = (acc[k] || 0) + v;
    return acc;
  }, {});
  return {
    processes: reports.length,
    connected: reports.reduce((sum, r) => sum + r.connected, 0),
    cpuPercent: Math.max(...reports.map((r) => r.cpuPercent)),
    sent: sumMaps('sent'),
    receivedCount: sumMaps('receivedCount'),
    receivedBytes: sumMaps('receivedBytes'),
    errors: sumMaps('errors'),
    loopDelayMs: {
      p50: Math.max(...reports.map((r) => r.loopDelayMs.p50)),
      p99: Math.max(...reports.map((r) => r.loopDelayMs.p99)),
      max: Math.max(...reports.map((r) => r.loopDelayMs.max)),
    },
  };
}

function printSummary(result) {
  const s = result.server;
  const p = result.probe;
  const b = result.bots;
  const kb = (v) => `${Math.round(v / 1024)}KB`;
  const perSec = (bytes) => `${kb(bytes / s.seconds)}/秒`;
  console.log('\n══════════ 結果 ══════════');
  console.log(`条件: ${config.users}人 / ${config.duration}秒 / ${config.profile} / 既存の投稿 ${config.seed}件${config.disable.length ? ` / 止めた操作: ${config.disable.join(',')}` : ''}`);
  console.log(`つながった偽の参加者: ${b.connected}人   エラー: ${JSON.stringify(b.errors)}`);
  console.log('\n■ サーバー');
  console.log(`  CPU ${s.cpuPercent}%   メモリ ${s.rssMB}MB`);
  console.log(`  処理の詰まり（イベントループの遅れ）: 中央 ${s.eventLoopDelayMs.p50}ms / 99% ${s.eventLoopDelayMs.p99}ms / 最大 ${s.eventLoopDelayMs.max}ms`);
  console.log(`  返事の速さ（edit-begin の往復）: 中央 ${p.ackMs.p50}ms / 95% ${p.ackMs.p95}ms / 最大 ${p.ackMs.max}ms`);
  console.log(`  中継の速さ（変更が他の人に届くまで）: 中央 ${p.relayMs.p50}ms / 95% ${p.relayMs.p95}ms / 最大 ${p.relayMs.max}ms（届かず ${p.relayLost}件）`);
  console.log(`  文書全体の書き出し: ${s.snapshotExportMs.count}回 / 1回 中央 ${s.snapshotExportMs.p50}ms・最大 ${s.snapshotExportMs.max}ms / 大きさ ${kb(s.snapshotBytes.max || 0)}（保存 ${s.saves}回）`);
  console.log('\n■ 通信量（サーバーが送った量、全員分）');
  const outTotal = Object.values(s.outBytes).reduce((a, c) => a + c, 0);
  console.log(`  合計 ${perSec(outTotal)}`);
  for (const [event, bytes] of Object.entries(s.outBytes).slice(0, 6)) console.log(`    ${event.padEnd(16)} ${perSec(bytes)}`);
  const inTotal = Object.values(s.inBytes).reduce((a, c) => a + c, 0);
  console.log(`  サーバーが受け取った量 合計 ${perSec(inTotal)}`);
  console.log('  1人が受け取る量（測定用の参加者B）:');
  for (const [event, v] of Object.entries(p.receivedPerClient)) console.log(`    ${event.padEnd(16)} ${v.perSec}回/秒  ${kb(v.bytesPerSec)}/秒`);
  if (result.browser) {
    const w = result.browser;
    console.log('\n■ ブラウザ（入室して入力し続けた1人）');
    if (w.keyToFrameMs.count > 0) {
      console.log(`  文字を入れてから描画まで: 中央 ${w.keyToFrameMs.p50}ms / 95% ${w.keyToFrameMs.p95}ms / 最大 ${w.keyToFrameMs.max}ms（${w.keyToFrameMs.count}回）`);
    } else {
      console.log('  文字を入れてから描画まで: 測れず（画面が重く、入力欄のクリックが時間内に通らなかった）');
    }
    console.log(`  長い処理（50ms以上）: ${w.longTasks.count}回・合計 ${w.longTasks.totalMs}ms・最大 ${w.longTasks.max ?? 0}ms`);
    console.log(`  描画: ${w.fps}回/秒、100ms以上止まった回数 ${w.stallsOver100ms}${w.failedRounds ? `（操作に失敗 ${w.failedRounds}回）` : ''}`);
    if (w.pageErrors.length) console.log(`  ページのエラー: ${w.pageErrors.join(' / ')}`);
  }
  console.log(`\n偽の参加者側（${b.processes}プロセス、いちばん忙しいもの）: CPU ${b.cpuPercent}%、詰まり 99% ${Math.round(b.loopDelayMs.p99)}ms（大きいと、測った遅れに偽の参加者側の遅れが混ざっている）`);
}

async function main() {
  if (config.browser && !fs.existsSync(path.join(CLIENT_DIST, 'index.html'))) {
    throw new Error('client/dist がありません。先に `cd client && npm run build` を実行してください。');
  }
  log('starting server', config);
  const server = fork(path.join(__dirname, 'bench-server.js'), [], {
    env: { ...process.env, PORT: String(config.port), CLIENT_DIST: config.browser ? CLIENT_DIST : '' },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const children = [server];
  const cleanup = () => children.forEach((c) => { try { c.kill(); } catch {} });
  process.on('exit', cleanup);
  process.on('SIGINT', () => { cleanup(); process.exit(1); });
  await new Promise((resolve, reject) => {
    server.once('message', (m) => m.type === 'ready' && resolve());
    // 前の測定のサーバーがまだ終わっておらず、ポートが使えないときなど
    server.once('exit', (code) => reject(new Error(`測定用サーバーが起動できませんでした（終了コード ${code}）。少し待つか、--port で別の番号を指定してください。`)));
  });

  const room = await (await fetch(`${BASE}/api/rooms`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '負荷測定', expectedParticipants: config.users }),
  })).json();
  await seedRoom(room.docId, config.seed);

  const botProcs = Array.from({ length: Math.max(1, config.botProcs) }, () => fork(path.join(__dirname, 'bots.js'), [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] }));
  const probe = fork(path.join(__dirname, 'probe.js'), [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  children.push(...botProcs, probe);
  log(`connecting ${config.users} bots over ${config.ramp}s (${botProcs.length} processes)`);
  const perProc = Math.ceil(config.users / botProcs.length);
  const started = await Promise.all(botProcs.map((child, k) => {
    const users = Math.max(0, Math.min(perProc, config.users - k * perProc));
    return request(child, { type: 'start', config: { url: BASE, docId: room.docId, users, offset: k * perProc, profile: config.profile, rampMs: config.ramp * 1000, disable: config.disable } }, 'started', (config.ramp + 120) * 1000);
  }));
  log(`bots connected: ${started.reduce((sum, s) => sum + s.connected, 0)}`);
  await request(probe, { type: 'start', config: { url: BASE, docId: room.docId } }, 'started');

  let browser = null;
  if (config.browser) {
    const { openBrowser } = require('./browser-probe');
    browser = await openBrowser({ url: BASE, docId: room.docId });
    log('browser joined');
  }

  log(`warming up ${config.warmup}s`);
  await wait(config.warmup * 1000);
  await fetch(`${BASE}/__bench/reset`, { method: 'POST' });
  await Promise.all([...botProcs.map((c) => request(c, { type: 'reset' }, 'reset-done')), request(probe, { type: 'reset' }, 'reset-done')]);
  log(`measuring ${config.duration}s`);

  let browserRaw = null;
  if (browser) {
    const { typeFor } = require('./browser-probe');
    browserRaw = await typeFor(browser.page, config.duration * 1000, { cpuProfilePath: config.cpuProfile });
  } else {
    await wait(config.duration * 1000);
  }

  const serverStats = await (await fetch(`${BASE}/__bench/stats`)).json();
  const botReport = mergeBotReports(await Promise.all(botProcs.map(async (c) => (await request(c, { type: 'report' }, 'report')).report)));
  const probeReport = (await request(probe, { type: 'report' }, 'report')).report;
  const result = { config, server: serverStats, bots: botReport, probe: probeReport };
  if (browser) {
    const { summarizeBrowser } = require('./browser-probe');
    result.browser = summarizeBrowser(browserRaw, browser.errors);
    await browser.browser.close();
  }

  await Promise.all([...botProcs.map((c) => request(c, { type: 'stop' }, 'stopped')), request(probe, { type: 'stop' }, 'stopped')]);
  printSummary(result);

  const outPath = config.out || path.join(__dirname, 'results', `${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(result, null, 2));
  console.log(`\n詳しい結果: ${outPath}`);
  cleanup();
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
