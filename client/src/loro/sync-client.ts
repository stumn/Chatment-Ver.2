import { io, Socket } from 'socket.io-client';
import { decodeImportBlobMeta, type LoroDoc } from 'loro-crdt';
import { setUserActionSender } from './user-action';
import { RatioList, type RatioDelta } from './ratio-list';
import type { RatioEntry } from '../types';

export type ConnectionState = 'connected' | 'connecting' | 'disconnected';
export type RoomStatus = 'open' | 'closed' | 'hidden';
export interface RoomError {
  code: string;
  message: string;
}

interface SyncClientOptions {
  doc: LoroDoc;
  docId: string;
  isAdmin?: boolean;
  onRemoteUpdate: () => void;
  onSnapshotReceived?: () => void;
  onConnectionChange: (state: ConnectionState) => void;
  onUserCountChange?: (count: number) => void;
  onRatioChange?: (ratios: RatioEntry[]) => void;
  /** ルームの状態（開いている / 終了 / 非公開）が分かったとき・変わったとき */
  onRoomStatusChange?: (status: RoomStatus) => void;
  /** ルームに入れなかったとき（存在しない・非公開） */
  onRoomError?: (error: RoomError) => void;
  /** サーバーでの読み込み・保存がうまくいっていない（true）／回復した（false） */
  onSyncProblemChange?: (hasProblem: boolean) => void;
}

// 読み込み・保存に失敗したときに入り直すまでの待ち時間（失敗が続くほど延ばす）
const RETRY_FIRST_DELAY_MS = 5000;
const RETRY_MAX_DELAY_MS = 30000;

let socket: Socket | null = null;
let currentDocId: string | null = null;

/**
 * Initialize the sync client and connect to the server.
 */
export function initSyncClient(options: SyncClientOptions): () => void {
  const { doc, docId, onRemoteUpdate, onConnectionChange, onUserCountChange, onRatioChange } = options;

  currentDocId = docId;
  onConnectionChange('connecting');

  // 終了・非公開のルームでは、自分の変更をサーバーへ送らない（サーバー側でも断られる）
  let isReadOnly = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryDelay = RETRY_FIRST_DELAY_MS;

  const joinDoc = () => {
    socket?.emit('join-doc', { docId, isAdmin: !!options.isAdmin });
  };

  const clearRetry = () => {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  socket = io({
    transports: ['websocket', 'polling'],
    timeout: 5000,
  });
  // 操作ログの送り先（接続していないあいだは送らない）
  setUserActionSender((payload) => {
    if (socket && socket.connected) socket.emit('user-action', payload);
  });

  socket.on('connect', () => {
    console.log('[Sync] Connected to server');
    onConnectionChange('connected');
    joinDoc();
  });

  // 自分の変更（commit）が起きるたびに、その差分だけを送る。
  // 以前は毎回「全履歴」を送っていたため、文書が育つほど通信量とサーバー負荷が膨らんでいた。
  // 未接続中の変更はここでは送れないが、再接続時の sync-snapshot 受信後にまとめて送り直す。
  const unsubscribeLocalUpdates = doc.subscribeLocalUpdates((update) => {
    if (!socket || !socket.connected) return;
    if (isReadOnly || doc.isDetached()) return;
    socket.emit('send-update', { docId, update });
  });

  socket.on('sync-snapshot', (snapshotData: ArrayBuffer) => {
    const snapshot = new Uint8Array(snapshotData);
    try {
      doc.import(snapshot);
      onRemoteUpdate();
      options.onSnapshotReceived?.();
      console.log('[Sync] Loaded server snapshot');
    } catch (err) {
      console.warn('[Sync] Failed to import server snapshot:', err);
      return;
    }

    // サーバーから最新の状態を受け取れた = 読み込み・保存の問題は解消した
    clearRetry();
    retryDelay = RETRY_FIRST_DELAY_MS;
    options.onSyncProblemChange?.(false);

    if (isReadOnly) return;

    // サーバーがまだ持っていない変更（オフライン中の編集や、ブラウザに保存されていた分）だけを送る。
    // スナップショットに含まれるバージョン情報 = サーバーが持っている範囲。
    try {
      const serverVersion = decodeImportBlobMeta(snapshot, false).partialEndVersionVector;
      if (doc.oplogVersion().compare(serverVersion) !== 0) {
        const missing = doc.export({ mode: 'update', from: serverVersion });
        socket?.emit('send-update', { docId, update: missing });
      }
    } catch (err) {
      console.warn('[Sync] Failed to send missing updates:', err);
    }
  });

  socket.on('receive-update', (updateData: ArrayBuffer) => {
    try {
      doc.import(new Uint8Array(updateData));
      onRemoteUpdate();
    } catch (err) {
      console.warn('[Sync] Failed to import remote update:', err);
    }
  });

  socket.on('room-status', (status: RoomStatus) => {
    const wasReadOnly = isReadOnly;
    isReadOnly = status !== 'open';
    options.onRoomStatusChange?.(status);
    // 終了 → 再開 になったら入り直す。終了の瞬間に書いてサーバーに断られた変更があっても、
    // 入り直したときの sync-snapshot の処理で「サーバーに足りない分」として送り直されるので、
    // その後の変更が「前提の変更が届いていない」状態で止まってしまうことがない。
    if (wasReadOnly && !isReadOnly && socket?.connected) {
      joinDoc();
    }
  });

  socket.on('room-error', (payload: RoomError | string) => {
    const error = typeof payload === 'string'
      ? { code: 'unknown', message: payload }
      : payload;
    options.onRoomError?.(error);
  });

  // サーバーで文書の読み込み・保存に失敗した（データベースに一時的につながらない等）。
  // 利用者に知らせつつ、少し待ってから入り直す。入り直して最新の状態を受け取れれば、
  // 保存できていなかった自分の変更も sync-snapshot の処理で送り直される。
  socket.on('sync-error', () => {
    options.onSyncProblemChange?.(true);
    if (retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (socket?.connected) joinDoc();
    }, retryDelay);
    retryDelay = Math.min(retryDelay * 2, RETRY_MAX_DELAY_MS);
  });

  socket.on('disconnect', () => {
    console.log('[Sync] Disconnected from server');
    // 再接続すると自動で入り直すので、予約していた入り直しは取り消す
    clearRetry();
    onConnectionChange('disconnected');
  });

  socket.on('connect_error', () => {
    onConnectionChange('disconnected');
  });

  socket.on('user-count', (count: number) => {
    onUserCountChange?.(count);
  });
  // 仕切りの位置：入室時などに全員分の一覧、その後は変わった人の分だけが届く
  const ratioList = new RatioList();
  socket.on('ratioChange', (ratios: RatioEntry[]) => {
    ratioList.replace(Array.isArray(ratios) ? ratios : []);
    onRatioChange?.(ratioList.toArray(docId));
  });
  socket.on('ratioDelta', (delta: RatioDelta) => {
    ratioList.apply(delta);
    onRatioChange?.(ratioList.toArray(docId));
  });

  // Cleanup function
  return () => {
    clearRetry();
    unsubscribeLocalUpdates();
    setUserActionSender(null);
    if (socket) {
      socket.disconnect();
      socket = null;
    }
    currentDocId = null;
  };
}

