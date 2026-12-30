import { useLayoutEffect, useRef, useState } from 'react';

/** 5グループの名前と色（色は summary.css の変数。ライト／ダークで切り替わる） */
export const GROUP_KEYS = ['chat-only', 'chat-more', 'half', 'doc-more', 'doc-only'] as const;
export const GROUP_NAMES = ['チャットだけ', 'チャット多め', '半々', 'ドキュメント多め', 'ドキュメントだけ'];
export const GROUP_COLORS = [
  'var(--sum-chat-only)',
  'var(--sum-chat-more)',
  'var(--sum-half)',
  'var(--sum-doc-more)',
  'var(--sum-doc-only)',
];
export const GROUP_COLOR_BY_KEY: Record<string, string> = Object.fromEntries(GROUP_KEYS.map((k, i) => [k, GROUP_COLORS[i]]));

export const NUM_BANDS = 20; // サーバー（summary.js）の NUM_BANDS と同じにする

/** 'YYYY-MM-DD' → '11/29' */
export const shortDate = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

/** 時刻（ミリ秒）→ 日本時間の「10:05」 */
export function hhmm(ms: number): string {
  return new Date(ms).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo' });
}

/** 帯の番号 → 「チャット 94〜100%」のような説明（上端=チャット100%） */
export function bandLabel(band: number): string {
  const hi = Math.round((1 - band / NUM_BANDS) * 100);
  const lo = Math.round((1 - (band + 1) / NUM_BANDS) * 100);
  return `チャット ${lo}〜${hi}%`;
}

/** 平均人数の表示（小数1桁。0.05未満は0） */
export function fmtPeople(v: number): string {
  return v < 0.05 ? '0' : v.toFixed(1);
}

/**
 * 親の幅を測る。最初の描画の前にその場で1回測り、その後の変化は ResizeObserver で追う。
 * 戻り値の ref を測りたい要素に付ける。
 */
export function useContainerWidth<T extends HTMLElement>(initial = 640) {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(initial);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.clientWidth > 0) setWidth(el.clientWidth);
    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0].contentRect.width);
      if (w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, width };
}

/** 時間軸の目盛り：ラベルどうしが minGapPx 以上離れるように、何本おきに出すかを決める */
export function timeTickIndexes(count: number, cellW: number, minGapPx = 52): number[] {
  const every = Math.max(1, Math.ceil(minGapPx / Math.max(cellW, 0.1)));
  const idx: number[] = [];
  for (let i = 0; i < count; i += every) idx.push(i);
  return idx;
}

/** 縦軸の目盛り（1・2・5 の倍数で、5本前後になるように） */
export function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const rough = max / 5;
  const pow = Math.pow(10, Math.floor(Math.log10(rough)));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= rough) ?? pow * 10);
  const top = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(Math.round(v));
  return ticks;
}

// ─── サーバーから受け取るデータの形 ───

export interface TimelineBin {
  start: number;
  bands: number[];
  groups: number[];
  unknown: number;
  mobile: number;
  /** 一定間隔のスナップショットのとき：その瞬間の接続数（タブの数） */
  connected?: number | null;
  /** 一定間隔のスナップショットのとき：その時刻の記録がない */
  missing?: boolean;
}

export interface PersonSegment {
  start: number;
  end: number;
  ratio: number | null;
  device: 'desktop' | 'mobile';
  group: number | null;
}

export interface PersonRow {
  name: string;
  group: number | 'mobile' | 'unknown';
  chatPosts: number;
  docPosts: number;
  segments: PersonSegment[];
}

export interface TimelineData {
  period: string;
  range: { from: number; to: number } | null;
  binMs: number;
  bins: TimelineBin[];
  people?: PersonRow[];
}

export interface SnapshotItem {
  _id: string;
  createdAt: string;
  source: 'manual' | 'auto' | 'interval';
  note: string;
  reason: string;
  bands: number[];
  groups: number[];
  total: number;
  change: number | null;
  /** その瞬間の接続数（タブの数）と、そのうちスマホ表示の数（2026-12 より前の記録には無い） */
  connected?: number | null;
  mobile?: number | null;
  /** 自動のとき：何で保存したか（無い記録は ratio として扱う） */
  trigger?: SnapshotTrigger;
  /** posts / logins のとき：直近の件数・ふだんの窓あたりの平均・しきい値 */
  metrics?: { count: number; baseline: number; threshold: number } | null;
}

/** 自動保存のきっかけ */
export type SnapshotTrigger = 'ratio' | 'posts' | 'logins';

export const TRIGGER_LABELS: Record<SnapshotTrigger, string> = {
  ratio: '仕切りの分布',
  posts: '投稿',
  logins: '入室',
};

/** 印の種類（自動はきっかけ、手動は manual） */
export function markKindOf(s: SnapshotItem): SnapshotTrigger | 'manual' {
  return s.source === 'auto' ? s.trigger ?? 'ratio' : 'manual';
}
