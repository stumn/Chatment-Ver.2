/**
 * Express のルートで共通に使う小さな道具。
 */

// 500エラーのときにブラウザへ返す文言。内部のエラー内容はサーバーのログにだけ残す
const INTERNAL_ERROR_MESSAGE = 'サーバーでエラーが発生しました。';

/** 日本時間の1日を表す 'YYYY-MM-DD' */
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** 想定参加者数が記録されていない（古い）ルームで使う値 */
const DEFAULT_EXPECTED_PARTICIPANTS = 50;

/**
 * async のルート処理を包み、例外が起きたらログを残して 500 を返す。
 * label はログに出す名前（例: 'GET rooms'）。
 */
function asyncHandler(label, handler) {
  return async (req, res, next) => {
    try {
      await handler(req, res, next);
    } catch (err) {
      console.error(`[API] ${label} error:`, err instanceof Error ? err.message : String(err));
      if (!res.headersSent) res.status(500).json({ error: INTERNAL_ERROR_MESSAGE });
    }
  };
}

/** 管理画面からの呼び出しか（admin=true）。※本当の認証ではない。認証は別途追加する */
function isAdminRequest(req) {
  return req.query.admin === 'true';
}

/** ルームをブラウザへ返す形にする（想定参加者数が無い古いルームは既定値で補う） */
function toRoomResponse(room) {
  const obj = room && typeof room.toObject === 'function' ? room.toObject() : { ...room };
  if (!obj.expectedParticipants) obj.expectedParticipants = DEFAULT_EXPECTED_PARTICIPANTS;
  return obj;
}

/** クエリの day を読む。省略時は fallback */
function readDayParam(req, fallback) {
  return typeof req.query.day === 'string' ? req.query.day : fallback;
}

module.exports = {
  INTERNAL_ERROR_MESSAGE,
  DAY_PATTERN,
  DEFAULT_EXPECTED_PARTICIPANTS,
  asyncHandler,
  isAdminRequest,
  toRoomResponse,
  readDayParam,
};
