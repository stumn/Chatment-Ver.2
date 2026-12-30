import React, { useMemo } from 'react';
import { ShareTrendChart } from './ShareTrendChart';
import { ChartDownload } from './ChartDownload';
import { SnapshotEventList } from './SnapshotPanel';
import { GROUP_NAMES, NUM_BANDS, TRIGGER_LABELS, hhmm, markKindOf, type SnapshotItem, type SnapshotTrigger, type TimelineBin, type TimelineData } from './common';
import { trendFigure } from '../../export/figure/figure';
import { saveBlob } from '../../utils/saveBlob';

/**
 * 一定間隔のスナップショット（既定は1分ごと）
 * - サーバーが区切りの時刻ごとに保存した「その瞬間の仕切りの分布」を、5グループの割合の推移として表示する
 * - 記録のない時刻（参加者がいない・サーバーが止まっていた）は空けておき、時間軸が詰まらないようにする
 * - 自動保存の時刻（仕切りの分布が大きく変わった・投稿が多い・入室が多い）は、
 *   グラフに▼と点線で印を付け（きっかけごとに色分け）、下に一覧で目立たせる
 * - 管理者だけ：CSV でダウンロードできる（分析用。名前は含まない）
 */

interface Props {
  snapshots: SnapshotItem[];
  /** 自動・手動で保存したスナップショット（大きな変化の記録） */
  events: SnapshotItem[];
  /** 保存の間隔（ミリ秒） */
  intervalMs: number;
  isAdmin: boolean;
  /** CSV のファイル名に使う日付（YYYY-MM-DD） */
  day: string;
  /** 一定間隔の記録がないときの説明 */
  emptyChartText?: string;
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
  saveBlob(blob, `interval-snapshots-${day}.csv`);
}

export const IntervalSnapshotPanel: React.FC<Props> = ({ snapshots, events, intervalMs, isAdmin, day, emptyChartText = 'この日の一定間隔のスナップショットはありません。' }) => {
  const timeline = useMemo(() => toTimeline(snapshots, intervalMs), [snapshots, intervalMs]);

  // グラフの時間の範囲に入る記録だけに印を付ける（範囲の外は端に寄ってしまい、時刻を誤解させるため）
  const markers = useMemo(() => {
    if (!timeline?.range) return [];
    const { from, to } = timeline.range;
    return events
      .map((e) => ({ e, at: new Date(e.createdAt).getTime() }))
      .filter(({ at }) => at >= from - intervalMs && at <= to)
      .map(({ e, at }) => ({
        key: e._id,
        at,
        label: e.source === 'auto' ? e.reason || '分布が大きく変わりました' : `手動保存${e.note ? `：${e.note}` : ''}`,
        kind: markKindOf(e),
      }));
  }, [events, timeline, intervalMs]);

  // きっかけごとの件数（凡例に出す）
  const countByKind = (k: SnapshotTrigger) => events.filter((e) => markKindOf(e) === k).length;
  const legend = (
    <ul className="interval-snapshot__mark-legend">
      {(Object.keys(TRIGGER_LABELS) as SnapshotTrigger[]).map((k) => (
        <li key={k} className={`mark--${k}`}>
          <span className="mark-icon" aria-hidden="true">▼</span>
          {k === 'ratio' ? '仕切りの分布が大きく変わった' : k === 'posts' ? '投稿が多い' : '入室が多い'}（{countByKind(k)}件）
        </li>
      ))}
    </ul>
  );

  // 凡例は1か所だけ：グラフがあればグラフの上、なければ一覧の上
  const eventList = (withLegend: boolean) => (
    <div className="interval-snapshot__events">
      <h3 className="interval-snapshot__events-title">
        <span className="interval-snapshot__events-mark" aria-hidden="true">▼</span>
        自動で記録した時刻（{events.length}件）
      </h3>
      {withLegend && legend}
      <SnapshotEventList snapshots={events} emptyText="この期間に、自動で記録したものはありません。" />
    </div>
  );

  if (!timeline) {
    return (
      <>
        <p className="summary-empty">{emptyChartText}</p>
        {eventList(true)}
      </>
    );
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
      {legend}
      <ShareTrendChart data={timeline} variant="snapshot" markers={markers} />
      {isAdmin && (
        <ChartDownload
          name="一定間隔のスナップショット"
          period={day}
          build={(p, m) => trendFigure(timeline, markers.map(({ at, kind }) => ({ at, kind })), p, m)}
        />
      )}
      {eventList(false)}
    </div>
  );
};
