import { afterEach, describe, expect, test, vi } from 'vitest';
import { restorePersonalLogin } from '../src/hooks/useAuthSession';
import { makeUserId } from '../src/utils/authorMatch';

/** ブラウザの localStorage / sessionStorage の代わり */
class FakeStorage {
  private data = new Map<string, string>();
  get length() { return this.data.size; }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
}

/** 架空の参加者が前回ログインした状態の端末を用意する */
function setup(search: string, remembered = true) {
  const local = new FakeStorage();
  const session = new FakeStorage();
  if (remembered) {
    local.setItem('chatment-v2-username', 'テスト太郎');
    local.setItem('chatment-v2-user-attribute', '院生');
    local.setItem('chatment-v2-user-age', '20s');
  }
  vi.stubGlobal('window', { location: { search }, localStorage: local, sessionStorage: session });
  return { local, session };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('1人用モードの自動ログイン', () => {
  test('?personal=1 で、端末に名前が残っていれば、ログイン済みにする', () => {
    const { session } = setup('?personal=1');
    restorePersonalLogin();
    const uid = makeUserId('テスト太郎');
    expect(session.getItem('chatment-real-name')).toBe('テスト太郎');
    expect(session.getItem('chatment-user-id')).toBe(uid);
    expect(JSON.parse(session.getItem('chatment-author-info')!)).toEqual({ displayName: 'テスト太郎', realName: 'テスト太郎', userId: uid });
    const options = JSON.parse(session.getItem('chatment-handle-options')!);
    expect(options.map((o: { displayName: string }) => o.displayName)).toEqual(['テスト太郎', '20代院生']);
  });

  test('目印がなければ、今までどおり何もしない（ログイン画面が出る）', () => {
    const { session } = setup('');
    restorePersonalLogin();
    expect(session.length).toBe(0);
  });

  test('初めて（端末に名前がない）なら、何もしない', () => {
    const { session } = setup('?personal=1', false);
    restorePersonalLogin();
    expect(session.length).toBe(0);
  });

  test('このタブでログイン済みなら、上書きしない（表示名をハンドルネームに変えていても）', () => {
    const { session } = setup('?personal=1');
    const chosen = JSON.stringify({ displayName: '20代院生', realName: 'テスト太郎', userId: 'x' });
    session.setItem('chatment-author-info', chosen);
    restorePersonalLogin();
    expect(session.getItem('chatment-author-info')).toBe(chosen);
    expect(session.getItem('chatment-real-name')).toBeNull();
  });
});

describe('1人用モードの移動先のアドレス', () => {
  test('目印を付け、渡さなかった値（admin=true など）は引き継がない', async () => {
    const { personalUrl } = await import('../src/utils/personalMode');
    expect(personalUrl('admin')).toBe('/?personal=1#admin');
    expect(personalUrl('room-a')).toBe('/?personal=1#room-a');
    expect(personalUrl('room-a', { view: 'summary', admin: 'true' })).toBe('/?view=summary&admin=true&personal=1#room-a');
  });

  test('目印の有無を見分ける', async () => {
    const { isPersonalMode } = await import('../src/utils/personalMode');
    setup('?admin=true&personal=1');
    expect(isPersonalMode()).toBe(true);
    setup('?admin=true');
    expect(isPersonalMode()).toBe(false);
  });
});
