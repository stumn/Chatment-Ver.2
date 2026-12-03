require('dotenv').config();

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const { connectDB, User, Room, SystemLog, UserActionLog, DocumentSnapshot, SummarySnapshot } = require('./db');
const { getSnapshot, applyUpdate, getOrCreateDoc, flushAllSaves, startIdleUnload } = require('./snapshot-manager');
const { registerIntegrationRoutes } = require('./integration');
const { getRoomSummary, getRoomTimeline, jstDayRange } = require('./summary');
const { saveSnapshot, startAutoSnapshot } = require('./summary-snapshots');
const { getLiveDistribution, listRatioDocIds } = require('./socket-handlers');
const { clipString } = require('./lib/sanitize');
// スナップショットの自動検知（サーバー起動時に始める）
let autoSnapshot = null;

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  maxHttpBufferSize: 10 * 1024 * 1024,
});

app.use(cors());
app.use(express.json());

// ─── Helpers ────────────────────────────────────────────

// 500エラーのときにブラウザへ返す文言。内部のエラー内容はサーバーのログにだけ残す
const INTERNAL_ERROR_MESSAGE = 'サーバーでエラーが発生しました。';

async function saveSystemLog(level, event, details = {}, roomId = null, docId = null) {
  try {
    const log = new SystemLog({ level, event, details, roomId, docId });
    await log.save();
  } catch (err) {
    console.error('[DB] Failed to save system log:', err.message);
  }
}

async function saveUserActionLog({ docId, roomId, type, author, userAttribute = '', userAgeGroup = '', targetId, contentPreview, actionDetails, before = null, after = null, timestamp }) {
  try {
    const log = new UserActionLog({
      // timestamp を渡さなければ、これまでどおり保存した時刻になる
      ...(timestamp ? { timestamp } : {}),
      docId,
      roomId,
      type,
      author,
      userAttribute,
      userAgeGroup,
      targetId,
      contentPreview,
      actionDetails,
      before,
      after,
    });
    await log.save();
  } catch (err) {
    console.error('[DB] Failed to save user action log:', err.message);
  }
}

// ─── REST API ───────────────────────────────────────────

// ルーム新規作成
app.post('/api/rooms', async (req, res) => {
  try {
    const mongoose = require('mongoose');
    const docId = new mongoose.Types.ObjectId().toString();
    const title = req.body?.title || '';
    
    // 想定参加者数 (目安): 新規ルーム作成では必須入力。空欄は不可、範囲外(2〜1000)は丸める
    const rawParticipants = req.body?.expectedParticipants;
    if (rawParticipants === undefined || rawParticipants === null || String(rawParticipants).trim() === '') {
      return res.status(400).json({ error: '想定参加者数は必須入力です。' });
    }

    let parsed = parseInt(rawParticipants, 10);
    if (isNaN(parsed)) {
      return res.status(400).json({ error: '想定参加者数には有効な整数を入力してください。' });
    }

    const expectedParticipants = Math.max(2, Math.min(1000, Math.round(parsed)));

    const room = new Room({ docId, title, status: 'open', userIds: [], expectedParticipants });
    await room.save();
    await saveSystemLog('info', 'room-created', { docId, title, expectedParticipants }, room._id.toString(), docId);
    res.json(room);
  } catch (err) {
    console.error('[API] POST room error:', err.message);
    res.status(500).json({ error: INTERNAL_ERROR_MESSAGE });
  }
});

// ルーム一覧取得
app.get('/api/rooms', async (req, res) => {
  try {
    const rooms = await Room.find({}).sort({ updatedAt: -1 });
    const formatted = rooms.map(r => {
      const obj = r.toObject ? r.toObject() : r;
      if (!obj.expectedParticipants) obj.expectedParticipants = 50;
      return obj;
    });
    res.json(formatted);
  } catch (err) {
    console.error('[API] GET rooms error:', err.message);
    res.status(500).json({ error: INTERNAL_ERROR_MESSAGE });
  }
});

// ルーム検証
app.get('/api/rooms/:roomId', async (req, res) => {
  try {
    const room = await Room.findOne({ docId: req.params.roomId });
    if (!room) {
      return res.status(404).json({ error: 'Room not found' });
    }
    const roomObj = room.toObject ? room.toObject() : room;
    if (!roomObj.expectedParticipants) {
      roomObj.expectedParticipants = 50;
    }
    res.json(roomObj);
  } catch (err) {
    console.error('[API] GET room error:', err.message);
    res.status(500).json({ error: INTERNAL_ERROR_MESSAGE });
  }
});

