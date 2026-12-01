const SNAPSHOT_KEY_PREFIX = 'compact-chatment-snapshot-';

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
 * Save the split-view ratio to LocalStorage.
 */
export function saveSplitRatio(ratio: number): void {
  localStorage.setItem('compact-chatment-split-ratio', String(ratio));
}

/**
 * Load the split-view ratio from LocalStorage.
 */
export function loadSplitRatio(): number | null {
  const val = localStorage.getItem('compact-chatment-split-ratio');
  if (val === null) return null;
  const num = parseFloat(val);
  return isNaN(num) ? null : num;
}

/**
 * Save user info to LocalStorage.
 */
export function saveUserName(name: string): void {
  localStorage.setItem('compact-chatment-username', name);
}
export function loadUserName(): string | null {
  return localStorage.getItem('compact-chatment-username');
}

/**
 * ログアウト時に、この端末に保存しているログイン情報を消す。
 * forgetOnDevice が true なら、次回ログイン画面の自動入力に使う名前・属性・年代も消す
 * （共用PCで、次の人に前の人の名前が入った状態で表示されないようにするため）。
 */
export function clearLoginInfo(forgetOnDevice: boolean): void {
  try {
    for (const key of ['chatment-real-name', 'chatment-author-info', 'chatment-handle-options', 'chatment-user-id']) {
      sessionStorage.removeItem(key);
    }
  } catch { }
  if (!forgetOnDevice) return;
  try {
    for (const key of ['compact-chatment-username', 'compact-chatment-user-attribute', 'compact-chatment-user-age']) {
      localStorage.removeItem(key);
    }
    // ルームごとの「同じ人です」確認済みの記録と、廃止した色番号の記録
    const prefixes = ['chatment-room-name-', 'chatment-color-index-'];
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && prefixes.some(prefix => key.startsWith(prefix))) {
        localStorage.removeItem(key);
      }
    }
  } catch { }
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
