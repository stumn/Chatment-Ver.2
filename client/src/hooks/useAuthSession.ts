import { useCallback, useState } from 'react';
import type { AuthorInfo } from '../types';
import { makeUserId } from '../utils/authorMatch';
import { clearLoginInfo } from '../loro/local-storage';
import { LOCAL_KEYS, SESSION_KEYS, localStore, sessionStore } from '../utils/storage';
import { isPersonalMode } from '../utils/personalMode';

const AGE_LABELS: Record<string, string> = {
  '10s': '10代', '20s': '20代', '30s': '30代', '40s': '40代', '50s': '50代', 'over60s': '60代以上',
};

/** ログイン前・ログアウト後に使う、その場かぎりの ID */
function createAnonymousUserId(): string {
  return `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

/** ログイン情報からハンドルネーム候補2件（本名と「年代＋属性」）を作る */
export function generateHandleNameOptions(name: string, attribute: string, age: string, uid: string): AuthorInfo[] {
  const label = AGE_LABELS[age] || age;
  return [
    { displayName: name, realName: name, userId: uid },
    { displayName: `${label}${attribute}`, realName: name, userId: uid },
  ];
}

/** 保存していた投稿者情報。userId は本名から作り直す（作り方が変わっても揃うように） */
function loadAuthorInfo(): AuthorInfo | null {
  const info = sessionStore.getJSON<AuthorInfo>(SESSION_KEYS.authorInfo);
  return info?.realName ? { ...info, userId: makeUserId(info.realName) } : info;
}

/** 最初の userId：ログイン済みなら本名から、まだなら保存していたもの、なければ新しく作る */
function loadUserId(): string {
  const author = sessionStore.getJSON<AuthorInfo>(SESSION_KEYS.authorInfo);
  if (author?.realName) {
    const stableId = makeUserId(author.realName);
    sessionStore.set(SESSION_KEYS.userId, stableId);
    return stableId;
  }
  const stored = sessionStore.get(SESSION_KEYS.userId);
  if (stored) return stored;
  const newId = createAnonymousUserId();
  sessionStore.set(SESSION_KEYS.userId, newId);
  return newId;
}

/**
 * 1人用モード（アドレスに ?personal=1。start-chatment.ps1 が付ける）のとき、
 * この端末に前回ログインした名前・属性・年代が残っていれば、ログイン画面を出さずにログインする。
 * ログイン画面で入力したときと同じ値を sessionStorage に書くので、そのあとの動きは手でログインしたときと同じ。
 */
export function restorePersonalLogin(): void {
  if (!isPersonalMode()) return;
  if (sessionStore.getJSON<AuthorInfo>(SESSION_KEYS.authorInfo)) return; // このタブでログイン済み
  const name = localStore.get(LOCAL_KEYS.userName);
  const attribute = localStore.get(LOCAL_KEYS.userAttribute);
  const age = localStore.get(LOCAL_KEYS.userAge);
  if (!name || !attribute || !age) return; // 初めてのとき：ログイン画面を出す
  const uid = makeUserId(name);
  const options = generateHandleNameOptions(name, attribute, age, uid);
  sessionStore.set(SESSION_KEYS.userId, uid);
  sessionStore.set(SESSION_KEYS.realName, name);
  sessionStore.setJSON(SESSION_KEYS.handleOptions, options);
  sessionStore.setJSON(SESSION_KEYS.authorInfo, options[0]); // デフォルトは本名（ログイン画面と同じ）
}

/**
 * このタブのログイン状態（本名・投稿者として表示する名前・ハンドルネーム候補・userId）。
 * タブを閉じるまで sessionStorage に残し、再読み込みしてもログインしたままにする。
 */
export function useAuthSession() {
  // 1人用モードの自動ログインは、下で sessionStorage を読むより先に済ませる（最初の表示のときだけ）
  useState(restorePersonalLogin);
  const [realName, setRealName] = useState<string | null>(() => sessionStore.get(SESSION_KEYS.realName) || null);
  const [currentAuthorInfo, setCurrentAuthorInfo] = useState<AuthorInfo | null>(loadAuthorInfo);
  const [handleNameOptions, setHandleNameOptions] = useState<AuthorInfo[]>(
    () => sessionStore.getJSON<AuthorInfo[]>(SESSION_KEYS.handleOptions) || [],
  );
  const [userId, setUserId] = useState(loadUserId);

  /** 投稿者として表示する名前を切り替える */
  const changeAuthorInfo = useCallback((info: AuthorInfo) => {
    setCurrentAuthorInfo(info);
    sessionStore.setJSON(SESSION_KEYS.authorInfo, info);
  }, []);

  /** ログイン画面で入力が済んだとき */
  const completeLogin = useCallback((name: string, attribute: string, age: string) => {
    setRealName(name);
    const uid = makeUserId(name);
    setUserId(uid);
    sessionStore.set(SESSION_KEYS.userId, uid);
    const options = generateHandleNameOptions(name, attribute, age, uid);
    setHandleNameOptions(options);
    setCurrentAuthorInfo(options[0]); // デフォルトは本名
    sessionStore.set(SESSION_KEYS.realName, name);
    sessionStore.setJSON(SESSION_KEYS.handleOptions, options);
    sessionStore.setJSON(SESSION_KEYS.authorInfo, options[0]);
  }, []);

  /** ログアウト：このタブのログイン状態を消す（forgetOnDevice なら端末の記憶も） */
  const logout = useCallback((forgetOnDevice: boolean) => {
    clearLoginInfo(forgetOnDevice);
    setRealName(null);
    setCurrentAuthorInfo(null);
    setHandleNameOptions([]);
    setUserId(createAnonymousUserId());
  }, []);

  return { realName, currentAuthorInfo, handleNameOptions, userId, changeAuthorInfo, completeLogin, logout };
}
