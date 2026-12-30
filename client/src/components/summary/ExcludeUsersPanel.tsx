import React, { useMemo, useState } from 'react';

/** 集計から除く人を選ぶ（管理者だけ）。例：教員や動作確認用の名前を外して集計し直す */
export const ExcludeUsersPanel: React.FC<{
  /** 表示中の期間にいた人の名前 */
  participants: string[];
  excluded: string[];
  onApply: (names: string[]) => void;
}> = ({ participants, excluded, onApply }) => {
  const [draft, setDraft] = useState<string[]>(excluded);
  const [query, setQuery] = useState('');

  // 期間を変えて一覧にいなくなった人も、除いたままなら外せるように残す
  const names = useMemo(
    () => [...new Set([...participants, ...excluded])].sort((a, b) => a.localeCompare(b, 'ja')),
    [participants, excluded]
  );
  const shown = names.filter((n) => n.toLowerCase().includes(query.trim().toLowerCase()));
  const changed = draft.length !== excluded.length || draft.some((n) => !excluded.includes(n));

  return (
    <details className="summary-exclude">
      <summary>
        集計から除く人を選ぶ
        {excluded.length > 0 && <strong>（{excluded.length}人を除いて集計中）</strong>}
      </summary>
      <p>チェックした人を、人数・投稿・時間の流れのすべてから除きます。この画面を閉じると、選択は消えます。</p>
      {names.length > 10 && (
        <input type="search" placeholder="名前で絞り込む" aria-label="名前で絞り込む" value={query} onChange={(e) => setQuery(e.target.value)} />
      )}
      <ul>
        {shown.map((name) => (
          <li key={name}>
            <label>
              <input
                type="checkbox"
                checked={draft.includes(name)}
                onChange={(e) => setDraft(e.target.checked ? [...draft, name] : draft.filter((n) => n !== name))}
              />
              {name}
            </label>
          </li>
        ))}
        {shown.length === 0 && <li>該当する人はいません。</li>}
      </ul>
      <div className="summary-exclude__actions">
        <button type="button" disabled={!changed} onClick={() => onApply(draft)}>{draft.length}人を除いて集計</button>
        <button type="button" disabled={draft.length === 0 && excluded.length === 0} onClick={() => { setDraft([]); onApply([]); }}>すべて戻す</button>
      </div>
    </details>
  );
};
