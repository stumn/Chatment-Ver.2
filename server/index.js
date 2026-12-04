require('dotenv').config();

const http = require('http');
const { Server } = require('socket.io');
const models = require('./db');
const docs = require('./snapshot-manager');
const { createApp } = require('./app');
const { createLoggers } = require('./lib/logs');
const { registerSocketHandlers } = require('./socket-handlers');
const { startAutoSnapshot } = require('./summary-snapshots');

const PORT = process.env.PORT || 3005;

const loggers = createLoggers(models);

// Socket.IO の処理は HTTP サーバーを作ってから登録するので、
// API からは realtime を通して後から参照する
const realtime = {};
// スナップショットの自動検知（サーバー起動時に始める）
let autoSnapshot = null;

const app = createApp({
  models,
  docs,
  loggers,
  realtime,
  onManualSnapshot: (docId, live) => autoSnapshot?.resetBaseline(docId, live),
});
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  maxHttpBufferSize: 10 * 1024 * 1024,
});
Object.assign(realtime, registerSocketHandlers(io, { models, docs, ...loggers }));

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
  });
  // 接続中の人がいない文書は、しばらく使われなければメモリから外す
  docs.startIdleUnload(realtime.isDocInUse);
  server.listen(PORT, () => {
    console.log(`[Server] Chatment server running on port ${PORT}`);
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

start();
