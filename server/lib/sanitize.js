/**
 * ブラウザから届いた値を、データベースに保存できる形・大きさにそろえる。
 * 通常の操作では削られない大きさを上限にしている（悪意のある送信や不具合でログが膨らまないように）。
 */

const LIMITS = {
  TYPE: 64,
  TARGET_ID: 200,
  CONTENT_PREVIEW: 500,
  ACTION_DETAILS: 2000,
  // 相手の投稿の書き手（ログイン名）
  TARGET_AUTHOR: 100,
  // before / after は編集前後のブロック全文が入るので大きめにする
  STATE_BYTES: 20 * 1024,
};

const ACTION_TYPE_PATTERN = /^[A-Za-z0-9:_-]+$/;

/** 文字列なら上限の長さまでに切り、文字列でなければ undefined */
function clipString(value, max) {
  if (typeof value !== 'string') return undefined;
  return value.length > max ? value.slice(0, max) : value;
}

/**
 * before / after（形は自由）を、JSONにしたときの大きさで制限する。
 * 上限を超えたものは、先頭だけを残した印つきの値に置き換える。
 */
function limitState(value, maxBytes = LIMITS.STATE_BYTES) {
  if (value === undefined || value === null) return null;
  let json;
  try {
    json = JSON.stringify(value);
  } catch {
    return { invalid: true };
  }
  if (json === undefined) return null;
  const size = Buffer.byteLength(json, 'utf8');
  if (size <= maxBytes) return value;
  return { truncated: true, size, preview: json.slice(0, Math.floor(maxBytes / 4)) };
}

/**
 * user-action で届いた内容を検証する。保存してよい形なら整えた値を、だめなら null を返す。
 */
function sanitizeUserAction(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const type = payload.type;
  if (typeof type !== 'string' || type.length === 0 || type.length > LIMITS.TYPE || !ACTION_TYPE_PATTERN.test(type)) {
    return null;
  }
  return {
    type,
    targetId: clipString(payload.targetId, LIMITS.TARGET_ID),
    contentPreview: clipString(payload.contentPreview, LIMITS.CONTENT_PREVIEW),
    actionDetails: clipString(payload.actionDetails, LIMITS.ACTION_DETAILS),
    before: limitState(payload.before),
    after: limitState(payload.after),
    ...sanitizeTarget(payload),
  };
}

/**
 * 相手の投稿の情報（いいね・リアクション・編集・並び替え・字下げのログに付く）。
 * どちらの項目も送られていなければ何も返さない（関係のないログには項目を作らない）。
 * - targetAuthor：書き手のログイン名。空・文字列でないときは null
 * - targetSource：'chat' か 'doc'。それ以外は null
 */
function sanitizeTarget(payload) {
  if (!('targetAuthor' in payload) && !('targetSource' in payload)) return {};
  const author = clipString(payload.targetAuthor, LIMITS.TARGET_AUTHOR);
  return {
    targetAuthor: author ? author : null,
    targetSource: payload.targetSource === 'chat' || payload.targetSource === 'doc' ? payload.targetSource : null,
  };
}

/**
 * 届いた文書の更新データを Uint8Array にする。バイナリ（Buffer / Uint8Array / ArrayBuffer）で、
 * 空でないときだけ受け付け、それ以外は null を返す。
 * （バイナリ以外を new Uint8Array() に渡すと、{ length: 1e8 } のような小さなデータでも
 *   巨大な配列が作られ、その間サーバー全体が止まってしまう）
 */
function toUpdateBytes(value) {
  if (value instanceof Uint8Array) return value.byteLength > 0 ? value : null; // Buffer も含む
  if (value instanceof ArrayBuffer) return value.byteLength > 0 ? new Uint8Array(value) : null;
  return null;
}

module.exports = { LIMITS, clipString, limitState, sanitizeUserAction, toUpdateBytes };
