import React, { useEffect, useState } from 'react';
import { personalUrl } from '../utils/personalMode';

interface RoomItem {
  docId: string;
  title: string;
  status: 'open' | 'closed' | 'hidden';
}

/**
 * 1人用モードのヘッダーに置く「移動」メニュー。管理画面と、ほかのルームへ同じタブで移る。
 * 非表示（hidden）のルームは並べない（管理者としてでないと入れないため）。
 */
export const PersonalNav: React.FC<{ currentDocId: string }> = ({ currentDocId }) => {
  const [rooms, setRooms] = useState<RoomItem[]>([]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/rooms')
      .then((res) => (res.ok ? res.json() : []))
      .then((data: RoomItem[]) => {
        if (!cancelled && Array.isArray(data)) setRooms(data);
      })
      .catch(() => { /* 一覧が取れなくても、管理画面へは移れる */ });
    return () => { cancelled = true; };
  }, []);

  const others = rooms.filter((r) => r.status !== 'hidden' && r.docId !== currentDocId);

  const handleChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const target = e.target.value;
    if (!target) return;
    window.location.href = personalUrl(target);
  };

  return (
    <select
      value=""
      onChange={handleChange}
      title="ほかの画面へ移動"
      aria-label="ほかの画面へ移動"
      style={{
        height: '28px',
        maxWidth: '200px',
        padding: '0 6px',
        borderRadius: 'var(--radius-sm)',
        border: '1px solid var(--border-medium)',
        background: 'var(--bg-secondary)',
        color: 'var(--text-primary)',
        fontSize: 'var(--font-size-xs)',
        cursor: 'pointer',
      }}
    >
      <option value="">移動…</option>
      <option value="admin">管理画面</option>
      {others.length > 0 && (
        <optgroup label="ルーム">
          {others.map((r) => (
            <option key={r.docId} value={r.docId}>
              {r.title || r.docId}{r.status === 'closed' ? '（終了）' : ''}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
};
