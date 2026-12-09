import { LOCAL_KEYS, LOCAL_KEY_PREFIXES, SESSION_KEYS, localStore, sessionStore } from '../utils/storage';

const SNAPSHOT_KEY_PREFIX = LOCAL_KEY_PREFIXES.snapshot;

/**
 * Save a Loro snapshot to LocalStorage as Base64.
 *
 * ブラウザの保存領域（1つのサイトで約5MB）がいっぱいで保存できないときは、
 * ほかのルームの保存分を消してから、もう一度だけ試す。ほかのルームの文書はサーバーにあり、
 * ここに残しているのは次に開くときを速くするための写しなので、消しても文書は失われない。
 * （共用のPCで、前の実験のルームの写しがたまって保存できなくなるのを防ぐ）
 * 保存できたら true を返す。
 */
export function saveSnapshot(docId: string, binaryData: Uint8Array): boolean {
  const key = SNAPSHOT_KEY_PREFIX + docId;
  const base64 = uint8ArrayToBase64(binaryData);
  try {
    localStorage.setItem(key, base64);
    return true;
  } catch (err) {
    if (!isQuotaExceeded(err) || removeSnapshotsExcept(key) === 0) {
      console.warn('[LocalStorage] Failed to save snapshot:', err);
      return false;
    }
  }
  try {
    localStorage.setItem(key, base64);
    return true;
  } catch (err) {
    console.warn('[LocalStorage] Failed to save snapshot even after removing other rooms:', err);
    return false;
  }
}

/** 保存領域がいっぱいで保存できなかったか */
function isQuotaExceeded(err: unknown): boolean {
  return err instanceof DOMException
    && (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED' || err.code === 22);
}

/** keepKey 以外のルームの写しを消す。消した数を返す */
function removeSnapshotsExcept(keepKey: string): number {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith(SNAPSHOT_KEY_PREFIX) && k !== keepKey) keys.push(k);
  }
  keys.forEach((k) => localStorage.removeItem(k));
  return keys.length;
}

/**
 * Load a Loro snapshot from LocalStorage.
 */
export function loadSnapshot(docId: string): Uint8Array | null {
  try {
    const base64 = localStorage.getItem(SNAPSHOT_KEY_PREFIX + docId);
    if (!base64) return null;
    return base64ToUint8Array(base64);
  } catch (err) {
    console.warn('[LocalStorage] Failed to load snapshot:', err);
    return null;
  }
}

/**
 * 仕切りの位置は、ルームごとに覚える（キー：chatment-v2-split-ratio:<docId>）。
 * - 初めて入るルームは、覚えている値がないので 50% から始まる
 * - 同じルームで再読み込みしたときは、直前の位置から始まる
 * 以前の版が使っていた、全ルーム共通の保存値は読まない。
 * 読むと、ほかのルームで動かした位置を引き継いでしまうため。
 */
export function saveSplitRatio(docId: string, ratio: number): void {
  if (!docId) return;
  localStore.set(LOCAL_KEY_PREFIXES.splitRatio + docId, String(ratio));
}

/** そのルームで覚えている仕切りの位置（0〜1）。なければ null */
export function loadSplitRatio(docId: string): number | null {
  if (!docId) return null;
  const val = localStore.get(LOCAL_KEY_PREFIXES.splitRatio + docId);
  if (val === null) return null;
  const num = parseFloat(val);
  return isNaN(num) || num < 0 || num > 1 ? null : num;
}

/**
 * Save user info to LocalStorage.
 */
export function saveUserName(name: string): void {
  localStore.set(LOCAL_KEYS.userName, name);
}
export function loadUserName(): string | null {
  return localStore.get(LOCAL_KEYS.userName);
}

/**
 * ログアウト時に、この端末に保存しているログイン情報を消す。
 * forgetOnDevice が true なら、次回ログイン画面の自動入力に使う名前・属性・年代も消す
 * （共用PCで、次の人に前の人の名前が入った状態で表示されないようにするため）。
 */
export function clearLoginInfo(forgetOnDevice: boolean): void {
  for (const key of Object.values(SESSION_KEYS)) {
    sessionStore.remove(key);
  }
  if (!forgetOnDevice) return;
  for (const key of [LOCAL_KEYS.userName, LOCAL_KEYS.userAttribute, LOCAL_KEYS.userAge]) {
    localStore.remove(key);
  }
  // ルームごとの「同じ人です」確認済みの記録と、廃止した色番号の記録
  localStore.removeByPrefix([LOCAL_KEY_PREFIXES.roomName, LOCAL_KEY_PREFIXES.legacyColorIndex]);
}
/** 手が空くのを待つ最長の時間。これを過ぎたら、操作の途中でも保存する */
const IDLE_TIMEOUT_MS = 2000;

/**
 * Create a debounced auto-save function.
 *
 * 文書全体の書き出しと保存は、文書が大きいと数十ms 画面を止める。
 * 最後の変更から delayMs 待ち、さらにブラウザの手が空いたとき（requestIdleCallback）に保存する。
 * これで、入力やドラッグの最中に画面が引っかからない。
 */
export function createAutoSave(docId: string, delayMs = 500) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let idleHandle: number | null = null;
  let pending: (() => Uint8Array | null) | null = null;

  const cancelIdle = () => {
    if (idleHandle !== null && typeof cancelIdleCallback === 'function') cancelIdleCallback(idleHandle);
    idleHandle = null;
  };

  // 文書全体の書き出しは重いので、実際に保存する直前に1回だけ行う
  const run = () => {
    idleHandle = null;
    const getBinaryData = pending;
    pending = null;
    const binaryData = getBinaryData?.();
    if (binaryData) saveSnapshot(docId, binaryData);
  };

  return (getBinaryData: () => Uint8Array | null) => {
    pending = getBinaryData;
    if (timer) clearTimeout(timer);
    cancelIdle();
    timer = setTimeout(() => {
      timer = null;
      if (typeof requestIdleCallback === 'function') {
        idleHandle = requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
      } else {
        run();
      }
    }, delayMs);
  };
}

// ─── Helpers ────────────────────────────────────────────

/** 文字に変えるときに、一度にまとめる大きさ（大きすぎると関数の引数の上限を超える） */
const BASE64_CHUNK = 0x8000;

/**
 * バイト列を Base64 の文字にする。
 * 以前は1バイトずつ文字をつなげていたため、文書が大きいと急に遅くなっていた
 * （300KB で約40ms、650KB で約220ms）。まとめて変換する。結果は同じ。
 */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const native = (bytes as Uint8Array & { toBase64?: () => string }).toBase64;
  if (typeof native === 'function') return native.call(bytes);
  const parts: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += BASE64_CHUNK) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + BASE64_CHUNK) as unknown as number[]));
  }
  return btoa(parts.join(''));
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const native = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
  if (typeof native === 'function') return native(base64);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
