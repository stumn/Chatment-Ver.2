const express = require('express');
const { asyncHandler, isAdminRequest, readDayParam, DAY_PATTERN } = require('../lib/http');
const { getRoomSummary, getRoomTimeline, jstDayRange } = require('../summary');
const { saveSnapshot, INTERVAL_SNAPSHOT_MS } = require('../summary-snapshots');

const NOT_PUBLIC_MESSAGE = 'このルームのサマリーは公開されていません。';
const INVALID_DAY_MESSAGE = 'day は all または YYYY-MM-DD で指定してください。';

/**
 * サマリー画面の API（集計・時間の流れ・スナップショット）。
 *
 * deps:
 *   models: { Room, UserActionLog, SystemLog, SummarySnapshot }
 *   getLiveDistribution(docId) — 今の仕切りの分布
 *   onManualSnapshot(docId, live) — 手動保存のあと（自動検知の基準を合わせる）
 *   intervalSnapshotMs — 一定間隔のスナップショットの間隔（画面で時間軸を作るのに使う）
 */
function createSummaryRouter({ models, getLiveDistribution, onManualSnapshot = () => {}, intervalSnapshotMs = INTERVAL_SNAPSHOT_MS }) {
  const { Room, UserActionLog, SystemLog, SummarySnapshot } = models;
  const router = express.Router();

  /** サマリーを見てよいか（見てよければ room、だめなら null を返し、応答も済ませる） */
  async function findRoomForSummary(req, res) {
    const room = await Room.findOne({ docId: req.params.roomId });
    if (!room) {
      res.status(404).json({ error: 'Room not found' });
      return null;
    }
    if (!isAdminRequest(req) && (room.status !== 'open' || !room.summaryPublic)) {
      res.status(403).json({ error: NOT_PUBLIC_MESSAGE });
      return null;
    }
    return room;
  }

  // ルームのサマリー（集計した人数・件数だけを返す。名前は返さない）
  // ?day=YYYY-MM-DD（日本時間の1日） または ?day=all（全期間）
  // ?admin=true のときは公開設定やルームの状態にかかわらず見られる
  router.get('/rooms/:roomId/summary', asyncHandler('GET summary', async (req, res) => {
    const room = await findRoomForSummary(req, res);
    if (!room) return;
    const day = readDayParam(req, 'all');
    if (day !== 'all' && !DAY_PATTERN.test(day)) {
      return res.status(400).json({ error: INVALID_DAY_MESSAGE });
    }
    const summary = await getRoomSummary({ UserActionLog, SystemLog }, room.docId, day);
    res.json({ title: room.title || '', status: room.status, summaryPublic: !!room.summaryPublic, ...summary });
  }));

  // 1日の時間の流れ（ヒートマップ・割合の推移）。?day=YYYY-MM-DD が必要
  // ?admin=true のときだけ、個人の推移（ログイン名つき）も返す
  router.get('/rooms/:roomId/summary/timeline', asyncHandler('GET summary timeline', async (req, res) => {
    const room = await findRoomForSummary(req, res);
    if (!room) return;
    const day = readDayParam(req, '');
    if (!DAY_PATTERN.test(day)) {
      return res.status(400).json({ error: '時間の流れは、日（YYYY-MM-DD）を指定したときだけ見られます。' });
    }
    const timeline = await getRoomTimeline({ UserActionLog, SystemLog }, room.docId, day, {
      includePeople: isAdminRequest(req),
    });
    res.json(timeline);
  }));

  // スナップショットの一覧（人数だけ）。?day=YYYY-MM-DD でその日だけ、all か省略で全部
  // ?source=interval で一定間隔の記録だけ（数が多いので、省略したときは手動・自動だけを返す）
  router.get('/rooms/:roomId/summary/snapshots', asyncHandler('GET summary snapshots', async (req, res) => {
    const room = await findRoomForSummary(req, res);
    if (!room) return;
    const day = readDayParam(req, 'all');
    const isInterval = req.query.source === 'interval';
    const filter = {
      docId: room.docId,
      source: isInterval ? 'interval' : { $in: ['manual', 'auto'] },
    };
    if (day !== 'all') {
      if (!DAY_PATTERN.test(day)) return res.status(400).json({ error: INVALID_DAY_MESSAGE });
      const { from, to } = jstDayRange(day);
      filter.createdAt = { $gte: new Date(from), $lt: new Date(to) };
    }
    const snapshots = await SummarySnapshot.find(filter, { __v: 0, docId: 0, roomId: 0 }).sort({ createdAt: 1 }).lean();
    res.json(isInterval ? { snapshots, intervalMs: intervalSnapshotMs } : { snapshots });
  }));

  // スナップショットを手動で保存する（管理者だけ）。body: { note }
  router.post('/rooms/:roomId/summary/snapshots', asyncHandler('POST summary snapshot', async (req, res) => {
    if (!isAdminRequest(req)) return res.status(403).json({ error: '管理者だけが保存できます。' });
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
    onManualSnapshot(room.docId, live);
    res.json(snapshot);
  }));

  return router;
}

module.exports = { createSummaryRouter };
