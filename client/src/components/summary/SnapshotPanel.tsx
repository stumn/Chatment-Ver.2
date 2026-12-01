import React, { useState } from 'react';
import { GROUP_COLORS, GROUP_NAMES, type SnapshotItem } from './common';

/**
 * スナップショット（ある瞬間の仕切りの分布）
 * - 一覧：保存した時刻、手動／自動、メモ・理由、5グループの人数（100%の横棒）
 * - 管理者だけ：今の分布を保存するボタン
 */

interface Props {
  snapshots: SnapshotItem[];
  isAdmin: boolean;
  /** 保存する（管理者だけ）。失敗したときはエラーの文を返す */
  onSave: (note: string) => Promise<string | null>;
}

const timeOf = (iso: string) =>
  new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo' });

export const SnapshotPanel: React.FC<Props> = ({ snapshots, isAdmin, onSave }) => {
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const handleSave = async () => {
    setSaving(true);
    setMessage(null);
    const error = await onSave(note.trim());
    setSaving(false);
    if (error) setMessage({ ok: false, text: error });
    else {
      setMessage({ ok: true, text: '今の分布を保存しました。' });
      setNote('');
    }
  };

  return (
    <div className="snapshot-panel">
      {isAdmin && (
        <div className="snapshot-panel__save">
          <input
            type="text"
            value={note}
            maxLength={200}
            onChange={(e) => setNote(e.target.value)}
            placeholder="メモ（例：グループ作業の開始）"
            aria-label="スナップショットのメモ"
          />
          <button onClick={handleSave} disabled={saving}>{saving ? '保存中…' : '今の分布を保存'}</button>
        </div>
      )}
      {message && <p className={`snapshot-panel__message ${message.ok ? 'is-ok' : 'is-error'}`} role="status">{message.text}</p>}

      {snapshots.length === 0 ? (
        <p className="summary-empty">この期間のスナップショットはありません。</p>
      ) : (
        <ul className="snapshot-list">
          {[...snapshots].reverse().map((s) => (
            <li key={s._id} className="snapshot-item">
              <div className="snapshot-item__head">
                <span className="snapshot-item__time">{timeOf(s.createdAt)}</span>
                <span className={`snapshot-item__badge snapshot-item__badge--${s.source}`}>{s.source === 'manual' ? '手動' : '自動'}</span>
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
          ))}
        </ul>
      )}
    </div>
  );
};
