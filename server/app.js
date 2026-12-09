const path = require('path');
const express = require('express');
const cors = require('cors');
const { createRoomsRouter } = require('./routes/rooms');
const { createSummaryRouter } = require('./routes/summary');
const { registerIntegrationRoutes } = require('./integration');

const DEFAULT_CLIENT_DIST = path.join(__dirname, '../client/dist');

/**
 * Express アプリを組み立てる。データベースや Socket.IO は引数で受け取るので、
 * テストでは偽物を渡して動かせる。
 *
 * deps:
 *   models: { Room, UserActionLog, SystemLog, SummarySnapshot }
 *   docs: { getSnapshot, getOrCreateDoc } — 文書の読み込み（snapshot-manager）
 *   loggers: { saveSystemLog, saveUserActionLog }
 *   realtime: { setRoomStatus, getLiveDistribution } — Socket.IO 側の操作
 *   onManualSnapshot(docId, live) — サマリーの手動保存のあと
 *   intervalSnapshotMs — 一定間隔のスナップショットの間隔（サマリー画面に伝えるだけ）
 *   clientDistPath — ビルド済みの画面のフォルダ（null なら配信しない）
 */
function createApp({ models, docs, loggers, realtime, onManualSnapshot, intervalSnapshotMs, clientDistPath = DEFAULT_CLIENT_DIST }) {
  const app = express();
  app.use(cors());
  app.use(express.json());

  app.use('/api', createRoomsRouter({
    models,
    getSnapshot: docs.getSnapshot,
    saveSystemLog: loggers.saveSystemLog,
    saveUserActionLog: loggers.saveUserActionLog,
    onRoomStatusChange: (docId, status) => realtime.setRoomStatus(docId, status),
  }));

  app.use('/api', createSummaryRouter({
    models,
    getLiveDistribution: (docId) => realtime.getLiveDistribution(docId),
    onManualSnapshot,
    intervalSnapshotMs,
  }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: Date.now() });
  });

  registerIntegrationRoutes(app, {
    Room: models.Room,
    UserActionLog: models.UserActionLog,
    getOrCreateDoc: docs.getOrCreateDoc,
  });

  // 静的ファイルの配信はAPIルートより後に置く
  if (clientDistPath) {
    app.use(express.static(clientDistPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(clientDistPath, 'index.html'));
    });
  }

  return app;
}

module.exports = { createApp };