// ルームステータス更新
app.post('/api/rooms/:roomId/status', async (req, res) => {
  try {
    const { status } = req.body;
    if (!['open', 'closed', 'hidden'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }
    const room = await Room.findOneAndUpdate(
      { docId: req.params.roomId },
      { status },
      { new: true }
    );
    if (!room) {
      return res.status(404).json({ error: 'Room not found' });
    }
    await saveSystemLog('info', 'room-status-changed', { status }, room._id.toString(), req.params.roomId);
    // 入室中の人の画面を、その場で「閲覧のみ」などに切り替える
    socketApi.setRoomStatus(req.params.roomId, status);
    res.json(room);
  } catch (err) {
    console.error('[API] POST room status error:', err.message);
    res.status(500).json({ error: INTERNAL_ERROR_MESSAGE });
  }
});

// 参加者にサマリーを見せるかの切り替え（管理画面から）
app.post('/api/rooms/:roomId/summary-visibility', async (req, res) => {
  try {
    const summaryPublic = req.body?.summaryPublic;
    if (typeof summaryPublic !== 'boolean') {
      return res.status(400).json({ error: 'summaryPublic must be boolean' });
    }
    const room = await Room.findOneAndUpdate(
      { docId: req.params.roomId },
      { summaryPublic },
      { new: true }
    );
    if (!room) return res.status(404).json({ error: 'Room not found' });
    await saveSystemLog('info', 'room-summary-visibility-changed', { summaryPublic }, room._id.toString(), req.params.roomId);
    res.json(room);
  } catch (err) {
    console.error('[API] POST summary visibility error:', err.message);
    res.status(500).json({ error: INTERNAL_ERROR_MESSAGE });
  }
});

// ルームのサマリー（集計した人数・件数だけを返す。名前は返さない）
// ?day=YYYY-MM-DD（日本時間の1日） または ?day=all（全期間）
// ?admin=true のときは公開設定やルームの状態にかかわらず見られる
app.get('/api/rooms/:roomId/summary', async (req, res) => {
  try {
    const room = await Room.findOne({ docId: req.params.roomId });
    if (!room) return res.status(404).json({ error: 'Room not found' });

    const isAdmin = req.query.admin === 'true';
    if (!isAdmin && (room.status !== 'open' || !room.summaryPublic)) {
      return res.status(403).json({ error: 'このルームのサマリーは公開されていません。' });
    }

    const day = typeof req.query.day === 'string' ? req.query.day : 'all';
    if (day !== 'all' && !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      return res.status(400).json({ error: 'day は all または YYYY-MM-DD で指定してください。' });
    }

    const summary = await getRoomSummary({ UserActionLog, SystemLog }, room.docId, day);
    res.json({ title: room.title || '', status: room.status, summaryPublic: !!room.summaryPublic, ...summary });
  } catch (err) {
    console.error('[API] GET summary error:', err.message);
    res.status(500).json({ error: INTERNAL_ERROR_MESSAGE });
  }
});

/** サマリーを見てよいか（見てよければ room、だめなら null を返し、応答も済ませる） */
async function findRoomForSummary(req, res) {
  const room = await Room.findOne({ docId: req.params.roomId });
  if (!room) {
    res.status(404).json({ error: 'Room not found' });
    return null;
  }
  if (req.query.admin !== 'true' && (room.status !== 'open' || !room.summaryPublic)) {
    res.status(403).json({ error: 'このルームのサマリーは公開されていません。' });
    return null;
  }
  return room;
}

// 1日の時間の流れ（ヒートマップ・割合の推移）。?day=YYYY-MM-DD が必要
// ?admin=true のときだけ、個人の推移（ログイン名つき）も返す
app.get('/api/rooms/:roomId/summary/timeline', async (req, res) => {
  try {
    const room = await findRoomForSummary(req, res);
    if (!room) return;
    const day = typeof req.query.day === 'string' ? req.query.day : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      return res.status(400).json({ error: '時間の流れは、日（YYYY-MM-DD）を指定したときだけ見られます。' });
    }
    const timeline = await getRoomTimeline({ UserActionLog, SystemLog }, room.docId, day, {
      includePeople: req.query.admin === 'true',
    });
    res.json(timeline);
  } catch (err) {
    console.error('[API] GET summary timeline error:', err.message);
    res.status(500).json({ error: INTERNAL_ERROR_MESSAGE });
  }
});

// スナップショットの一覧（人数だけ）。?day=YYYY-MM-DD でその日だけ、all か省略で全部
app.get('/api/rooms/:roomId/summary/snapshots', async (req, res) => {
  try {
    const room = await findRoomForSummary(req, res);
    if (!room) return;
    const day = typeof req.query.day === 'string' ? req.query.day : 'all';
    const filter = { docId: room.docId };
    if (day !== 'all') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return res.status(400).json({ error: 'day は all または YYYY-MM-DD で指定してください。' });
      const { from, to } = jstDayRange(day);
      filter.createdAt = { $gte: new Date(from), $lt: new Date(to) };
    }
    const snapshots = await SummarySnapshot.find(filter, { __v: 0, docId: 0, roomId: 0 }).sort({ createdAt: 1 }).lean();
    res.json({ snapshots });
  } catch (err) {
    console.error('[API] GET summary snapshots error:', err.message);
    res.status(500).json({ error: INTERNAL_ERROR_MESSAGE });
  }
});

