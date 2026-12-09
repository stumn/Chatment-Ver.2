import React, { useCallback, useEffect, useRef, useState } from 'react';
import '../../styles/summary.css';
import { BarChart, type BarCategory } from './summary/BarChart';
import { Heatmap } from './summary/Heatmap';
import { ShareTrendChart } from './summary/ShareTrendChart';
import { PersonTimeline } from './summary/PersonTimeline';
import { SnapshotPanel } from './summary/SnapshotPanel';
import { IntervalSnapshotPanel } from './summary/IntervalSnapshotPanel';
import { GROUP_COLOR_BY_KEY, type SnapshotItem, type TimelineData } from './summary/common';
import { setDocumentTitle } from '../utils/documentTitle';
import { LOCAL_KEYS, localStore } from '../utils/storage';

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
  /** そのグループのうち、期間中に自分で仕切りを一度も動かさなかった人 */
  notMovedPeople: number;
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
    notMovedPeople: number;
    unknownPosts: { chat: number; doc: number };
    mobilePosts: { chat: number; doc: number };
    includesDeletedPosts: boolean;
  };
  generatedAt: string;
}


/** 'YYYY-MM-DD' → '11/29' */
const shortDate = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

/** 今日の日付（日本時間）を 'YYYY-MM-DD' で。サーバーの日付の区切り（日本時間）とそろえる */
const todayInJst = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

