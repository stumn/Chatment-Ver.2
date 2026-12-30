const express = require('express');
const { asyncHandler, isAdminRequest, readDayParam } = require('../lib/http');
const { getRoomSummary, getRoomTimeline, isDateKey, parsePeriod } = require('../summary');
const { saveSnapshot, INTERVAL_SNAPSHOT_MS } = require('../summary-snapshots');

const NOT_PUBLIC_MESSAGE = 'このルームのサマリーは公開されていません。';
const INVALID_DAY_MESSAGE = 'day は all、YYYY-MM-DD、YYYY-MM-DD..YYYY-MM-DD のどれかで指定してください。';

/** 集計から除く人の名前（POST の body.excludeUsers）。管理者でなければ使わない */
function readExcludeUsers(req) {
  const list = req.body?.excludeUsers;
  if (!isAdminRequest(req) || !Array.isArray(list)) return [];
  return list.filter((n) => typeof n === 'string' && n !== '');
}

/** スマホ版を使った人を除くか（POST の body.excludeMobile）。管理者でなければ使わない */
const readExcludeMobile = (req) => isAdminRequest(req) && req.body?.excludeMobile === true;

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

  // ルームのサマリー（集計した人数・件数だけを返す）
  // ?day=all（全期間）、?day=YYYY-MM-DD（日本時間の1日）、?day=YYYY-MM-DD..YYYY-MM-DD（両端の日を含む範囲）
  // ?admin=true のときは公開設定やルームの状態にかかわらず見られ、期間中の参加者の名前も返す（除く人を選ぶため）
  // POST で body.excludeUsers に名前の配列を渡すと、その人たちを除いて集計する（管理者だけ）。
  // body.excludeMobile が true なら、期間中に一度でもスマホ版を使った人を除く（管理者だけ）。
  // 名前をURLに入れるとアクセスログに残るため、body で受け取る
  const sendSummary = asyncHandler('summary', async (req, res) => {
    const room = await findRoomForSummary(req, res);
    if (!room) return;
    const day = readDayParam(req, 'all');
    if (!parsePeriod(day)) return res.status(400).json({ error: INVALID_DAY_MESSAGE });
    const summary = await getRoomSummary({ UserActionLog, SystemLog }, room.docId, day, {
      excludeUsers: readExcludeUsers(req),
      excludeMobile: readExcludeMobile(req),
      includeParticipants: isAdminRequest(req),
    });
    res.json({ title: room.title || '', status: room.status, summaryPublic: !!room.summaryPublic, ...summary });
  });
  router.get('/rooms/:roomId/summary', sendSummary);
  router.post('/rooms/:roomId/summary', sendSummary);

  // 1日の時間の流れ（ヒートマップ・割合の推移）。?day=YYYY-MM-DD が必要
  // ?admin=true のときだけ、個人の推移（ログイン名つき）も返す。POST の body はサマリーと同じ
  const sendTimeline = asyncHandler('summary timeline', async (req, res) => {
    const room = await findRoomForSummary(req, res);
    if (!room) return;
    const day = readDayParam(req, '');
    if (!isDateKey(day)) {
      return res.status(400).json({ error: '時間の流れは、日（YYYY-MM-DD）を指定したときだけ見られます。' });
    }
    const timeline = await getRoomTimeline({ UserActionLog, SystemLog }, room.docId, day, {
      includePeople: isAdminRequest(req),
      excludeUsers: readExcludeUsers(req),
      excludeMobile: readExcludeMobile(req),
    });
    res.json(timeline);
  });
  router.get('/rooms/:roomId/summary/timeline', sendTimeline);
  router.post('/rooms/:roomId/summary/timeline', sendTimeline);

  // スナップショットの一覧（人数だけ）。?day はサマリーと同じ。all か省略で全部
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
      const range = parsePeriod(day);
      if (!range) return res.status(400).json({ error: INVALID_DAY_MESSAGE });
      filter.createdAt = { $gte: new Date(range.from), $lt: new Date(range.to) };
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
