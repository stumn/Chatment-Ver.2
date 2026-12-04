/**
 * ユーザー操作ログ（ビフォアアフター付き）をサーバーへ送る入口。
 *
 * 文書の操作（schema.ts）や画面の部品は、通信（sync-client）を直接知らずに
 * ここへ記録を渡すだけにする。実際の送り先は、接続時に sync-client が設定する。
 * 接続していないあいだの記録は送らずに捨てる（これまでと同じ）。
 */

export interface UserActionPayload {
  type: string;
  targetId?: string;
  before?: unknown;
  after?: unknown;
  contentPreview?: string;
  actionDetails?: string;
  /** 相手の投稿の書き手（ログイン名）。空の行など書き手がいないときは null */
  targetAuthor?: string | null;
  /** 相手の投稿の出どころ（チャットから／ドキュメントから） */
  targetSource?: 'chat' | 'doc' | null;
}

type UserActionSender = (payload: UserActionPayload) => void;

let sender: UserActionSender | null = null;

/** 送り先を設定する（sync-client が接続の準備をしたときに呼ぶ。null で解除） */
export function setUserActionSender(next: UserActionSender | null): void {
  sender = next;
}

/** 操作を記録する */
export function emitUserAction(payload: UserActionPayload): void {
  sender?.(payload);
}
