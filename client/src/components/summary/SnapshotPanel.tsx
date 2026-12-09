import React from 'react';
import { GROUP_COLORS, GROUP_NAMES, TRIGGER_LABELS, markKindOf, type SnapshotItem } from './common';

/**
 * 自動で保存した記録の一覧
 * - きっかけ（仕切りの分布が大きく変わった／投稿が多い／入室が多い）ごとに色を分ける
 * - 保存した時刻、理由、その瞬間の5グループの人数（100%の横棒）
 * - 以前に管理者が手動で保存した記録があれば、それも同じ一覧に「手動」として並べる
 */

interface Props {
  snapshots: SnapshotItem[];
  emptyText: string;
}

const timeOf = (iso: string) =>
  new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo' });

export const SnapshotEventList: React.FC<Props> = ({ snapshots, emptyText }) => {
  if (snapshots.length === 0) return <p className="summary-empty">{emptyText}</p>;
  return (
    <ul className="snapshot-list">
      {[...snapshots].reverse().map((s) => {
        const kind = markKindOf(s);
        return (
        <li key={s._id} className={`snapshot-item snapshot-item--${s.source} mark--${kind}`}>
          <div className="snapshot-item__head">
            <span className="snapshot-item__time">{timeOf(s.createdAt)}</span>
            <span className={`snapshot-item__badge snapshot-item__badge--${s.source}`}>{kind === 'manual' ? '手動' : TRIGGER_LABELS[kind]}</span>
            <span className="snapshot-item__text">{s.source === 'manual' ? (s.note || 'メモなし') : s.reason}</span>
            <span className="snapshot-item__total">{s.total}人</span>
          </div>
          {/* 5グループの割合（100%の横棒） */}
          <div className="snapshot-item__bar" role="img" aria-label={GROUP_NAMES.map((n, i) => `${n}${s.groups[i] ?? 0}人`).join('、')}>
            {s.groups.map((g, i) =>
              g > 0 ? (
                <span key={i} style={{ flexGrow: g, background: GROUP_COLORS[i] }} title={`${GROUP_NAMES[i]}：${g}人`} />
              ) : null
            )}
          </div>
          <div className="snapshot-item__counts">
            {GROUP_NAMES.map((n, i) => (
              <span key={n}>
                <span className="bar-chart__swatch" style={{ background: GROUP_COLORS[i] }} aria-hidden="true" />
                {n} {s.groups[i] ?? 0}
              </span>
            ))}
          </div>
        </li>
        );
      })}
    </ul>
  );
};
