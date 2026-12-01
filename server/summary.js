/**
 * ルームのサマリー（集計）
 *
 * 方針
 * - 読むだけ。ログの形式やDBの中身は変えない。
 * - 名前（ログイン名）は集計の中だけで使い、返す値には入れない（人数と件数だけを返す）。
 * - DBに触れない「純粋な関数」と、DBから読む関数を分けている。
 *   純粋な関数はテストしやすく、次回以降のヒートマップや推移でも使い回せる。
 *
 * 比率について
 * - ログの ratio は「ドキュメント側（画面の上側）の割合」。チャット側の割合 = 1 - ratio。
 */

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
// 1970年など、明らかにおかしい時刻のログは日付の一覧から外す
const MIN_VALID_TIME = Date.UTC(2020, 0, 1);

/** 5つのグループ（チャット側の割合で分ける） */
const GROUPS = [
  { key: 'chat-only', label: ['チャット', 'だけ'], rule: 'チャット90%以上' },
  { key: 'chat-more', label: ['チャット', '多め'], rule: 'チャット60〜90%' },
  { key: 'half', label: ['半々', ''], rule: 'チャット40〜60%' },
  { key: 'doc-more', label: ['ドキュメント', '多め'], rule: 'ドキュメント60〜90%' },
  { key: 'doc-only', label: ['ドキュメント', 'だけ'], rule: 'ドキュメント90%以上' },
];
const HALF_INDEX = 2;

/** 集計に使う操作ログの種類 */
const RATIO_LOG_TYPES = ['ratio-state', 'split-drag-start', 'split-drag-end', 'ratio-change', 'telomere-click'];
const POST_LOG_TYPES = ['chat', 'doc-add', 'doc-edit'];
/** 集計に使うシステムログの種類 */
const SYSTEM_EVENTS = ['join-doc', 'disconnect', 'server-start'];

// ─── 小さな道具 ───────────────────────────────────────────

const toMs = (t) => (t instanceof Date ? t.getTime() : new Date(t).getTime());
const hasText = (s) => typeof s === 'string' && s.replace(/[\s　]+/g, '').length > 0;
const isValidAuthor = (a) => typeof a === 'string' && a !== '' && a !== 'unknown' && a !== 'admin';
const isRatio = (v) => typeof v === 'number' && !isNaN(v) && v >= 0 && v <= 1;

/** ratio(ドキュメント側) → 0〜4 のグループ番号 */
function groupIndexOfRatio(docRatio) {
  // 小数の誤差で境目がずれないよう、0.1%単位に丸めてから比べる
  const chat = Math.round((1 - docRatio) * 1000) / 1000;
  if (chat >= 0.9) return 0;
  if (chat >= 0.6) return 1;
  if (chat > 0.4) return 2;
  if (chat > 0.1) return 3;
  return 4;
}

/** 時刻 → 日本時間の日付 'YYYY-MM-DD' */
function jstDateKey(ms) {
  return new Date(ms + JST_OFFSET_MS).toISOString().slice(0, 10);
}

/** 'YYYY-MM-DD'（日本時間）→ { from, to }（ミリ秒、to は含まない） */
function jstDayRange(dateKey) {
  const from = Date.parse(`${dateKey}T00:00:00Z`) - JST_OFFSET_MS;
  return { from, to: from + DAY_MS };
}

// ─── 1人ずつの時間の流れを組み立てる ─────────────────────

/**
 * ログから、1人ずつの「どの時間に、どの比率・端末だったか」の区間を作る。
 *
 * 戻り値: Map<名前, Array<{ start, end, ratio: number|null, device: 'desktop'|'mobile' }>>
 *   ratio が null の区間は「いたことは分かるが、比率が分からない」時間。
 *
 * 組み立て方
 * - ratio-state がある人は、その人の最初の ratio-state より前だけ、古い形式のログを使う。
 * - 古い形式：split-drag-start / ratio-change などの before は「それまでの比率」なので、
 *   比率が分からなかった区間をさかのぼって埋める。after は「そこからの比率」。
 * - その人の disconnect（またはサーバーの再起動）で区間を閉じる。
 * - 最後まで閉じなかった区間は until（集計した時刻）まで続いたとみなす。
 */