export const SummaryPage: React.FC<{ docId: string; isAdmin: boolean }> = ({ docId, isAdmin }) => {
  // URL の ?day=YYYY-MM-DD で、最初に開く期間を指定できる（日付つきのリンクを共有するため）
  const [period, setPeriod] = useState<string>(() => {
    const d = new URLSearchParams(window.location.search).get('day');
    return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : 'all';
  });
  const [data, setData] = useState<SummaryData | null>(null);
  const [days, setDays] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [timeline, setTimeline] = useState<TimelineData | null>(null);
  const [snapshots, setSnapshots] = useState<SnapshotItem[]>([]);
  const [intervalSnapshots, setIntervalSnapshots] = useState<{ snapshots: SnapshotItem[]; intervalMs: number } | null>(null);

  // ルーム画面と同じテーマ（ライト／ダーク）を使う
  useEffect(() => {
    try {
      const theme = localStore.get(LOCAL_KEYS.theme) === 'dark' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', theme);
    } catch { /* 読めなくてもライトで表示する */ }
  }, []);

  const load = useCallback(async (p: string) => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ day: p });
      if (isAdmin) params.set('admin', 'true');
      const base = `/api/rooms/${encodeURIComponent(docId)}/summary`;
      // 集計・時間の流れ（日を選んだときだけ）・スナップショット・一定間隔のスナップショット（日を選んだときだけ）を、同時に取りに行く
      const [res, tlRes, snapRes, intervalRes] = await Promise.all([
        fetch(`${base}?${params}`),
        p === 'all' ? Promise.resolve(null) : fetch(`${base}/timeline?${params}`),
        fetch(`${base}/snapshots?${params}`),
        p === 'all' ? Promise.resolve(null) : fetch(`${base}/snapshots?${params}&source=interval`),
      ]);
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        if (res.status === 404) throw new Error('指定されたルームが見つかりません。');
        throw new Error(body?.error || 'サマリーの取得に失敗しました。');
      }
      const json = (await res.json()) as SummaryData;
      setData(json);
      setDays(json.days);
      setTimeline(tlRes && tlRes.ok ? ((await tlRes.json()) as TimelineData) : null);
      setSnapshots(snapRes.ok ? ((await snapRes.json()).snapshots as SnapshotItem[]) : []);
      setIntervalSnapshots(intervalRes && intervalRes.ok
        ? ((await intervalRes.json()) as { snapshots: SnapshotItem[]; intervalMs: number })
        : null);
      setError(null);
    } catch (e: any) {
      setError(e.message || 'エラーが発生しました。');
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [docId, isAdmin]);

  useEffect(() => { void load(period); }, [load, period]);

  // 最初に開く期間を決める。
  // - 期間が1日しかない → その日
  // - 2日以上あり、その中に今日（日本時間）がある → 今日
  // - それ以外 → 全期間のまま
  // 最初の読み込みのときだけ行う（URL で日を指定したときや、あとで自分で「全期間」を押したときは、そのままにする）
  const autoPickedRef = useRef(false);
  useEffect(() => {
    if (autoPickedRef.current || days.length === 0) return;
    autoPickedRef.current = true;
    if (period !== 'all') return;
    if (days.length === 1) {
      setPeriod(days[0]);
      return;
    }
    const today = todayInJst();
    if (days.includes(today)) setPeriod(today);
  }, [days, period]);

  // タブ名：「ルーム名 サマリー - Chatment」（ルーム名がまだ無いときは「サマリー - Chatment」）
  useEffect(() => {
    setDocumentTitle(data?.title ? `${data.title} サマリー` : 'サマリー');
  }, [data?.title]);

  /** スナップショットを保存する（管理者だけ）。失敗したらエラーの文を返す */
  const saveSnapshot = useCallback(async (note: string): Promise<string | null> => {
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(docId)}/summary/snapshots?admin=true`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        return body?.error || '保存に失敗しました。';
      }
      await load(period);
      return null;
    } catch {
      return '保存に失敗しました。';
    }
  }, [docId, load, period]);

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

  const categories: BarCategory[] = (data?.groups ?? []).map((g) => ({ key: g.key, label: g.label, note: g.rule }));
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
          {days.map((d) => (
            <button key={d} aria-pressed={period === d} className={period === d ? 'is-active' : ''} onClick={() => setPeriod(d)}>
              {shortDate(d)}
            </button>
          ))}
        </div>

        {data && n && (
          <div className={`summary-sections ${loading ? 'is-loading' : ''}`}>
            {/* 参加者の画面の比率 */}
            <section className="summary-card">
              <h2>参加者の画面の比率</h2>
              <p className="summary-card__sub">期間中に、いちばん長く使った画面の配分で分けた人数</p>
              <BarChart
                categories={categories}
                series={[{ key: 'people', name: '人数', values: data.groups.map((g) => g.people) }]}
                categoryColors={data.groups.map((g) => GROUP_COLOR_BY_KEY[g.key])}
                unit="人"
                ariaLabel="参加者の画面の比率ごとの人数"
                showTable={isAdmin}
              />
              <ul className="summary-notes">
                <li>期間中にいちばん長くいたグループに入れています（同じ長さのときは半々に近いほう）。</li>
                <li>
                  そのうち、期間中に自分で仕切りを一度も動かさなかった人：{n.notMovedPeople}人
                  {n.notMovedPeople > 0 && (
                    <>
                      （{data.groups.filter((g) => g.notMovedPeople > 0).map((g) => `${g.label.join('')} ${g.notMovedPeople}人`).join('、')}）
                    </>
                  )}
                  。
                </li>
                <li>比率が分からない人：{n.unknownPeople}人（5グループには含めていません）</li>
                <li>スマホ：{n.mobilePeople}人（5グループには含めていません）</li>
                <li>期間中の参加者：合計{n.totalPeople}人</li>
              </ul>
            </section>

            {/* グループごとの投稿の出どころ */}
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
                showTable={isAdmin}
              />
              <ul className="summary-notes">
                <li>削除された投稿を含みます。</li>
                <li>比率が分からない人の投稿：チャット{n.unknownPosts.chat}件、ドキュメント{n.unknownPosts.doc}件（グラフには含めていません）</li>
                <li>スマホの人の投稿：チャット{n.mobilePosts.chat}件、ドキュメント{n.mobilePosts.doc}件（グラフには含めていません）</li>
              </ul>
            </section>

            {/* 時間の流れ（日を選んだときだけ） */}
            {period === 'all' ? (
              <section className="summary-card">
                <h2>時間の流れ</h2>
                <p className="summary-empty">上の日付を選ぶと、仕切り位置のヒートマップと、5グループの割合の推移を表示します。</p>
              </section>
            ) : timeline && timeline.range ? (
              <>
                <section className="summary-card">
                  <h2>仕切り位置のヒートマップ</h2>
                  <p className="summary-card__sub">
                    横が時刻、縦が仕切りの位置（20の帯）。色が濃いほど、その位置に多くの人がいました（{Math.round(timeline.binMs / 60000)}分ごとの平均人数）
                  </p>
                  <Heatmap data={timeline} />
                  <ul className="summary-notes">
                    <li>上ほどチャットの画面が広く、下ほどドキュメントの画面が広い状態です。</li>
                    <li>スマホの人と、比率が分からない時間は含めていません。</li>
                  </ul>
                </section>

                <section className="summary-card">
                  <h2>5グループの割合の推移</h2>
                  <p className="summary-card__sub">{Math.round(timeline.binMs / 60000)}分ごとに、比率が分かる参加者の中で各グループが占めた割合</p>
                  <ShareTrendChart data={timeline} />
                  <ul className="summary-notes">
                    <li>グループの分け方は「参加者の画面の比率」と同じです（その時間にいた位置で分けています）。</li>
                    <li>棒にマウスを乗せると、その時間の平均人数と、スマホ・比率不明の人数も見られます。</li>
                  </ul>
                </section>

                {isAdmin && timeline.people && (
                  <section className="summary-card">
                    <h2>個人の推移（管理者のみ）</h2>
                    <p className="summary-card__sub">1人1行。時間ごとに、どのグループの画面配分だったかを色で表しています</p>
                    <p className="summary-warning">ログイン名が表示されます。このページのURL（admin=true 付き）は、参加者に共有しないでください。</p>
                    <PersonTimeline data={timeline} />
                    <ul className="summary-notes">
                      <li>斜線＝スマホ、薄い灰色＝比率が分からない時間です。</li>
                    </ul>
                  </section>
                )}
              </>
            ) : (
              <section className="summary-card">
                <h2>時間の流れ</h2>
                <p className="summary-empty">この日は、時間の流れを表示できる記録がありません。</p>
              </section>
            )}

            {/* 一定間隔のスナップショット（日を選んだときだけ） */}
            <section className="summary-card">
              <h2>一定間隔のスナップショット</h2>
              <p className="summary-card__sub">
                分布が変わったかどうかに関係なく、決まった間隔で保存した「その瞬間の仕切りの分布」です（参加者の画面に出ている丸と同じもの）
              </p>
              {period === 'all' ? (
                <p className="summary-empty">上の日付を選ぶと表示します。</p>
              ) : intervalSnapshots ? (
                <IntervalSnapshotPanel
                  snapshots={intervalSnapshots.snapshots}
                  intervalMs={intervalSnapshots.intervalMs}
                  isAdmin={isAdmin}
                  day={period}
                />
              ) : (
                <p className="summary-empty">読み込めませんでした。</p>
              )}
              <ul className="summary-notes">
                <li>棒1本が1回の保存です。棒にマウスを乗せると、その瞬間の人数と接続数（タブの数。スマホ・管理者を含む）が見られます。</li>
                <li>上の「5グループの割合の推移」は操作ログから作った区切りごとの平均、こちらはサーバーが保存したその瞬間の値です。</li>
                <li>ルームが開いていて、だれかが接続しているときだけ保存します。接続が切れた人も、10秒間は丸に残ります（画面の丸と同じ）。</li>
              </ul>
            </section>

            {/* スナップショット */}
            <section className="summary-card">
              <h2>スナップショット</h2>
              <p className="summary-card__sub">ある瞬間の、仕切りの位置の分布（5グループの人数）を保存したものです</p>
              <SnapshotPanel snapshots={snapshots} isAdmin={isAdmin} onSave={saveSnapshot} />
              <ul className="summary-notes">
                <li>手動：管理者が「今の分布を保存」を押した瞬間の分布です。</li>
                <li>自動：分布が大きく変わり（変化量30%以上）、その状態が続いたときに自動で保存します。自動の保存どうしは3分以上空けます。</li>
                <li>保存されるのは、その時点で仕切りを使っていたPC表示の人の数だけです（名前は保存しません）。</li>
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
