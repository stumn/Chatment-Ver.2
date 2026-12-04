/**
 * ブラウザに保存する値のキーと、安全な読み書き。
 *
 * 名前・属性・年代・文書の控え・仕切りの位置は、Ver.2 から頭を chatment-v2- にした（以前の版の保存値を引き継がないため）。
 * それ以外のキー名は過去のものをそのまま使っている（変えると、保存済みの設定が読めなくなるため）。
 * プライベートモードなどでは localStorage / sessionStorage の読み書き自体が例外を投げるので、
 * ここを通して読み書きし、失敗しても画面が止まらないようにする。
 */

/** localStorage（この端末に残る） */
export const LOCAL_KEYS = {
  theme: 'chatment-theme',
  themeCustomization: 'chatment-theme-customization',
  cautiousMode: 'chatment-cautious-mode',
  sidebarCollapsed: 'chatment-sidebar-collapsed',
  guideSeen: 'chatment-guide-seen',
  useCtrlEnter: 'chat_use_ctrl_enter',
  userName: 'chatment-v2-username',
  userAttribute: 'chatment-v2-user-attribute',
  userAge: 'chatment-v2-user-age',
} as const;

/** localStorage のキーの頭（ルームごとに分かれるもの） */
export const LOCAL_KEY_PREFIXES = {
  /** 文書の手元の控え */
  snapshot: 'chatment-v2-snapshot-',
  /** ルームごとの仕切りの位置（初めてのルームは50%から、同じルームでは直前の位置から） */
  splitRatio: 'chatment-v2-split-ratio:',
  /** ルームごとの「同じ人です」確認済みの記録 */
  roomName: 'chatment-room-name-',
  /** 廃止した色番号の記録（ログアウト時に消すためだけに残している） */
  legacyColorIndex: 'chatment-color-index-',
} as const;

/** sessionStorage（このタブだけ。タブを閉じると消える） */
export const SESSION_KEYS = {
  realName: 'chatment-real-name',
  authorInfo: 'chatment-author-info',
  handleOptions: 'chatment-handle-options',
  userId: 'chatment-user-id',
} as const;

export const roomNameKey = (docId: string) => `${LOCAL_KEY_PREFIXES.roomName}${docId}`;

function createStore(getStorage: () => Storage) {
  return {
    get(key: string): string | null {
      try {
        return getStorage().getItem(key);
      } catch {
        return null;
      }
    },
    set(key: string, value: string): void {
      try {
        getStorage().setItem(key, value);
      } catch {
        // 保存できなくても動作は続ける
      }
    },
    remove(key: string): void {
      try {
        getStorage().removeItem(key);
      } catch {
        // 消せなくても動作は続ける
      }
    },
    /** JSON として読む。ない・壊れているときは null */
    getJSON<T>(key: string): T | null {
      const raw = this.get(key);
      if (!raw) return null;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return null;
      }
    },
    setJSON(key: string, value: unknown): void {
      this.set(key, JSON.stringify(value));
    },
    /** 頭が prefix のキーをすべて消す */
    removeByPrefix(prefixes: readonly string[]): void {
      try {
        const storage = getStorage();
        for (let i = storage.length - 1; i >= 0; i--) {
          const key = storage.key(i);
          if (key && prefixes.some((prefix) => key.startsWith(prefix))) {
            storage.removeItem(key);
          }
        }
      } catch {
        // 消せなくても動作は続ける
      }
    },
  };
}

export const localStore = createStore(() => window.localStorage);
export const sessionStore = createStore(() => window.sessionStorage);

/** 'true' / 'false' で保存した値を読む。それ以外（未保存を含む）は defaultValue */
export function readFlag(key: string, defaultValue: boolean): boolean {
  const raw = localStore.get(key);
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return defaultValue;
}