function buildTimelines(actionLogs, systemLogs, { until = Date.now() } = {}) {
  const events = new Map(); // 名前 -> イベントの配列
  const push = (name, ev) => {
    if (!events.has(name)) events.set(name, []);
    events.get(name).push(ev);
  };

  // 人ごとの最初の ratio-state の時刻
  const firstState = new Map();
  for (const l of actionLogs) {
    if (l.type !== 'ratio-state' || !isValidAuthor(l.author)) continue;
    const t = toMs(l.timestamp);
    if (!firstState.has(l.author) || t < firstState.get(l.author)) firstState.set(l.author, t);
  }

  for (const l of actionLogs) {
    if (!RATIO_LOG_TYPES.includes(l.type) || !isValidAuthor(l.author)) continue;
    const t = toMs(l.timestamp);
    if (l.type === 'ratio-state') {
      const a = l.after || {};
      if (!isRatio(a.ratio)) continue;
      push(l.author, { t, kind: 'set', ratio: a.ratio, device: a.device === 'mobile' ? 'mobile' : 'desktop' });
      continue;
    }
    // 古い形式のログは、ratio-state が始まる前だけ使う
    const cutoff = firstState.get(l.author);
    if (cutoff !== undefined && t >= cutoff) continue;

    const before = typeof l.before === 'number' ? l.before : l.before?.ratio;
    const after = typeof l.after === 'number' ? l.after : l.after?.ratio;
    if (l.type === 'split-drag-start') {
      if (isRatio(before)) push(l.author, { t, kind: 'backfill', ratio: before });
    } else {
      push(l.author, {
        t,
        kind: 'set',
        ratio: isRatio(after) ? after : null,
        backfill: isRatio(before) ? before : null,
        device: 'desktop',
      });
    }
  }

  const serverStarts = [];
  for (const s of systemLogs) {
    const t = toMs(s.timestamp);
    if (s.event === 'server-start') {
      serverStarts.push(t);
      continue;
    }
    const name = s.details?.userName;
    if (!isValidAuthor(name)) continue;
    if (s.event === 'join-doc') push(name, { t, kind: 'start' });
    if (s.event === 'disconnect') push(name, { t, kind: 'end' });
  }

  const timelines = new Map();
  for (const [name, evs] of events) {
    // サーバーの再起動は全員の区間を閉じる（その時刻に disconnect が残らないため）
    for (const t of serverStarts) evs.push({ t, kind: 'end' });
    // 同じ時刻なら end → start → backfill → set の順に処理する
    const order = { end: 0, start: 1, backfill: 2, set: 3 };
    evs.sort((a, b) => a.t - b.t || order[a.kind] - order[b.kind]);

    const segments = [];
    let cur = null; // { start, ratio, device }
    const close = (t) => {
      if (cur && t > cur.start) segments.push({ start: cur.start, end: t, ratio: cur.ratio, device: cur.device });
    };

    for (const ev of evs) {
      if (ev.kind === 'end') {
        close(ev.t);
        cur = null;
      } else if (ev.kind === 'start') {
        if (!cur) cur = { start: ev.t, ratio: null, device: 'desktop' };
      } else if (ev.kind === 'backfill') {
        if (!cur) cur = { start: ev.t, ratio: ev.ratio, device: 'desktop' };
        else if (cur.ratio === null) cur.ratio = ev.ratio; // 分からなかった区間をさかのぼって埋める
      } else {
        // set
        if (cur && cur.ratio === null && ev.backfill !== null && ev.backfill !== undefined) cur.ratio = ev.backfill;
        close(ev.t);
        cur = { start: ev.t, ratio: ev.ratio, device: ev.device || 'desktop' };
      }
    }
    if (cur) close(Math.max(until, cur.start));
    timelines.set(name, segments);
  }
  return timelines;
}

// ─── 期間の中で、1人をどのグループに入れるか ─────────────

/**
 * 1人の区間の配列から、期間 [from, to) の中での分類を決める（B-1：いちばん長くいたグループ）。
 * 戻り値: { kind: 'group', index } | { kind: 'mobile' } | { kind: 'unknown' } | null（期間中にいない）
 */
function classifyPerson(segments, from, to) {
  const groupMs = [0, 0, 0, 0, 0];
  let mobileMs = 0;
  let desktopMs = 0; // 比率不明の時間も含む
  for (const s of segments) {
    const ms = Math.min(s.end, to) - Math.max(s.start, from);
    if (ms <= 0) continue;
    if (s.device === 'mobile') {
      mobileMs += ms;
    } else {
      desktopMs += ms;
      if (s.ratio !== null) groupMs[groupIndexOfRatio(s.ratio)] += ms;
    }
  }
  if (mobileMs === 0 && desktopMs === 0) return null;
  if (mobileMs > desktopMs) return { kind: 'mobile' };

  const max = Math.max(...groupMs);
  if (max === 0) return { kind: 'unknown' };

  // いちばん長いグループが複数あるときは、半々に近いほう。
  // 半々からの近さも同じ（例：チャット多め と ドキュメント多め）ときは、半々に入れる。
  const ties = groupMs.map((ms, i) => (ms === max ? i : -1)).filter((i) => i >= 0);
  if (ties.length === 1) return { kind: 'group', index: ties[0] };
  const minDist = Math.min(...ties.map((i) => Math.abs(i - HALF_INDEX)));
  const closest = ties.filter((i) => Math.abs(i - HALF_INDEX) === minDist);
  return { kind: 'group', index: closest.length === 1 ? closest[0] : HALF_INDEX };
}

// ─── 投稿の数え方 ─────────────────────────────────────────

/**
 * 投稿を取り出す（全期間で1回だけ数える）。
 * - チャット発：type 'chat'（ブロックごとに最初の1回）
 * - ドキュメント発：blk- のブロックで、本文が初めて入った doc-add / doc-edit（ブロックごとに1回）
 * - 後で削除された投稿も数える。
 * 戻り値: Array<{ t, author, source: 'chat'|'doc' }>
 */
