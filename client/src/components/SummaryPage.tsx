import React, { useCallback, useEffect, useRef, useState } from 'react';
import '../../styles/summary.css';
import { BarChart, type BarCategory } from './summary/BarChart';
import { Heatmap } from './summary/Heatmap';
import { ShareTrendChart } from './summary/ShareTrendChart';
import { PersonTimeline } from './summary/PersonTimeline';
import { ChartDownload } from './summary/ChartDownload';
import { PeriodRangePicker } from './summary/PeriodRangePicker';
import { ExcludeUsersPanel } from './summary/ExcludeUsersPanel';
import { IntervalSnapshotPanel } from './summary/IntervalSnapshotPanel';
import { GROUP_COLORS, GROUP_COLOR_BY_KEY, GROUP_NAMES, shortDate, type SnapshotItem, type TimelineData } from './summary/common';
import { barFigure, heatmapFigure, personFigure, trendFigure } from '../export/figure/figure';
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
  /** 一度も動かさなかった人の投稿 */
  notMovedChatPosts?: number;
  notMovedDocPosts?: number;
}

/** 10%ごとの数（左端=チャット90〜100%）。group はその帯が入る5グループの番号（色分け用） */
interface SummaryFineBand {
  group: number;
  people: number;
  notMovedPeople: number;
  chatPosts: number;
  docPosts: number;
  notMovedChatPosts: number;
  notMovedDocPosts: number;
}

type Counts = Pick<SummaryFineBand, 'people' | 'notMovedPeople' | 'chatPosts' | 'docPosts'> &
  Partial<Pick<SummaryFineBand, 'notMovedChatPosts' | 'notMovedDocPosts'>>;

/** 表示する数（exclude のときは、一度も動かさなかった人の分を引く） */
function shownCounts(c: Counts, exclude: boolean) {
  if (!exclude) return { people: c.people, chat: c.chatPosts, doc: c.docPosts };
  return {
    people: c.people - c.notMovedPeople,
    chat: c.chatPosts - (c.notMovedChatPosts ?? 0),
    doc: c.docPosts - (c.notMovedDocPosts ?? 0),
  };
}

/** 「仕切りを一度も動かさなかった人を除く」のチェックボックス（グラフの上に置く） */
const ExcludeNotMovedToggle: React.FC<{ checked: boolean; onChange: (v: boolean) => void }> = ({ checked, onChange }) => (
  <label className="summary-toggle">
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    仕切りを一度も動かさなかった人を除く
  </label>
);

/** 5グループの色の凡例（10%ごとのグラフ用） */
const GroupLegend: React.FC = () => (
  <ul className="bar-chart__legend">
    {GROUP_NAMES.map((name, i) => (
      <li key={name}>
        <span className="bar-chart__swatch" style={{ background: GROUP_COLORS[i] }} aria-hidden="true" />
        {name}
      </li>
    ))}
  </ul>
);

interface SummaryData {
  title: string;
  period: string;
  days: string[];
  groups: SummaryGroup[];
  fineBands?: SummaryFineBand[];
  notes: {
    totalPeople: number;
    /** 選んで除いた人のうち、期間中にいた人の数 */
    excludedPeople: number;
    /** スマホ版を使ったために除いた人の数 */
    excludedMobilePeople: number;
    unknownPeople: number;
    mobilePeople: number;
    notMovedPeople: number;
    unknownPosts: { chat: number; doc: number };
    mobilePosts: { chat: number; doc: number };
    includesDeletedPosts: boolean;
  };
  generatedAt: string;
  /** 期間中の参加者の名前（管理者だけ。集計から除く人を選ぶため） */
  participants?: string[];
}

/** 期間の形：1日（YYYY-MM-DD）か、範囲（YYYY-MM-DD..YYYY-MM-DD） */
const PERIOD_PATTERN = /^\d{4}-\d{2}-\d{2}(\.\.\d{4}-\d{2}-\d{2})?$/;

/** 今日の日付（日本時間）を 'YYYY-MM-DD' で。サーバーの日付の区切り（日本時間）とそろえる */
const todayInJst = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

