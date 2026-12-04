/**
 * 負荷測定用のサーバー。本物のサーバーの処理（app・Socket.IO・snapshot-manager）を、
 * 偽のデータベース（メモリ）で動かし、測定用の数値を /__bench/stats で返す。
 *
 * データベースへの書き込みにかかる時間は含まれない（本番の MongoDB より速く見える）点に注意。
 *
 * 環境変数: PORT（既定 3200）、CLIENT_DIST（画面のビルド。ブラウザで測るとき）
 */
const path = require('path');
const http = require('http');
const { monitorEventLoopDelay, performance } = require('perf_hooks');
const express = require('express');
const { Server } = require('socket.io');
const { LoroDoc } = require('loro-crdt');
const { createFakeModels } = require('../tests/helpers/fake-models');
const { summarize } = require('./lib/stats');

const models = createFakeModels();
const dbPath = path.join(__dirname, '..', 'db.js');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: models };

const docs = require('../snapshot-manager');
const { createApp } = require('../app');
const { createLoggers } = require('../lib/logs');
const { registerSocketHandlers } = require('../socket-handlers');

// ─── 測る値 ───
// 10ms ごとに見張るので、何もしていなくても約10ms と出る。その分を引いて、実際の遅れだけを返す
const LOOP_RESOLUTION_MS = 10;
let loopDelay = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
loopDelay.enable();
let exportTimes = []; // 文書全体の書き出し（スナップショット）1回の時間
let exportSizes = [];
let saveCount = 0;
let outBytes = new Map(); // イベント名 -> 送った合計バイト（全員分）
let inBytes = new Map(); // イベント名 -> 受け取った合計バイト
let cpuStart = process.cpuUsage();
let wallStart = performance.now();

function reset() {
  loopDelay.disable();
  loopDelay = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
  loopDelay.enable();
  exportTimes = [];
  exportSizes = [];
  saveCount = 0;
  outBytes = new Map();
  inBytes = new Map();
  cpuStart = process.cpuUsage();
  wallStart = performance.now();
}

// 文書全体の書き出しの時間を測る（保存・入室時の送信の両方で使われる）
const originalExport = LoroDoc.prototype.export;
LoroDoc.prototype.export = function patchedExport(options) {
  if (options && options.mode === 'snapshot') {
    const started = performance.now();
    const result = originalExport.call(this, options);
    exportTimes.push(performance.now() - started);
    exportSizes.push(result.byteLength);
    return result;
  }
  return originalExport.call(this, options);
};
const originalSave = models.DocumentSnapshot.findOneAndUpdate;
models.DocumentSnapshot.findOneAndUpdate = function countedSave(...args) {
  saveCount++;
  return originalSave.apply(this, args);
};

// 通信量：Socket.IO の1つのパケットを、イベント名ごとに数える
const add = (map, key, n) => map.set(key, (map.get(key) || 0) + n);
const EVENT_NAME = /^\d+-?(?:\/[^,]*,)?\d*\[\s*"([^"]+)"/;
function track(map, engineSocket, packet) {
  if (packet.type !== 'message') return;
  const data = packet.data;
  if (typeof data === 'string') {
    const name = (data.match(EVENT_NAME) || [])[1] || '(other)';
    if (data[0] === '5' || data[0] === '6') engineSocket.__lastBinaryEvent = name; // バイナリ付きのイベント
    add(map, name, Buffer.byteLength(data));
  } else {
    add(map, engineSocket.__lastBinaryEvent || '(binary)', data.byteLength ?? data.length ?? 0);
  }
}

const loggers = createLoggers(models);
const realtime = {};
const app = createApp({ models, docs, loggers, realtime, clientDistPath: process.env.CLIENT_DIST || null });

const outer = express();
outer.post('/__bench/reset', (_req, res) => { reset(); res.json({ ok: true }); });
outer.get('/__bench/stats', (_req, res) => {
  const wallMs = performance.now() - wallStart;
  const cpu = process.cpuUsage(cpuStart);
  const delay = (v) => Math.max(0, Math.round((v / 1e6 - LOOP_RESOLUTION_MS) * 100) / 100); // ナノ秒 → ミリ秒
  const bytesObj = (map) => Object.fromEntries([...map.entries()].sort((a, b) => b[1] - a[1]));
  res.json({
    seconds: Math.round(wallMs / 100) / 10,
    cpuPercent: Math.round(((cpu.user + cpu.system) / 1000 / wallMs) * 1000) / 10,
    rssMB: Math.round(process.memoryUsage().rss / 1e6),
    eventLoopDelayMs: {
      p50: delay(loopDelay.percentile(50)),
      p99: delay(loopDelay.percentile(99)),
      max: delay(loopDelay.max),
    },
    snapshotExportMs: summarize(exportTimes),
    snapshotBytes: summarize(exportSizes),
    saves: saveCount,
    outBytes: bytesObj(outBytes),
    inBytes: bytesObj(inBytes),
    sockets: io.engine.clientsCount,
  });
});
outer.use(app);

const server = http.createServer(outer);
const io = new Server(server, { maxHttpBufferSize: 10 * 1024 * 1024 });
io.engine.on('connection', (engineSocket) => {
  engineSocket.on('packetCreate', (packet) => track(outBytes, engineSocket, packet));
  engineSocket.on('packet', (packet) => track(inBytes, engineSocket, packet));
});
Object.assign(realtime, registerSocketHandlers(io, { models, docs, ...loggers }));

const PORT = Number(process.env.PORT || 3200);
server.listen(PORT, '127.0.0.1', () => {
  console.log(`[bench-server] listening on ${PORT}`);
  if (process.send) process.send({ type: 'ready', port: PORT });
});