function extractPosts(actionLogs) {
  const sorted = actionLogs
    .filter((l) => POST_LOG_TYPES.includes(l.type) && isValidAuthor(l.author))
    .sort((a, b) => toMs(a.timestamp) - toMs(b.timestamp));
  const seenChat = new Set();
  const seenDoc = new Set();
  const posts = [];
  for (const l of sorted) {
    const t = toMs(l.timestamp);
    const id = l.targetId ? String(l.targetId) : '';
    if (l.type === 'chat') {
      const key = id || `${l.author}:${t}`;
      if (seenChat.has(key)) continue;
      seenChat.add(key);
      posts.push({ t, author: l.author, source: 'chat' });
      continue;
    }
    // ドキュメント側：チャットのブロック（chat-）の編集は数えない
    if (!id || id.startsWith('chat-') || seenDoc.has(id)) continue;
    const filled = l.type === 'doc-add' ? hasText(l.contentPreview) : hasText(l.after?.text);
    if (!filled) continue;
    seenDoc.add(id);
    posts.push({ t, author: l.author, source: 'doc' });
  }
  return posts;
}

// ─── まとめ ───────────────────────────────────────────────

/** ログがある日（日本時間）の一覧 */
function listDays(actionLogs) {
  const days = new Set();
  for (const l of actionLogs) {
    const t = toMs(l.timestamp);
    if (t >= MIN_VALID_TIME) days.add(jstDateKey(t));
  }
  return [...days].sort();
}

/**
 * サマリーを計算する（純粋な関数）。
 * @param {object} input
 * @param {Array} input.actionLogs  UserActionLog（RATIO_LOG_TYPES と POST_LOG_TYPES）
 * @param {Array} input.systemLogs  SystemLog（SYSTEM_EVENTS）
 * @param {string} input.period     'all' または 'YYYY-MM-DD'（日本時間）
 * @param {number} [input.now]      集計した時刻（テスト用）
 */
function computeSummary({ actionLogs, systemLogs, period = 'all', now = Date.now() }) {
  const days = listDays(actionLogs);
  let from = -Infinity;
  let to = Infinity;
  if (period !== 'all') ({ from, to } = jstDayRange(period));

  const timelines = buildTimelines(actionLogs, systemLogs, { until: Math.min(now, to) });
  const posts = extractPosts(actionLogs).filter((p) => p.t >= from && p.t < to);

  // 期間中にいた人（区間が重なる人、または投稿した人）を分類する
  const people = new Map();
  for (const [name, segs] of timelines) {
    const c = classifyPerson(segs, from, to);
    if (c) people.set(name, c);
  }
  for (const p of posts) {
    if (!people.has(p.author)) people.set(p.author, { kind: 'unknown' });
  }

  const groups = GROUPS.map((g) => ({ ...g, people: 0, chatPosts: 0, docPosts: 0 }));
  const notes = {
    totalPeople: people.size,
    unknownPeople: 0,
    mobilePeople: 0,
    unknownPosts: { chat: 0, doc: 0 },
    mobilePosts: { chat: 0, doc: 0 },
    includesDeletedPosts: true,
  };
  for (const c of people.values()) {
    if (c.kind === 'group') groups[c.index].people++;
    else if (c.kind === 'mobile') notes.mobilePeople++;
    else notes.unknownPeople++;
  }
  for (const p of posts) {
    const c = people.get(p.author);
    const field = p.source === 'chat' ? 'chatPosts' : 'docPosts';
    if (c.kind === 'group') groups[c.index][field]++;
    else if (c.kind === 'mobile') notes.mobilePosts[p.source]++;
    else notes.unknownPosts[p.source]++;
  }

  return { period, days, groups, notes, generatedAt: new Date(now).toISOString() };
}

// ─── DBから読む ───────────────────────────────────────────

/** DBからログを読み、サマリーを返す */
async function getRoomSummary({ UserActionLog, SystemLog }, docId, period = 'all') {
  const [actionLogs, systemLogs] = await Promise.all([
    UserActionLog.find(
      { docId, type: { $in: [...RATIO_LOG_TYPES, ...POST_LOG_TYPES] } },
      { _id: 0, type: 1, author: 1, timestamp: 1, before: 1, after: 1, targetId: 1, contentPreview: 1 }
    ).lean(),
    SystemLog.find(
      {
        $or: [
          { docId, event: { $in: ['join-doc', 'disconnect'] } },
          { event: 'server-start' },
        ],
      },
      { _id: 0, event: 1, timestamp: 1, 'details.userName': 1 }
    ).lean(),
  ]);
  return computeSummary({ actionLogs, systemLogs, period });
}

module.exports = {
  GROUPS,
  groupIndexOfRatio,
  jstDateKey,
  jstDayRange,
  buildTimelines,
  classifyPerson,
  extractPosts,
  listDays,
  computeSummary,
  getRoomSummary,
};
