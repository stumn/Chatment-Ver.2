import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  uint8ArrayToBase64,
  base64ToUint8Array,
  saveSnapshot,
  loadSnapshot,
  createAutoSave,
} from '../src/loro/local-storage';

const PREFIX = 'chatment-v2-snapshot-';

/** 決まった並びのバイト列（毎回同じ結果になるように） */
function bytesOf(length: number, seed = 1): Uint8Array {
  const out = new Uint8Array(length);
  let s = seed;
  for (let i = 0; i < length; i++) {
    s = (s * 16807) % 2147483647;
    out[i] = s & 0xff;
  }
  return out;
}

/** ブラウザの localStorage の代わり。合計の文字数が limit を超えると、ブラウザと同じ例外を出す */
class FakeStorage {
  private data = new Map<string, string>();
  constructor(private limit = Infinity) {}
  get length() { return this.data.size; }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  getItem(k: string) { return this.data.get(k) ?? null; }
  removeItem(k: string) { this.data.delete(k); }
  setItem(k: string, v: string) {
    let total = v.length;
    for (const [key, value] of this.data) if (key !== k) total += value.length;
    if (total > this.limit) throw new DOMException('quota', 'QuotaExceededError');
    this.data.set(k, v);
  }
  keys() { return [...this.data.keys()]; }
}

describe('Base64 への変換', () => {
  test('1バイトずつ変換していた以前と同じ結果になる（端の長さ・大きな文書）', () => {
    for (const length of [0, 1, 2, 3, 4, 0x8000 - 1, 0x8000, 0x8000 + 1, 450_000]) {
      const bytes = bytesOf(length, length + 1);
      expect(uint8ArrayToBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
    }
  });

  test('元に戻すと、同じバイト列になる', () => {
    const bytes = bytesOf(200_001, 9);
    expect(base64ToUint8Array(uint8ArrayToBase64(bytes))).toEqual(bytes);
  });
});

describe('ブラウザへの保存', () => {
  let storage: FakeStorage;
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('保存して、読み込める', () => {
    storage = new FakeStorage();
    vi.stubGlobal('localStorage', storage);
    const bytes = bytesOf(1000);
    expect(saveSnapshot('room-a', bytes)).toBe(true);
    expect(loadSnapshot('room-a')).toEqual(bytes);
  });

  test('保存領域がいっぱいなら、ほかのルームの写しだけを消して保存し直す', () => {
    storage = new FakeStorage(3000);
    vi.stubGlobal('localStorage', storage);
    storage.setItem(`${PREFIX}old-1`, 'x'.repeat(1000));
    storage.setItem(`${PREFIX}old-2`, 'x'.repeat(1000));
    storage.setItem('chatment-user-name', 'たろう'); // 写し以外は消さない

    expect(saveSnapshot('room-a', bytesOf(1500))).toBe(true); // Base64 で 2000文字
    expect(storage.keys().sort()).toEqual([`${PREFIX}room-a`, 'chatment-user-name'].sort());
    expect(loadSnapshot('room-a')).toEqual(bytesOf(1500));
  });

  test('消せる写しがなく、それでも入らなければ、あきらめて false を返す（例外は外に出さない）', () => {
    storage = new FakeStorage(100);
    vi.stubGlobal('localStorage', storage);
    expect(saveSnapshot('room-a', bytesOf(1500))).toBe(false);
    expect(storage.keys()).toEqual([]);
  });
});

describe('自動保存の間引き', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', new FakeStorage());
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test('続けて変更しても、最後の変更から待ってから1回だけ書き出す', () => {
    const save = createAutoSave('room-a', 500);
    const getBytes = vi.fn(() => bytesOf(10));
    for (let i = 0; i < 5; i++) {
      save(getBytes);
      vi.advanceTimersByTime(200);
    }
    expect(getBytes).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(getBytes).toHaveBeenCalledTimes(1);
    expect(loadSnapshot('room-a')).toEqual(bytesOf(10));
  });

  test('ブラウザの手が空くのを待ってから保存し、その前に変更があれば待ち直す', () => {
    const idle: Array<() => void> = [];
    const requestIdle = vi.fn((cb: () => void) => idle.push(cb));
    vi.stubGlobal('requestIdleCallback', requestIdle);
    vi.stubGlobal('cancelIdleCallback', vi.fn((h: number) => { idle[h - 1] = () => {}; }));
    const save = createAutoSave('room-a', 500);
    const getBytes = vi.fn(() => bytesOf(10));

    save(getBytes);
    vi.advanceTimersByTime(500);
    expect(requestIdle).toHaveBeenCalledTimes(1);
    expect(requestIdle.mock.calls[0][1]).toEqual({ timeout: 2000 });
    expect(getBytes).not.toHaveBeenCalled(); // まだ手が空いていない

    save(getBytes); // 手が空く前に、また変更があった
    vi.advanceTimersByTime(500);
    idle.forEach((cb) => cb());
    expect(getBytes).toHaveBeenCalledTimes(1);
  });
});