// スナップショットを手動で保存する（管理者だけ）。body: { note }
app.post('/api/rooms/:roomId/summary/snapshots', async (req, res) => {
  try {
    if (req.query.admin !== 'true') return res.status(403).json({ error: '管理者だけが保存できます。' });
    const room = await Room.findOne({ docId: req.params.roomId });
    if (!room) return res.status(404).json({ error: 'Room not found' });
    const live = getLiveDistribution(room.docId);
    if (live.groups.reduce((a, b) => a + b, 0) === 0) {
      return res.status(409).json({ error: '今、仕切りを使っている参加者がいないため、保存できません。' });
    }
    const snapshot = await saveSnapshot({ SummarySnapshot, Room }, {
      docId: room.docId,
      source: 'manual',
      note: typeof req.body?.note === 'string' ? req.body.note : '',
      live,
    });
    autoSnapshot?.resetBaseline(room.docId, live);
    res.json(snapshot);
  } catch (err) {
    console.error('[API] POST summary snapshot error:', err.message);
    res.status(500).json({ error: INTERNAL_ERROR_MESSAGE });
  }
});

app.post('/api/rooms/:roomId/export-log', async (req, res) => {
  try {
    const room = await Room.findOne({ docId: req.params.roomId });
    if (!room) return res.status(404).json({ error: 'Room not found' });
    const rawDetails = req.body?.details;
    const details = rawDetails && typeof rawDetails === 'object' ? rawDetails : {};
    const type = clipString(details.type, 64);
    await saveUserActionLog({
      docId: room.docId,
      roomId: room._id.toString(),
      type: type && /^[A-Za-z0-9:_-]+$/.test(type) ? type : 'export',
      author: 'admin',
      actionDetails: JSON.stringify({
        order: details.order,
        format: details.format,
        includeAuthor: details.includeAuthor,
        includeTime: details.includeTime,
        includeReactions: details.includeReactions,
        lines: details.lines,
      }),
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('[API] POST export log error:', err.message);
    res.status(500).json({ error: INTERNAL_ERROR_MESSAGE });
  }
});

// 文書の中身（管理画面のコピー機能で使う）。
// ルームとして登録されている文書だけを返す（存在しない docId で文書がメモリに作られないように）。
// 非公開（hidden）のルームは、ソケットの入室と同じく管理者だけが取り出せる。
app.get('/api/snapshot/:docId', async (req, res) => {
  try {
    const room = await Room.findOne({ docId: req.params.docId }).select('docId status');
    if (!room) return res.status(404).json({ error: 'Room not found' });
    if (room.status === 'hidden' && req.query.admin !== 'true') {
      return res.status(403).json({ error: 'このルームにはアクセスできません。' });
    }
    // ルームの存在を確認済みなので、新しい文書なら初期ブロックもすぐ保存する
    const snapshot = await getSnapshot(room.docId, { persistNew: true });
    res.set('Content-Type', 'application/octet-stream');
    res.send(Buffer.from(snapshot));
  } catch (err) {
    console.error('[API] GET snapshot error:', err.message);
    res.status(500).json({ error: INTERNAL_ERROR_MESSAGE });
  }
});

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: Date.now() });
});

registerIntegrationRoutes(app, { Room, getOrCreateDoc });

// 静的ファイルの配信はAPIルートより後に置く
const path = require('path');
const clientDistPath = path.join(__dirname, '../client/dist');
app.use(express.static(clientDistPath));

app.get('*', (req, res) => {
  res.sendFile(path.join(clientDistPath, 'index.html'));
});

// ─── Socket.IO ──────────────────────────────────────────

const { registerSocketHandlers } = require('./socket-handlers');
const socketApi = registerSocketHandlers(io, { saveSystemLog, saveUserActionLog });

// ─── Start ──────────────────────────────────────────────

const PORT = process.env.PORT || 3005;

async function migrateLegacyRooms() {
  try {
    const snapshots = await DocumentSnapshot.find({});
    let created = 0;
    for (const snap of snapshots) {
      const exists = await Room.findOne({ docId: snap.docId });
      if (!exists) {
        const room = new Room({ docId: snap.docId, status: 'open', userIds: [] });
        await room.save();
        created++;
        console.log(`[Migration] Created room for legacy docId: ${snap.docId}`);
      }
    }
    if (created > 0) {
      console.log(`[Migration] Done: ${created} rooms created from legacy DocumentSnapshots.`);
    } else {
      console.log('[Migration] No migration needed.');
    }
  } catch (err) {
    console.error('[Migration] Failed:', err.message);
  }
}

async function start() {
  await connectDB();
  await migrateLegacyRooms();
  await saveSystemLog('info', 'server-start');
  autoSnapshot = startAutoSnapshot({
    SummarySnapshot,
    Room,
    getLive: getLiveDistribution,
    listDocs: listRatioDocIds,
  });
  // 接続中の人がいない文書は、しばらく使われなければメモリから外す
  startIdleUnload((docId) => (io.sockets.adapter.rooms.get(docId)?.size || 0) > 0);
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
    await flushAllSaves();
    console.log('[Server] All snapshots saved.');
  } catch (err) {
    console.error('[Server] Failed to save snapshots on shutdown:', err.message);
  }
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

start();
