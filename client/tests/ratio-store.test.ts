/**
 * ほかの参加者の仕切りの位置（liveRatios）：
 * 止まっている人は帯の丸へ、動かしている人は専用の丸へ分け、動きは届いた位置のあいだを補う。
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { INTERP_DELAY_MS, LiveRatioStore, MOVER_HOLD_MS, SEND_INTERVAL_MS } from '../src/loro/ratio-store';

function makeStore() {
  let now = 1000;
  const store = new LiveRatioStore(() => now);
  let notified = 0;
  store.subscribe(() => notified++);
  return {
    store,
    advance: (ms: number) => { now += ms; },
    now: () => now,
    notified: () => notified,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('LiveRatioStore', () => {
  test('一覧から自分を外し、止まっている人として持つ', () => {
    const { store } = makeStore();
    store.replace([
      { id: 'me', k: 1, ratio: 0.5, docId: 'd' },
      { id: 'a', k: 2, ratio: 0.2, docId: 'd' },
      { id: 'b', k: 3, ratio: 0.8, docId: 'd' },
    ], 'me');
    expect(store.getSnapshot()).toEqual({ settled: [0.2, 0.8], movers: [] });
    // 自分の番号の差分は無視する
    store.applyDelta({ s: [1, 9000] });
    expect(store.getSnapshot().settled).toEqual([0.2, 0.8]);
  });

  test('あとから自分の番号が届いたら、一覧から自分を外す', () => {
    const { store } = makeStore();
    store.applyDelta({ s: [5, 3000, 6, 4000] });
    expect(store.getSnapshot().settled).toEqual([0.3, 0.4]);
    store.setMyKey(5);
    expect(store.getSnapshot().settled).toEqual([0.4]);
  });

  test('新しく来た人は止まっている人、動いた人は動いている人になり、1秒止まると戻る', () => {
    vi.useFakeTimers();
    const { store, advance, notified } = makeStore();
    store.applyDelta({ s: [2, 2000] });
    expect(store.getSnapshot()).toEqual({ settled: [0.2], movers: [] });

    store.applyDelta({ s: [2, 2100] });
    expect(store.getSnapshot()).toEqual({ settled: [], movers: [2] });

    // 動き続けている間は、React に知らせない（顔ぶれが変わらないので）
    const before = notified();
    for (let i = 0; i < 10; i++) {
      advance(SEND_INTERVAL_MS);
      store.applyDelta({ s: [2, 2100 + i * 10] });
    }
    expect(notified()).toBe(before);

    advance(MOVER_HOLD_MS - 1);
    store.sweep();
    expect(store.getSnapshot().movers).toEqual([2]);
    advance(1);
    store.sweep();
    expect(store.getSnapshot()).toEqual({ settled: [0.219], movers: [] });
  });

  test('届いた位置のあいだを直線で補い、先回りはしない', () => {
    const { store, advance, now } = makeStore();
    store.applyDelta({ s: [2, 2000] });
    const t0 = now();
    store.applyDelta({ s: [2, 3000] });
    // 動き始め：直前の位置（0.2）から SEND_INTERVAL_MS かけて 0.3 へ
    expect(store.positionAt(2, t0 - SEND_INTERVAL_MS)).toBeCloseTo(0.2);
    expect(store.positionAt(2, t0 - SEND_INTERVAL_MS / 2)).toBeCloseTo(0.25);
    expect(store.positionAt(2, t0)).toBeCloseTo(0.3);
    advance(SEND_INTERVAL_MS);
    store.applyDelta({ s: [2, 5000] });
    expect(store.positionAt(2, t0 + SEND_INTERVAL_MS / 2)).toBeCloseTo(0.4);
    // 最後に届いた位置より先は、そこで止まる
    expect(store.positionAt(2, now() + 500)).toBeCloseTo(0.5);
    // 画面は INTERP_DELAY_MS だけ過去を出すので、届いた直後でも途中の位置になる
    expect(store.positionAt(2, now() - INTERP_DELAY_MS)).toBeCloseTo(0.2);
  });

  test('しばらく止まってから動き出したら、止まっていた位置から動き出す（間を引き伸ばさない）', () => {
    const { store, advance, now } = makeStore();
    store.applyDelta({ s: [2, 2000] });
    store.applyDelta({ s: [2, 3000] });
    advance(500); // 0.5秒止まる
    const t1 = now();
    store.applyDelta({ s: [2, 4000] });
    // 止まっていたあいだは 0.3 のまま
    expect(store.positionAt(2, t1 - 300)).toBeCloseTo(0.3);
    expect(store.positionAt(2, t1 - SEND_INTERVAL_MS)).toBeCloseTo(0.3);
    expect(store.positionAt(2, t1 - SEND_INTERVAL_MS / 2)).toBeCloseTo(0.35);
    expect(store.positionAt(2, t1)).toBeCloseTo(0.4);
  });

  test('いなくなった人は消え、全員分の一覧が届いたら置き換わる', () => {
    const { store } = makeStore();
    store.applyDelta({ s: [2, 2000, 3, 3000] });
    store.applyDelta({ s: [3, 3100] });
    expect(store.getSnapshot()).toEqual({ settled: [0.2], movers: [3] });
    store.applyDelta({ s: [], x: [3] });
    expect(store.getSnapshot()).toEqual({ settled: [0.2], movers: [] });
    expect(store.positionAt(3, 0)).toBeNull();
    store.replace([{ id: 'c', k: 9, ratio: 0.9, docId: 'd' }]);
    expect(store.getSnapshot()).toEqual({ settled: [0.9], movers: [] });
  });
});