export const SummaryPage: React.FC<{ docId: string; isAdmin: boolean }> = ({ docId, isAdmin }) => {
  // URL の ?day=YYYY-MM-DD（範囲は YYYY-MM-DD..YYYY-MM-DD）で、最初に開く期間を指定できる（日付つきのリンクを共有するため）
  const [period, setPeriod] = useState<string>(() => {
    const d = new URLSearchParams(window.location.search).get('day');
    return d && PERIOD_PATTERN.test(d) ? d : 'all';
  });
  // 集計から除く人（管理者だけ。この画面を開いている間だけ覚えておく）
  const [excludeUsers, setExcludeUsers] = useState<string[]>([]);
  // 期間中に一度でもスマホ版を使った人を除くか（管理者だけ）
  const [excludeMobile, setExcludeMobile] = useState(false);
  const [data, setData] = useState<SummaryData | null>(null);
  const [days, setDays] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [timeline, setTimeline] = useState<TimelineData | null>(null);
  const [snapshots, setSnapshots] = useState<SnapshotItem[]>([]);
  // グラフごとに「仕切りを一度も動かさなかった人を除く」か（10%ごとのグラフは、最初から除く）
  const [exclude, setExclude] = useState({ groupPeople: false, finePeople: true, groupPosts: false, finePosts: true });
  const setExcludeOf = (key: keyof typeof exclude) => (v: boolean) => setExclude((prev) => ({ ...prev, [key]: v }));
  const [intervalSnapshots, setIntervalSnapshots] = useState<{ snapshots: SnapshotItem[]; intervalMs: number } | null>(null);

  // ルーム画面と同じテーマ（ライト／ダーク）を使う
  useEffect(() => {
    try {
      const theme = localStore.get(LOCAL_KEYS.theme) === 'dark' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', theme);
    } catch { /* 読めなくてもライトで表示する */ }
  }, []);

  // 期間や除く人を続けて変えたとき、前の結果が後から届いても上書きしないようにする
  const loadSeqRef = useRef(0);
  const load = useCallback(async (p: string) => {
    const seq = ++loadSeqRef.current;
    const isDay = p !== 'all' && !p.includes('..');
    setLoading(true);
    try {
      const params = new URLSearchParams({ day: p });
      if (isAdmin) params.set('admin', 'true');
      const base = `/api/rooms/${encodeURIComponent(docId)}/summary`;
      // 除く人の名前は、URL（アクセスログ）に残らないよう本文で送る
      const init: RequestInit | undefined = excludeUsers.length > 0 || excludeMobile
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ excludeUsers, excludeMobile }) }
        : undefined;
      // 集計・時間の流れ（日を選んだときだけ）・スナップショット・一定間隔のスナップショット（日を選んだときだけ）を、同時に取りに行く
      const [res, tlRes, snapRes, intervalRes] = await Promise.all([
        fetch(`${base}?${params}`, init),
        isDay ? fetch(`${base}/timeline?${params}`, init) : Promise.resolve(null),
        fetch(`${base}/snapshots?${params}`),
        isDay ? fetch(`${base}/snapshots?${params}&source=interval`) : Promise.resolve(null),
      ]);
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        if (res.status === 404) throw new Error('指定されたルームが見つかりません。');
        throw new Error(body?.error || 'サマリーの取得に失敗しました。');
      }
      const json = (await res.json()) as SummaryData;
      const nextTimeline = tlRes && tlRes.ok ? ((await tlRes.json()) as TimelineData) : null;
      const nextSnapshots = snapRes.ok ? ((await snapRes.json()).snapshots as SnapshotItem[]) : [];
      const nextInterval = intervalRes && intervalRes.ok
        ? ((await intervalRes.json()) as { snapshots: SnapshotItem[]; intervalMs: number })
        : null;
      if (seq !== loadSeqRef.current) return;
      setData(json);
      setDays(json.days);
      setTimeline(nextTimeline);
      setSnapshots(nextSnapshots);
      setIntervalSnapshots(nextInterval);
      setError(null);
    } catch (e: any) {
      if (seq !== loadSeqRef.current) return;
      setError(e.message || 'エラーが発生しました。');
      setData(null);
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [docId, isAdmin, excludeUsers, excludeMobile]);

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
  // 10%ごと（管理者だけ）。帯 b はチャット (90-10b)〜(100-10b)%
  const fineBands = data?.fineBands ?? [];
  const fineCategories: BarCategory[] = fineBands.map((_, b) => {
    const hi = 100 - b * 10;
    return { key: `fine-${b}`, label: [`${hi - 10}〜`, `${hi}%`] };
  });
  const groupPeople = (data?.groups ?? []).map((g) => shownCounts(g, exclude.groupPeople));
  const finePeople = fineBands.map((b) => shownCounts(b, exclude.finePeople));
  const groupPosts = (data?.groups ?? []).map((g) => shownCounts(g, exclude.groupPosts));
  const finePosts = fineBands.map((b) => shownCounts(b, exclude.finePosts));
  const notMovedPostTotal = (data?.groups ?? []).reduce(
    (acc, g) => ({ chat: acc.chat + (g.notMovedChatPosts ?? 0), doc: acc.doc + (g.notMovedDocPosts ?? 0) }),
    { chat: 0, doc: 0 }
  );
  const n = data?.notes;
  const isSingleDay = period !== 'all' && !period.includes('..');
  const postSeries = (posts: { chat: number; doc: number }[]) => [
    { name: 'チャットから書いた投稿', tone: 'chat' as const, values: posts.map((c) => c.chat) },
    { name: 'ドキュメントから書いた投稿', tone: 'doc' as const, values: posts.map((c) => c.doc) },
  ];
  const groupIndexes = (data?.groups ?? []).map((_, i) => i);
  const fineGroups = fineBands.map((b) => b.group);

  return (
    <div className="summary-page">
      <div className="summary-container">
        <header className="summary-header">
          <div>
            <p className="summary-eyebrow">ルームのサマリー</p>
            <h1 className="summary-title">{data?.title || 'タイトルなし'}</h1>
            <p className="summary-lead">{isAdmin
              ? '集計した人数と件数を表示しています。「集計から除く人」と「個人の推移」には、ログイン名が表示されます（管理者のみ）。'
              : '集計した人数と件数だけを表示しています。個人名は表示しません。'}</p>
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
        {isAdmin && data && (
          <div className="summary-admin-filters">
            {days.length >= 2 && <PeriodRangePicker key={`${days[0]}-${days[days.length - 1]}`} days={days} period={period} onChange={setPeriod} />}
            <label className="summary-toggle summary-toggle--mobile">
              <input type="checkbox" checked={excludeMobile} onChange={(e) => setExcludeMobile(e.target.checked)} />
              スマホ版を一度でも使った人を除く
              {excludeMobile && n && <strong>（{n.excludedMobilePeople}人を除いて集計中）</strong>}
            </label>
            <ExcludeUsersPanel participants={data.participants ?? []} excluded={excludeUsers} onApply={setExcludeUsers} />
          </div>
        )}

        {data && n && (
          <div className={`summary-sections ${loading ? 'is-loading' : ''}`}>
            {/* 参加者の画面の比率 */}
            <section className="summary-card">
              <h2>参加者の画面の比率</h2>
              <p className="summary-card__sub">期間中に、いちばん長く使った画面の配分で分けた人数</p>
              <ExcludeNotMovedToggle checked={exclude.groupPeople} onChange={setExcludeOf('groupPeople')} />
              <BarChart
                categories={categories}
                series={[{ key: 'people', name: '人数', values: groupPeople.map((c) => c.people) }]}
                categoryColors={data.groups.map((g) => GROUP_COLOR_BY_KEY[g.key])}
                unit="人"
                ariaLabel="参加者の画面の比率ごとの人数"
                showTable={isAdmin}
              />
              {isAdmin && (
                <ChartDownload name="参加者の画面の比率" period={period} build={(p, m) => barFigure({ categories, series: [{ name: '人数', tone: 'group', values: groupPeople.map((c) => c.people) }], categoryGroups: groupIndexes, unit: '人' }, p, m)} />
              )}
              <ul className="summary-notes">
                <li>期間中にいちばん長くいたグループに入れています（同じ長さのときは半々に近いほう）。</li>
                <li>
                  {exclude.groupPeople ? 'グラフから除いた、' : 'そのうち、'}期間中に自分で仕切りを一度も動かさなかった人：{n.notMovedPeople}人
                  {n.notMovedPeople > 0 && (
                    <>
                      （{data.groups.filter((g) => g.notMovedPeople > 0).map((g) => `${g.label.join('')} ${g.notMovedPeople}人`).join('、')}）
                    </>
                  )}
                  。ジャンプで自動的に動いただけの人も含みます。
                </li>
                <li>比率が分からない人：{n.unknownPeople}人（5グループには含めていません）</li>
                {!excludeMobile && <li>スマホ：{n.mobilePeople}人（スマホ版のほうを長く使った人。5グループには含めていません）</li>}
                <li>期間中の参加者：合計{n.totalPeople}人{n.excludedPeople > 0 && `（ほかに、選んで除いた人 ${n.excludedPeople}人）`}{n.excludedMobilePeople > 0 && `（ほかに、スマホ版を使ったため除いた人 ${n.excludedMobilePeople}人）`}</li>
              </ul>

              {isAdmin && fineBands.length > 0 && (
                <div className="summary-fine">
                  <h3>10%ごとの人数（管理者のみ）</h3>
                  <p className="summary-card__sub">横軸はチャットの画面の割合（左ほどチャットが広い）。色は上の5グループです</p>
                  <ExcludeNotMovedToggle checked={exclude.finePeople} onChange={setExcludeOf('finePeople')} />
                  <GroupLegend />
                  <BarChart
                    categories={fineCategories}
                    series={[{ key: 'people', name: '人数', values: finePeople.map((c) => c.people) }]}
                    categoryColors={fineBands.map((b) => GROUP_COLORS[b.group])}
                    unit="人"
                    ariaLabel="チャットの画面の割合10%ごとの人数"
                    showTable
                    tableHeading="チャットの割合"
                  />
                  <ChartDownload name="10%ごとの人数" period={period} build={(p, m) => barFigure({ categories: fineCategories, series: [{ name: '人数', tone: 'group', values: finePeople.map((c) => c.people) }], categoryGroups: fineGroups, unit: '人', groupLegend: true }, p, m)} />
                  <ul className="summary-notes">
                    <li>上のグラフで入ったグループの中で、いちばん長くいた10%の帯に入れています。境目ちょうどは半々から遠いほうの帯です（ちょうど50%は「50〜60%」）。</li>
                    <li>
                      {exclude.finePeople ? 'グラフから除いた、' : 'そのうち、'}自分で仕切りを一度も動かさなかった人：
                      {fineBands.some((b) => b.notMovedPeople > 0)
                        ? fineBands
                            .map((b, i) => (b.notMovedPeople > 0 ? `チャット${fineCategories[i].label.join('')} ${b.notMovedPeople}人` : ''))
                            .filter(Boolean)
                            .join('、')
                        : 'なし'}
                    </li>
                  </ul>
                </div>
              )}
            </section>

            {/* グループごとの投稿の出どころ */}
            <section className="summary-card">
              <h2>グループごとの投稿の出どころ</h2>
              <p className="summary-card__sub">投稿した人のグループごとに、チャットとドキュメントのどちらから書いたかを数えた件数</p>
              <ExcludeNotMovedToggle checked={exclude.groupPosts} onChange={setExcludeOf('groupPosts')} />
              <BarChart
                categories={categories}
                series={[
                  { key: 'chat', name: 'チャットから書いた投稿', color: 'var(--sum-series-chat)', values: groupPosts.map((c) => c.chat) },
                  { key: 'doc', name: 'ドキュメントから書いた投稿', color: 'var(--sum-series-doc)', values: groupPosts.map((c) => c.doc) },
                ]}
                unit="件"
                ariaLabel="グループごとの、チャットから書いた投稿とドキュメントから書いた投稿の件数"
                showTable={isAdmin}
              />
              {isAdmin && (
                <ChartDownload name="グループごとの投稿の出どころ" period={period} build={(p, m) => barFigure({ categories, series: postSeries(groupPosts), categoryGroups: groupIndexes, unit: '件' }, p, m)} />
              )}
              <ul className="summary-notes">
                <li>削除された投稿を含みます。</li>
                <li>
                  {exclude.groupPosts ? 'グラフから除いた、' : 'そのうち、'}仕切りを一度も動かさなかった人の投稿：チャット{notMovedPostTotal.chat}件、ドキュメント{notMovedPostTotal.doc}件
                </li>
                <li>比率が分からない人の投稿：チャット{n.unknownPosts.chat}件、ドキュメント{n.unknownPosts.doc}件（グラフには含めていません）</li>
                {!excludeMobile && <li>スマホの人の投稿：チャット{n.mobilePosts.chat}件、ドキュメント{n.mobilePosts.doc}件（グラフには含めていません）</li>}
              </ul>

              {isAdmin && fineBands.length > 0 && (
                <div className="summary-fine">
                  <h3>10%ごとの投稿の出どころ（管理者のみ）</h3>
                  <p className="summary-card__sub">投稿した人を10%ごとの帯（上の「10%ごとの人数」と同じ分け方）で分けた件数。横軸はチャットの画面の割合です</p>
                  <ExcludeNotMovedToggle checked={exclude.finePosts} onChange={setExcludeOf('finePosts')} />
                  <BarChart
                    categories={fineCategories}
                    series={[
                      { key: 'chat', name: 'チャットから書いた投稿', color: 'var(--sum-series-chat)', values: finePosts.map((c) => c.chat) },
                      { key: 'doc', name: 'ドキュメントから書いた投稿', color: 'var(--sum-series-doc)', values: finePosts.map((c) => c.doc) },
                    ]}
                    unit="件"
                    ariaLabel="チャットの画面の割合10%ごとの、チャットから書いた投稿とドキュメントから書いた投稿の件数"
                    showTable
                    tableHeading="チャットの割合"
                  />
                  <ChartDownload name="10%ごとの投稿の出どころ" period={period} build={(p, m) => barFigure({ categories: fineCategories, series: postSeries(finePosts), categoryGroups: fineGroups, unit: '件' }, p, m)} />
                  <ul className="summary-notes">
                    <li>
                      {exclude.finePosts ? 'グラフから除いた、' : 'そのうち、'}仕切りを一度も動かさなかった人の投稿：
                      {fineBands.some((b) => b.notMovedChatPosts + b.notMovedDocPosts > 0)
                        ? fineBands
                            .map((b, i) =>
                              b.notMovedChatPosts + b.notMovedDocPosts > 0
                                ? `チャット${fineCategories[i].label.join('')} チャット${b.notMovedChatPosts}件・ドキュメント${b.notMovedDocPosts}件`
                                : ''
                            )
                            .filter(Boolean)
                            .join('、')
                        : 'なし'}
                    </li>
                  </ul>
                </div>
              )}
            </section>

            {/* 時間の流れ（日を選んだときだけ） */}
            {!isSingleDay ? (
              <section className="summary-card">
                <h2>時間の流れ</h2>
                <p className="summary-empty">上の日付を1日だけ選ぶと、仕切り位置のヒートマップと、5グループの割合の推移を表示します。</p>
              </section>
            ) : timeline && timeline.range ? (
              <>
                <section className="summary-card">
                  <h2>仕切り位置のヒートマップ</h2>
                  <p className="summary-card__sub">
                    横が時刻、縦が仕切りの位置（20の帯）。色が濃いほど、その位置に多くの人がいました（{Math.round(timeline.binMs / 60000)}分ごとの平均人数）
                  </p>
                  <Heatmap data={timeline} />
                  {isAdmin && (
                    <ChartDownload name="仕切り位置のヒートマップ" period={period} build={(p, m) => heatmapFigure(timeline, p, m)} />
                  )}
                  <ul className="summary-notes">
                    <li>上ほどチャットの画面が広く、下ほどドキュメントの画面が広い状態です。</li>
                    <li>スマホの人と、比率が分からない時間は含めていません。</li>
                  </ul>
                </section>

                <section className="summary-card">
                  <h2>5グループの割合の推移</h2>
                  <p className="summary-card__sub">{Math.round(timeline.binMs / 60000)}分ごとに、比率が分かる参加者の中で各グループが占めた割合</p>
                  <ShareTrendChart data={timeline} />
                  {isAdmin && (
                    <ChartDownload name="5グループの割合の推移" period={period} build={(p, m) => trendFigure(timeline, [], p, m)} />
                  )}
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
                    {timeline.people.length > 0 && (
                      <ChartDownload name="個人の推移" period={period} build={(p, m) => personFigure(timeline, timeline.people ?? [], p, m)} />
                    )}
                    <ul className="summary-notes">
                      <li>斜線＝スマホ、薄い灰色＝比率が分からない時間です。ダウンロードした図では、白抜きの枠＝スマホ、細い線＝比率が分からない時間です。</li>
                      <li>ダウンロードした図にも、ログイン名が入ります。</li>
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

            {/* スナップショット：一定間隔の分布と、分布が大きく変わった時刻（自動保存） */}
            <section className="summary-card">
              <h2>スナップショット</h2>
              <p className="summary-card__sub">
                サーバーが保存した「その瞬間の仕切りの分布」です（参加者の画面に出ている丸と同じもの）。▼は自動で記録した時刻です（仕切りの分布が大きく変わった・投稿が多い・入室が多い）
              </p>
              {(excludeUsers.length > 0 || excludeMobile) && (
                <p className="summary-warning">スナップショットは名前を付けずに保存しているため、上で選んだ「除く」設定は反映されません（スマホの画面を開いている人は、もともと分布に含めていません）。</p>
              )}
              <IntervalSnapshotPanel
                snapshots={isSingleDay ? intervalSnapshots?.snapshots ?? [] : []}
                events={snapshots}
                intervalMs={intervalSnapshots?.intervalMs ?? 60000}
                isAdmin={isAdmin}
                day={period}
                emptyChartText={!isSingleDay
                  ? '上の日付を1日だけ選ぶと、一定間隔で保存した分布の推移を表示します。'
                  : 'この日の一定間隔のスナップショットはありません。'}
              />
              <ul className="summary-notes">
                <li>グラフ：決まった間隔（既定は1分ごと）で保存した分布です。棒にマウスを乗せると、その瞬間の人数と接続数（タブの数。スマホ・管理者を含む）が見られます。</li>
                <li>▼仕切りの分布：3人以上いるときに10秒ごとに分布を確かめ、前回の基準から変化量30%以上の状態が2回続いたら記録します。この記録どうしは3分以上空けます。</li>
                <li>▼投稿・入室：直近3分の件数が最低件数以上で、かつ直前30分の「3分あたりの平均」の2倍以上になったら記録します。最低件数はルームの想定参加者数から決めます（投稿は想定人数の15%、入室は10%。どちらも最低5。想定100人なら投稿15件・入室10人）。</li>
                <li>入室は同じ名前を1人と数え、出ていってから10分以内に戻った人（つなぎ直し）は数えません。1つの山で1回だけ記録し、同じ種類どうしは3分以上空けます（サーバーを再起動すると、ふだんの量は0から数え直します）。</li>
                <li>「5グループの割合の推移」は操作ログから作った区切りごとの平均、こちらはサーバーが保存したその瞬間の値です。</li>
                <li>ルームが開いていて、だれかが接続しているときだけ保存します。接続が切れた人も、10秒間は丸に残ります（画面の丸と同じ）。名前は保存しません。</li>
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