/**
 * Get the current connection state.
 */
export function isConnected(): boolean {
  return socket?.connected ?? false;
}

/**
 * Send ratio updates to the server.
 */
export function emitRatioChange(ratio: number): void {
  if (socket && socket.connected) {
    socket.emit('ratioChange', ratio);
  }
}

/** 端末の種類をサーバーに伝える（比率の記録 ratio-state に付く） */
export function emitClientDevice(device: 'desktop' | 'mobile'): void {
  if (socket && socket.connected) {
    socket.emit('client-device', device);
  }
}

/** スマホ版で表示中のタブをサーバーに伝える（比率の記録 ratio-state になる） */
export function emitMobilePanel(panel: 'chat' | 'doc'): void {
  if (socket && socket.connected) {
    socket.emit('mobile-panel', panel);
  }
}

export function getSocketId(): string | null {
  return socket?.id ?? null;
}
// ─── 編集中のブロック ───
// 「誰がどのブロックを編集中か」はサーバーだけが知っていて、ほかの参加者には配られない。
// 編集を始めるときに「ほかの人が編集中か」を本人だけが問い合わせる。

const EDIT_BEGIN_TIMEOUT_MS = 1500;
const EDIT_ACTIVE_INTERVAL_MS = 15 * 1000; // サーバーは60秒操作がなければ編集中を解除する
const lastEditActiveAt = new Map<string, number>();

/**
 * ブロックの編集を始める。ほかの人がそのブロックを編集中なら true（誰かは分からない）。
 * 接続していない・返事が来ないときは、編集中の人はいないものとして扱う。
 */
export function requestEditBegin(blockId: string): Promise<boolean> {
  const s = socket;
  if (!s || !s.connected || !blockId) return Promise.resolve(false);
  lastEditActiveAt.set(blockId, Date.now());
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), EDIT_BEGIN_TIMEOUT_MS);
    s.emit('edit-begin', { blockId }, (res: { occupied?: boolean } | undefined) => {
      clearTimeout(timer);
      resolve(!!res?.occupied);
    });
  });
}

/** 編集を続けていることを伝える（15秒に1回まで） */
export function notifyEditActive(blockId: string): void {
  if (!socket || !socket.connected || !blockId) return;
  const now = Date.now();
  if (now - (lastEditActiveAt.get(blockId) || 0) < EDIT_ACTIVE_INTERVAL_MS) return;
  lastEditActiveAt.set(blockId, now);
  socket.emit('edit-active', { blockId });
}

/** 編集を終えたことを伝える */
export function notifyEditEnd(blockId: string): void {
  lastEditActiveAt.delete(blockId);
  if (!socket || !socket.connected || !blockId) return;
  socket.emit('edit-end', { blockId });
}

export function login(userName: string, attribute?: string, ageGroup?: string): void {
  if (socket && socket.connected) {
    socket.emit('login', { userName, attribute, ageGroup });
  }
}
