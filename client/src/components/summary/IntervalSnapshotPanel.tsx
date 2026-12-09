import React, { useMemo } from 'react';
import { ShareTrendChart } from './ShareTrendChart';
import { GROUP_NAMES, NUM_BANDS, hhmm, type SnapshotItem, type TimelineBin, type TimelineData } from './common';

/**
 * 一定間隔のスナップショット（既定は1分ごと）
 * - サーバーが区切りの時刻ごとに保存した「その瞬間の仕切りの分布」を、5グループの割合の推移として表示する
 * - 記録のない時刻（参加者がいない・サーバーが止まっていた）は空けておき、時間軸が詰まらないようにする
 * - 管理者だけ：CSV でダウンロードできる（分析用。名前は含まない）
 */

interface Props {
  snapshots: SnapshotItem[];
  /** 保存の間隔（ミリ秒） */
  intervalMs: number;
  isAdmin: boolean;
  /** CSV のファイル名に使う日付（YYYY-MM-DD） */
  day: string;
}

/** 記録を、間隔ごとの区切りに並べ直す（記録のない区切りは missing） */
function toTimeline(snapshots: SnapshotItem[], intervalMs: number): TimelineData | null {
  if (snapshots.length === 0 || intervalMs <= 0) return null;
  const slotOf = (iso: string) => Math.round(new Date(iso).getTime() / intervalMs) * intervalMs;
  const bySlot = new Map<number, SnapshotItem>();
  for (const s of snapshots) bySlot.set(slotOf(s.createdAt), s);
  const slots = [...bySlot.keys()].sort((a, b) => a - b);
  const from = slots[0];
  const to = slots[slots.length - 1];
  const bins: TimelineBin[] = [];
  for (let t = from; t <= to; t += intervalMs) {
    const s = bySlot.get(t);
    bins.push(s
      ? {
        start: t,
        bands: s.bands,
        groups: s.groups,
        unknown: 0,
        mobile: s.mobile ?? 0,
        connected: s.connected ?? null,
      }
      : { start: t, bands: new Array(NUM_BANDS).fill(0), groups: [0, 0, 0, 0, 0], unknown: 0, mobile: 0, missing: true });
  }
  return { period: '', range: { from, to: to + intervalMs }, binMs: intervalMs, bins };
}

/** 日本時間の「2026-12-09 10:05:00」 */
function jstDateTime(iso: string): string {
  return new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Tokyo' });
}

function downloadCsv(snapshots: SnapshotItem[], day: string) {
  const bandCount = Math.max(0, ...snapshots.map((s) => s.bands.length));
  const header = [
    'time_jst',
    'time_utc',
    'desktop_total',
    'connected',
    'mobile',
    ...GROUP_NAMES.map((_, i) => `group${i}`),
    ...Array.from({ length: bandCount }, (_, i) => `band${i}`),
  ];
  const rows = snapshots.map((s) => [
    jstDateTime(s.createdAt),
    new Date(s.createdAt).toISOString(),
    s.total,
    s.connected ?? '',
    s.mobile ?? '',
    ...GROUP_NAMES.map((_, i) => s.groups[i] ?? 0),
    ...Array.from({ length: bandCount }, (_, i) => s.bands[i] ?? 0),
  ]);
  // 1行目に列の説明（グループの名前）を付けず、列名だけにする（分析ツールで読みやすいように）
  const csv = [header, ...rows].map((r) => r.join(',')).join('\n');
  const blob = new Blob([csv + '\n'], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `interval-snapshots-${day}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export const IntervalSnapshotPanel: React.FC<Props> = ({ snapshots, intervalMs, isAdmin, day }) => {
  const timeline = useMemo(() => toTimeline(snapshots, intervalMs), [snapshots, intervalMs]);

  if (!timeline) {
    return <p className="summary-empty">この日の一定間隔のスナップショットはありません。</p>;
  }

  const minutes = intervalMs / 60000;
  const intervalLabel = Number.isInteger(minutes) ? `${minutes}分` : `${Math.round(intervalMs / 1000)}秒`;
  const missing = timeline.bins.filter((b) => b.missing).length;

  return (
    <div className="interval-snapshot">
      <div className="interval-snapshot__meta">
        <span>
          {intervalLabel}ごと・{snapshots.length}件（{hhmm(timeline.range!.from)}〜{hhmm(timeline.bins[timeline.bins.length - 1].start)}）
          {missing > 0 && `、記録のない時刻 ${missing}件`}
        </span>
        {isAdmin && (
          <button type="button" className="interval-snapshot__download" onClick={() => downloadCsv(snapshots, day)}>
            CSVをダウンロード
          </button>
        )}
      </div>
      <ShareTrendChart data={timeline} variant="snapshot" />
    </div>
  );
};
