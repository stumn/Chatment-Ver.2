import type { RatioEntry } from '../types';

/**
 * ほかの参加者の仕切りの位置を覚えておき、「今動かしている人」の動きを再現するための入れ物。
 *
 * サーバーは、入室したときに全員分の一覧（ratioChange）を送り、その後は 0.05秒ごと（毎秒20回）に
 * 変わった人の分だけ（ratioDelta）を送る。ここでは：
 * - 止まっている人：位置だけを覚え、画面では今までどおり帯ごとの丸にまとめる
 * - 動かしている人：届いた位置を時刻つきで並べておき、画面では毎コマ（毎秒60コマ）
 *   そのあいだを直線で補った位置に、専用の丸を出す（ほんの少しの動きもそのまま見える）
 * - 最後に動いてから MOVER_HOLD_MS たったら、止まった人として帯の丸に戻す
 *
 * 毎秒20回届くたびに React の画面全体を描き直すと重いので、React に知らせるのは
 * 「動いている人の顔ぶれ」か「止まっている人の位置」が変わったときだけにする。
 * 動いている人の丸の位置は、画面側が requestAnimationFrame で positionAt() を読んで直接動かす。
 */

/** サーバーと同じ。位置は 1万分の1 刻みの整数で届く */
export const RATIO_SCALE = 10000;
/** サーバーが配る間隔（server/socket-handlers.js の EMIT_INTERVAL_MS と同じ） */
export const SEND_INTERVAL_MS = 50;
/**
 * 補った位置を出すときの遅らせ幅。届いた位置の「2つ分」だけ過去を表示すると、
 * 通信が少し揺れても、次の位置が届く前に表示が追いつくことがほぼない（カクつかない）。
 * そのぶん実際の動きより約0.1秒遅れて見えるが、0.1秒は人が「すぐ」と感じる範囲に収まる。
 */
export const INTERP_DELAY_MS = 2 * SEND_INTERVAL_MS;
/** 最後に動いてからこの時間がたったら、動いている人の丸を帯の丸に戻す */
export const MOVER_HOLD_MS = 1000;
/** 届く間隔がこれより空いたら、そのあいだは止まっていたものとして扱う */
const PAUSE_GAP_MS = 3 * SEND_INTERVAL_MS;
/** 補うのに使う、過去の位置を残しておく長さ */
const TRACK_KEEP_MS = 1000;

/** サーバーから届く差分 */
export interface RatioDelta {
  /** [番号, 位置, 番号, 位置, …]（動いた人・新しく来た人。位置は 1万分の1 刻みの整数） */
  s?: number[];
  /** いなくなった人の番号 */
  x?: number[];
}

export interface FullRatioEntry extends RatioEntry {
  /** 配信で使う番号 */
  k?: number;
}

export interface LiveRatioSnapshot {
  /** 止まっている人の位置（帯の丸にまとめる） */
  settled: number[];
  /** 動かしている人の番号（専用の丸を出す） */
  movers: number[];
}

interface Sample {
  t: number;
  v: number;
}

const EMPTY: LiveRatioSnapshot = { settled: [], movers: [] };

