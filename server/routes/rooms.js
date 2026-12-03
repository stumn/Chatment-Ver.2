const express = require('express');
const mongoose = require('mongoose');
const { asyncHandler, isAdminRequest, toRoomResponse } = require('../lib/http');
const { clipString } = require('../lib/sanitize');

const ROOM_STATUSES = ['open', 'closed', 'hidden'];
const MIN_PARTICIPANTS = 2;
const MAX_PARTICIPANTS = 1000;

/**
 * ルームの作成・一覧・状態変更と、文書の取り出し・書き出しの記録。
 *
 * deps:
 *   models: { Room }
 *   getSnapshot(docId, options) — 文書のスナップショット
 *   saveSystemLog, saveUserActionLog — ログの保存
 *   onRoomStatusChange(docId, status) — 入室中の人へ状態の変化を知らせる
 */
function createRoomsRouter({ models, getSnapshot, saveSystemLog, saveUserActionLog, onRoomStatusChange }) {
  const { Room } = models;
  const router = express.Router();

  // ルーム新規作成
  router.post('/rooms', asyncHandler('POST room', async (req, res) => {
    const docId = new mongoose.Types.ObjectId().toString();
    const title = req.body?.title || '';

    // 想定参加者数 (目安): 新規ルーム作成では必須入力。空欄は不可、範囲外は丸める
    const rawParticipants = req.body?.expectedParticipants;
    if (rawParticipants === undefined || rawParticipants === null || String(rawParticipants).trim() === '') {
      return res.status(400).json({ error: '想定参加者数は必須入力です。' });
    }
    const parsed = parseInt(rawParticipants, 10);
    if (isNaN(parsed)) {
      return res.status(400).json({ error: '想定参加者数には有効な整数を入力してください。' });
    }
    const expectedParticipants = Math.max(MIN_PARTICIPANTS, Math.min(MAX_PARTICIPANTS, Math.round(parsed)));

    const room = new Room({ docId, title, status: 'open', userIds: [], expectedParticipants });
    await room.save();
    await saveSystemLog('info', 'room-created', { docId, title, expectedParticipants }, room._id.toString(), docId);
    res.json(room);
  }));

  // ルーム一覧取得
  router.get('/rooms', asyncHandler('GET rooms', async (_req, res) => {
    const rooms = await Room.find({}).sort({ updatedAt: -1 });
    res.json(rooms.map(toRoomResponse));
  }));

  // ルーム検証
  router.get('/rooms/:roomId', asyncHandler('GET room', async (req, res) => {
    const room = await Room.findOne({ docId: req.params.roomId });
    if (!room) return res.status(404).json({ error: 'Room not found' });
    res.json(toRoomResponse(room));
  }));

  // ルームステータス更新
  router.post('/rooms/:roomId/status', asyncHandler('POST room status', async (req, res) => {
    const { status } = req.body || {};
    if (!ROOM_STATUSES.includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }
    const room = await Room.findOneAndUpdate({ docId: req.params.roomId }, { status }, { new: true });
    if (!room) return res.status(404).json({ error: 'Room not found' });
    await saveSystemLog('info', 'room-status-changed', { status }, room._id.toString(), req.params.roomId);
    // 入室中の人の画面を、その場で「閲覧のみ」などに切り替える
    onRoomStatusChange(req.params.roomId, status);
    res.json(room);
  }));

  // 参加者にサマリーを見せるかの切り替え（管理画面から）
  router.post('/rooms/:roomId/summary-visibility', asyncHandler('POST summary visibility', async (req, res) => {
    const summaryPublic = req.body?.summaryPublic;
    if (typeof summaryPublic !== 'boolean') {
      return res.status(400).json({ error: 'summaryPublic must be boolean' });
    }
    const room = await Room.findOneAndUpdate({ docId: req.params.roomId }, { summaryPublic }, { new: true });
    if (!room) return res.status(404).json({ error: 'Room not found' });
    await saveSystemLog('info', 'room-summary-visibility-changed', { summaryPublic }, room._id.toString(), req.params.roomId);
    res.json(room);
  }));

  // 書き出し（コピー・ZIP）の記録
  router.post('/rooms/:roomId/export-log', asyncHandler('POST export log', async (req, res) => {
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
  }));

  // 文書の中身（管理画面のコピー機能で使う）。
  // ルームとして登録されている文書だけを返す（存在しない docId で文書がメモリに作られないように）。
  // 非公開（hidden）のルームは、ソケットの入室と同じく管理者だけが取り出せる。
  router.get('/snapshot/:docId', asyncHandler('GET snapshot', async (req, res) => {
    const room = await Room.findOne({ docId: req.params.docId }).select('docId status');
    if (!room) return res.status(404).json({ error: 'Room not found' });
    if (room.status === 'hidden' && !isAdminRequest(req)) {
      return res.status(403).json({ error: 'このルームにはアクセスできません。' });
    }
    // ルームの存在を確認済みなので、新しい文書なら初期ブロックもすぐ保存する
    const snapshot = await getSnapshot(room.docId, { persistNew: true });
    res.set('Content-Type', 'application/octet-stream');
    res.send(Buffer.from(snapshot));
  }));

  return router;
}

module.exports = { createRoomsRouter, ROOM_STATUSES };
