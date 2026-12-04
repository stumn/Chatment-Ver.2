import { LOCAL_KEYS, LOCAL_KEY_PREFIXES, SESSION_KEYS, localStore, sessionStore } from '../utils/storage';

const SNAPSHOT_KEY_PREFIX = LOCAL_KEY_PREFIXES.snapshot;

/**
 * Save a Loro snapshot to LocalStorage as Base64.
 */
export function saveSnapshot(docId: string, binaryData: Uint8Array): void {
  try {
    const base64 = uint8ArrayToBase64(binaryData);
    localStorage.setItem(SNAPSHOT_KEY_PREFIX + docId, base64);
  } catch (err) {
    console.warn('[LocalStorage] Failed to save snapshot:', err);
  }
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
/**
 * Create a debounced auto-save function.
 */
export function createAutoSave(docId: string, delayMs = 500) {
  let timer: ReturnType<typeof setTimeout> | null = null;

  // 文書全体の書き出しは重いので、待ち時間が終わって実際に保存する直前に1回だけ行う
  return (getBinaryData: () => Uint8Array | null) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const binaryData = getBinaryData();
      if (binaryData) saveSnapshot(docId, binaryData);
    }, delayMs);
  };
}

// ─── Helpers ────────────────────────────────────────────

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
