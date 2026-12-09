require('dotenv').config();

const http = require('http');
const { Server } = require('socket.io');
const models = require('./db');
const docs = require('./snapshot-manager');
const { createApp } = require('./app');
const { createLoggers } = require('./lib/logs');
const { registerSocketHandlers } = require('./socket-handlers');
const { startAutoSnapshot, startIntervalSnapshot, INTERVAL_SNAPSHOT_MS } = require('./summary-snapshots');
const { describeIntegrationConfig } = require('./integration');
const { createActivityDetector } = require('./lib/activity');

const PORT = process.env.PORT || 3005;

const loggers = createLoggers(models);

// Socket.IO の処理は HTTP サーバーを作ってから登録するので、
// API からは realtime を通して後から参照する
const realtime = {};
// スナップショットの自動検知（サーバー起動時に始める）
let autoSnapshot = null;
// 投稿・入室が多いときの検知（自動保存の理由の1つ）
const activity = createActivityDetector();

const app = createApp({
  models,
  docs,
  loggers,
  realtime,
  onManualSnapshot: (docId, live) => autoSnapshot?.resetBaseline(docId, live),
  intervalSnapshotMs: INTERVAL_SNAPSHOT_MS,
});
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  maxHttpBufferSize: 10 * 1024 * 1024,
});
Object.assign(realtime, registerSocketHandlers(io, {
  models,
  docs,
  ...loggers,
  onActivity: (docId, kind, key) => activity.record(docId, kind, Date.now(), key),
}));

// ─── Start ──────────────────────────────────────────────

/** 古い形式（ルームの登録がない文書）のために、ルームを作る */
async function migrateLegacyRooms() {
  const { DocumentSnapshot, Room } = models;
  try {
    const [snapshotDocIds, roomDocIds] = await Promise.all([
      DocumentSnapshot.distinct('docId'),
      Room.distinct('docId'),
    ]);
    const existing = new Set(roomDocIds);
    const missing = snapshotDocIds.filter((docId) => !existing.has(docId));
    for (const docId of missing) {
      await new Room({ docId, status: 'open', userIds: [] }).save();
      console.log(`[Migration] Created room for legacy docId: ${docId}`);
    }
    console.log(missing.length > 0
      ? `[Migration] Done: ${missing.length} rooms created from legacy DocumentSnapshots.`
      : '[Migration] No migration needed.');
  } catch (err) {
    console.error('[Migration] Failed:', err.message);
  }
}

async function start() {
  await models.connectDB();
  await migrateLegacyRooms();
  await loggers.saveSystemLog('info', 'server-start');
  autoSnapshot = startAutoSnapshot({
    SummarySnapshot: models.SummarySnapshot,
    Room: models.Room,
    getLive: realtime.getLiveDistribution,
    listDocs: realtime.listRatioDocIds,
    activity,
  });
  // 一定間隔（既定は1分ごと）の分布の保存
  startIntervalSnapshot({
    SummarySnapshot: models.SummarySnapshot,
    Room: models.Room,
    getLive: realtime.getLiveDistribution,
    getPresence: realtime.getPresence,
    listDocs: realtime.listActiveDocIds,
    intervalMs: INTERVAL_SNAPSHOT_MS,
  });
  // 接続中の人がいない文書は、しばらく使われなければメモリから外す
  docs.startIdleUnload(realtime.isDocInUse);
  server.listen(PORT, () => {
    console.log(`[Server] Chatment server running on port ${PORT}`);
    console.log(describeIntegrationConfig());
  });
}

// 保存は1秒ごとにまとめて行うため、終了の合図を受けたら残りを保存してから終わる
let isShuttingDown = false;
async function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`[Server] ${signal} received. Saving pending snapshots...`);
  try {
    const unsaved = await docs.flushAllSaves();
    if (unsaved.length > 0) {
      console.error(`[Server] Could not save snapshots for: ${unsaved.join(', ')}`);
    } else {
      console.log('[Server] All snapshots saved.');
    }
  } catch (err) {
    console.error('[Server] Failed to save snapshots on shutdown:', err.message);
  }
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// ─── 思わぬエラーへの備え ───────────────────────────────

// 処理されなかった Promise のエラー。Node 22 は既定でこれだけでサーバーを落とすため、
// ここで受け止めて記録し、動き続ける（1つの処理の失敗で全員の接続が切れないように）。
process.on('unhandledRejection', (reason) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  console.error('[Server] Unhandled promise rejection:', reason);
  loggers.saveSystemLog('error', 'unhandled-rejection', { message });
});

// 処理されなかった同期のエラー。この後のサーバーの状態は信用できないので、
// 未保存の文書をできるだけ保存してから終了する（再起動は実行環境に任せる）。
const CRASH_SAVE_TIMEOUT_MS = 5000;
process.on('uncaughtException', async (err) => {
  console.error('[Server] Uncaught exception:', err);
  if (isShuttingDown) return;
  isShuttingDown = true;
  const timeout = new Promise((resolve) => setTimeout(() => resolve('timeout'), CRASH_SAVE_TIMEOUT_MS));
  try {
    await Promise.race([
      loggers.saveSystemLog('error', 'uncaught-exception', { message: err?.message || String(err) }),
      timeout,
    ]);
    const result = await Promise.race([docs.flushAllSaves(), timeout]);
    if (result === 'timeout') console.error('[Server] Timed out while saving snapshots before exit.');
    else if (result.length > 0) console.error(`[Server] Could not save snapshots for: ${result.join(', ')}`);
  } catch (saveErr) {
    console.error('[Server] Failed to save snapshots before exit:', saveErr);
  }
  process.exit(1);
});

// 起動に失敗したとき（データベースにつながらない等）は、待ち受けずに終了する。
// （上の unhandledRejection で受け止めると、何も待ち受けないまま動き続けてしまうため）
start().catch((err) => {
  console.error('[Server] Failed to start:', err);
  process.exit(1);
});
