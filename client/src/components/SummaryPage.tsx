import React, { useCallback, useEffect, useState } from 'react';
import '../../styles/summary.css';
import { BarChart, type BarCategory } from './summary/BarChart';

/**
 * ルームのサマリー画面（/?view=summary#<docId>）
 * - サーバーで集計した人数・件数だけを表示する（個人名は受け取らない）。
 * - 次回以降のグラフ（ヒートマップ、推移など）は、下の sections に足していける作り。
 */

interface SummaryGroup {
  key: string;
  label: [string, string];
  rule: string;
  people: number;
  chatPosts: number;
  docPosts: number;
}

interface SummaryData {
  title: string;
  period: string;
  days: string[];
  groups: SummaryGroup[];
  notes: {
    totalPeople: number;
    unknownPeople: number;
    mobilePeople: number;
    unknownPosts: { chat: number; doc: number };
    mobilePosts: { chat: number; doc: number };
    includesDeletedPosts: boolean;
  };
  generatedAt: string;
}

/** グループごとの色（summary.css の変数。ライト／ダークで値が変わる） */
const GROUP_COLORS: Record<string, string> = {
  'chat-only': 'var(--sum-chat-only)',
  'chat-more': 'var(--sum-chat-more)',
  half: 'var(--sum-half)',
  'doc-more': 'var(--sum-doc-more)',
  'doc-only': 'var(--sum-doc-only)',
};

/** 'YYYY-MM-DD' → '11/29' */
const shortDate = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

export const SummaryPage: React.FC<{ docId: string; isAdmin: boolean }> = ({ docId, isAdmin }) => {
  const [period, setPeriod] = useState<string>('all');
  const [data, setData] = useState<SummaryData | null>(null);
  const [days, setDays] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // ルーム画面と同じテーマ（ライト／ダーク）を使う
  useEffect(() => {
    try {
      const theme = localStorage.getItem('chatment-theme') === 'dark' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', theme);
    } catch { /* 読めなくてもライトで表示する */ }
  }, []);

  const load = useCallback(async (p: string) => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ day: p });
      if (isAdmin) params.set('admin', 'true');
      const res = await fetch(`/api/rooms/${encodeURIComponent(docId)}/summary?${params}`);
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        if (res.status === 404) throw new Error('指定されたルームが見つかりません。');
        throw new Error(body?.error || 'サマリーの取得に失敗しました。');
      }
      const json = (await res.json()) as SummaryData;
      setData(json);
      setDays(json.days);
      setError(null);
    } catch (e: any) {
      setError(e.message || 'エラーが発生しました。');
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [docId, isAdmin]);

  useEffect(() => { void load(period); }, [load, period]);

  if (error) {
    return (
      <div className="summary-page">
        <div className="summary-container">
          <div className="summary-message">
            <h1>サマリーを表示できません</h1>
            <p>{error}</p>
          </div>
        </div>
      </div>
    );
  }

  const categories: BarCategory[] = (data?.groups ?? []).map((g) => ({ key: g.key, label: g.label }));
  const n = data?.notes;

  return (
    <div className="summary-page">
      <div className="summary-container">
        <header className="summary-header">
          <div>
            <p className="summary-eyebrow">ルームのサマリー</p>
            <h1 className="summary-title">{data?.title || 'タイトルなし'}</h1>
            <p className="summary-lead">集計した人数と件数だけを表示しています。個人名は表示しません。</p>
          </div>
          <button className="summary-refresh" onClick={() => void load(period)} disabled={loading}>
            {loading ? '読み込み中…' : '最新にする'}
          </button>
        </header>

        {/* 期間の選択（グラフの上に1列で） */}
        <div className="summary-filter" role="group" aria-label="期間">
          <button aria-pressed={period === 'all'} className={period === 'all' ? 'is-active' : ''} onClick={() => setPeriod('all')}>
            全期間
          </button>
          {days.map((d, i) => (
            <button key={d} aria-pressed={period === d} className={period === d ? 'is-active' : ''} onClick={() => setPeriod(d)}>
              {i + 1}日目<span className="summary-filter__date">（{shortDate(d)}）</span>
            </button>
          ))}
        </div>

        {data && n && (
          <div className={`summary-sections ${loading ? 'is-loading' : ''}`}>
            {/* グラフ1 */}
            <section className="summary-card">
              <h2>参加者の画面の比率</h2>
              <p className="summary-card__sub">期間中に、いちばん長く使った画面の配分で分けた人数</p>
              <BarChart
                categories={categories}
                series={[{ key: 'people', name: '人数', values: data.groups.map((g) => g.people) }]}
                categoryColors={data.groups.map((g) => GROUP_COLORS[g.key])}
                unit="人"
                ariaLabel="参加者の画面の比率ごとの人数"
              />
              <ul className="summary-notes">
                <li>
                  グループの基準：{data.groups.map((g) => `${g.label.join('')}＝${g.rule}`).join('、')}。
                  期間中にいちばん長くいたグループに入れています（同じ長さのときは半々に近いほう）。
                </li>
                <li>比率が分からない人：{n.unknownPeople}人（5グループには含めていません）</li>
                <li>スマホ：{n.mobilePeople}人（5グループには含めていません）</li>
                <li>期間中の参加者：合計{n.totalPeople}人</li>
              </ul>
            </section>

            {/* グラフ2 */}
            <section className="summary-card">
              <h2>グループごとの投稿の出どころ</h2>
              <p className="summary-card__sub">投稿した人のグループごとに、チャットとドキュメントのどちらから書いたかを数えた件数</p>
              <BarChart
                categories={categories}
                series={[
                  { key: 'chat', name: 'チャットから書いた投稿', color: 'var(--sum-series-chat)', values: data.groups.map((g) => g.chatPosts) },
                  { key: 'doc', name: 'ドキュメントから書いた投稿', color: 'var(--sum-series-doc)', values: data.groups.map((g) => g.docPosts) },
                ]}
                unit="件"
                ariaLabel="グループごとの、チャットから書いた投稿とドキュメントから書いた投稿の件数"
              />
              <ul className="summary-notes">
                <li>削除された投稿を含みます。</li>
                <li>グループは、投稿した人の画面の比率（グラフ1と同じ分け方）で決めています。</li>
                <li>比率が分からない人の投稿：チャット{n.unknownPosts.chat}件、ドキュメント{n.unknownPosts.doc}件（グラフには含めていません）</li>
                <li>スマホの人の投稿：チャット{n.mobilePosts.chat}件、ドキュメント{n.mobilePosts.doc}件（グラフには含めていません）</li>
              </ul>
            </section>
          </div>
        )}

        {data && (
          <p className="summary-footer">
            集計した時刻：{new Date(data.generatedAt).toLocaleString('ja-JP')}
          </p>
        )}
      </div>
    </div>
  );
};