export class LiveRatioStore {
  /** 番号 -> 最新の位置（0〜1） */
  private readonly positions = new Map<number, number>();
  /** 動かしている人：番号 -> 届いた位置（時刻つき、古い順） */
  private readonly tracks = new Map<number, Sample[]>();
  /** 動かしている人：番号 -> 最後に動いた時刻 */
  private readonly lastMoveAt = new Map<number, number>();
  private myKey: number | null = null;
  private readonly listeners = new Set<() => void>();
  private snapshot: LiveRatioSnapshot = EMPTY;
  private sweepTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly now: () => number = () => performance.now()) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): LiveRatioSnapshot => this.snapshot;

  /** 全員分の一覧で置き換える。自分（mySocketId）は外す */
  replace(entries: FullRatioEntry[], mySocketId?: string | null): void {
    this.positions.clear();
    this.tracks.clear();
    this.lastMoveAt.clear();
    for (const { id, k, ratio } of Array.isArray(entries) ? entries : []) {
      if (typeof k !== 'number' || typeof ratio !== 'number') continue;
      if (mySocketId && id === mySocketId) {
        this.myKey = k;
        continue;
      }
      if (k === this.myKey) continue;
      this.positions.set(k, clamp01(ratio));
    }
    this.publish();
  }

  /** 自分の番号を覚える（自分の丸は手元の位置で描くので、届いた一覧からは外す） */
  setMyKey(key: number): void {
    if (typeof key !== 'number') return;
    this.myKey = key;
    if (this.forget(key)) this.publish();
  }

  /** 差分を重ねる */
  applyDelta(delta: RatioDelta): void {
    const now = this.now();
    let changed = false;
    for (const key of delta?.x ?? []) {
      if (this.forget(key)) changed = true;
    }
    const s = delta?.s ?? [];
    for (let i = 0; i + 1 < s.length; i += 2) {
      const key = s[i];
      const raw = s[i + 1];
      if (key === this.myKey || typeof key !== 'number' || typeof raw !== 'number') continue;
      const v = clamp01(raw / RATIO_SCALE);
      const prev = this.positions.get(key);
      this.positions.set(key, v);
      if (prev === undefined) {
        // 新しく来た人：止まっている人として帯の丸に入れる
        changed = true;
        continue;
      }
      if (prev === v) continue;
      let track = this.tracks.get(key);
      if (!track) {
        // 動き始めた：ここまで止まっていた位置から動き出すように、直前の位置を置いておく
        track = [];
        this.tracks.set(key, track);
        changed = true;
      }
      const last = track[track.length - 1];
      if (!last || now - last.t > PAUSE_GAP_MS) {
        // しばらく止まっていた：そのあいだは前の位置にいたことにする
        track.push({ t: now - SEND_INTERVAL_MS, v: last ? last.v : prev });
      }
      track.push({ t: now, v });
      trimTrack(track, now);
      this.lastMoveAt.set(key, now);
    }
    if (changed) this.publish();
    this.scheduleSweep();
  }

  clear(): void {
    this.positions.clear();
    this.tracks.clear();
    this.lastMoveAt.clear();
    this.myKey = null;
    if (this.sweepTimer) {
      clearTimeout(this.sweepTimer);
      this.sweepTimer = null;
    }
    this.publish();
  }

  /**
   * time の時点での位置（動かしている人は、届いた位置のあいだを直線で補う）。
   * 先回りして予想はしない（最後に届いた位置で止まる）。知らない番号なら null。
   */
  positionAt(key: number, time: number): number | null {
    const track = this.tracks.get(key);
    if (!track || track.length === 0) return this.positions.get(key) ?? null;
    if (time <= track[0].t) return track[0].v;
    const last = track[track.length - 1];
    if (time >= last.t) return last.v;
    for (let i = track.length - 1; i > 0; i--) {
      const a = track[i - 1];
      if (time >= a.t) {
        const b = track[i];
        const span = b.t - a.t;
        return span > 0 ? a.v + ((b.v - a.v) * (time - a.t)) / span : b.v;
      }
    }
    return track[0].v;
  }

  /** 最新の位置（補わない） */
  latestOf(key: number): number | null {
    return this.positions.get(key) ?? null;
  }

  /** 止まってから MOVER_HOLD_MS たった人を、帯の丸に戻す */
  sweep(): void {
    const now = this.now();
    let changed = false;
    for (const [key, at] of this.lastMoveAt) {
      if (now - at >= MOVER_HOLD_MS) {
        this.lastMoveAt.delete(key);
        this.tracks.delete(key);
        changed = true;
      }
    }
    if (changed) this.publish();
  }

  private scheduleSweep(): void {
    if (this.sweepTimer || this.lastMoveAt.size === 0) return;
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = null;
      this.sweep();
      this.scheduleSweep();
    }, 100);
  }

  /** その人の記録を消す。消したら true */
  private forget(key: number): boolean {
    const had = this.positions.delete(key);
    this.tracks.delete(key);
    this.lastMoveAt.delete(key);
    return had;
  }

  private publish(): void {
    const settled: number[] = [];
    const movers: number[] = [];
    for (const [key, v] of this.positions) {
      if (this.tracks.has(key)) movers.push(key);
      else settled.push(v);
    }
    this.snapshot = settled.length === 0 && movers.length === 0 ? EMPTY : { settled, movers };
    for (const listener of this.listeners) listener();
  }
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function trimTrack(track: Sample[], now: number): void {
  let drop = 0;
  while (drop < track.length - 2 && now - track[drop + 1].t > TRACK_KEEP_MS) drop++;
  if (drop > 0) track.splice(0, drop);
}

/** 画面全体で1つ（接続も1つなので） */
export const liveRatios = new LiveRatioStore();
