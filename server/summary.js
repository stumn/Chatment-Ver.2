/**
 * ルームのサマリー（集計）
 *
 * 方針
 * - 読むだけ。ログの形式やDBの中身は変えない。
 * - 名前（ログイン名）は集計の中だけで使い、返す値には入れない（人数と件数だけを返す）。
 *   例外は管理者向けの「個人の推移」と「除く人を選ぶための参加者一覧」だけ。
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

// ─── 小さな道具 ───────────────────────────────────────────

const toMs = (t) => (t instanceof Date ? t.getTime() : new Date(t).getTime());
const hasText = (s) => typeof s === 'string' && s.replace(/[\s　]+/g, '').length > 0;
const isValidAuthor = (a) => typeof a === 'string' && a !== '' && a !== 'unknown' && a !== 'admin';
const isRatio = (v) => typeof v === 'number' && !isNaN(v) && v >= 0 && v <= 1;

/**
 * ratio(ドキュメント側) → 0〜4 のグループ番号。
 * ルーム画面の丸（client/src/utils/splitColor.ts の ratioStepIndex）と同じ境目。変えるときは両方そろえる。
 */
function groupIndexOfRatio(docRatio) {
  // 小数の誤差で境目がずれないよう、0.1%単位に丸めてから比べる
  const chat = Math.round((1 - docRatio) * 1000) / 1000;
  if (chat >= 0.9) return 0;
  if (chat >= 0.6) return 1;
  if (chat > 0.4) return 2;
  if (chat > 0.1) return 3;
  return 4;
}

/** 10%ごとの細かい帯の数（サマリーの「参加者の画面の比率」の細分化グラフ用。管理者向け） */
const FINE_BANDS = 10;

/**
 * ratio(ドキュメント側) → 0〜9 の細かい帯（左端=チャット90〜100% が 0、右端=チャット0〜10% が 9）。
 * 境目ちょうどの値は、groupIndexOfRatio と同じく半々から遠いほうに入れる
 * （例：チャットちょうど60% は「チャット60〜70%」＝チャット多め、ちょうど40% は「チャット30〜40%」＝ドキュメント多め）。
 * こうすると、どの帯も必ず1つのグループの中に収まる。
 * ちょうど50%（仕切りを動かしていない人）は「チャット50〜60%」に入れる。
 */
function fineBandIndexOfRatio(docRatio) {
  const doc = Math.round(docRatio * 1000) / 1000;
  const raw = doc <= 0.5 ? Math.ceil(doc * FINE_BANDS) - 1 : Math.floor(doc * FINE_BANDS);
  return Math.min(FINE_BANDS - 1, Math.max(0, raw));
}

/** 細かい帯 → 0〜4 のグループ番号（帯の真ん中の値で決める） */
function groupIndexOfFineBand(band) {
  return groupIndexOfRatio((band + 0.5) / FINE_BANDS);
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

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
/** 実在する日付か（'2026-02-30' などは false） */
function isDateKey(s) {
  if (!DATE_KEY.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}

/**
 * 期間の文字列 → { from, to }（ミリ秒、to は含まない）。形が違うときは null
 * - 'all'：全期間
 * - 'YYYY-MM-DD'：日本時間の1日
 * - 'YYYY-MM-DD..YYYY-MM-DD'：日本時間の、最初の日の0時から最後の日の終わりまで（両端の日を含む）
 */
function parsePeriod(period) {
  if (period === 'all') return { from: -Infinity, to: Infinity };
  const parts = String(period).split('..');
  if (parts.length > 2 || !parts.every(isDateKey)) return null;
  const from = jstDayRange(parts[0]).from;
  const { to } = jstDayRange(parts[parts.length - 1]);
  return from < to ? { from, to } : null;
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
  const fineMs = new Array(FINE_BANDS).fill(0);
  let ratioMsSum = 0; // 比率×時間の合計（平均の位置を出すため）
  let mobileMs = 0;
  let desktopMs = 0; // 比率不明の時間も含む
  for (const s of segments) {
    const ms = Math.min(s.end, to) - Math.max(s.start, from);
    if (ms <= 0) continue;
    if (s.device === 'mobile') {
      mobileMs += ms;
    } else {
      desktopMs += ms;
      if (s.ratio !== null) {
        groupMs[groupIndexOfRatio(s.ratio)] += ms;
        fineMs[fineBandIndexOfRatio(s.ratio)] += ms;
        ratioMsSum += s.ratio * ms;
      }
    }
  }
  if (mobileMs === 0 && desktopMs === 0) return null;
  if (mobileMs > desktopMs) return { kind: 'mobile' };

  const max = Math.max(...groupMs);
  if (max === 0) return { kind: 'unknown' };

  // いちばん長いグループが複数あるときは、半々に近いほう。
  // 半々からの近さも同じ（例：チャット多め と ドキュメント多め）ときは、半々に入れる。
  const ties = groupMs.map((ms, i) => (ms === max ? i : -1)).filter((i) => i >= 0);
  let index;
  if (ties.length === 1) index = ties[0];
  else {
    const minDist = Math.min(...ties.map((i) => Math.abs(i - HALF_INDEX)));
    const closest = ties.filter((i) => Math.abs(i - HALF_INDEX) === minDist);
    index = closest.length === 1 ? closest[0] : HALF_INDEX;
  }
  return { kind: 'group', index, fineBand: pickFineBand(fineMs, index, ratioMsSum / groupMs.reduce((a, b) => a + b, 0)) };
}

/**
 * 10%ごとの帯を1つ選ぶ：決まったグループの中の帯のうち、いちばん長くいた帯。
 * （グループの中から選ぶので、細かいグラフを5グループごとに足すと「参加者の画面の比率」と同じ人数になる）
 * 同じ長さのときは、50%に近いほう。
 * そのグループに一度もいなかった人（同じ長さで半々に入れた人など）は、平均の位置に近い、グループの中の帯にする。
 */
function pickFineBand(fineMs, groupIndex, avgDocRatio) {
  let best = -1;
  for (let b = 0; b < FINE_BANDS; b++) {
    if (groupIndexOfFineBand(b) !== groupIndex || fineMs[b] <= 0) continue;
    if (best < 0 || fineMs[b] > fineMs[best]) best = b;
    else if (fineMs[b] === fineMs[best] && Math.abs(b + 0.5 - FINE_BANDS / 2) < Math.abs(best + 0.5 - FINE_BANDS / 2)) best = b;
  }
  if (best >= 0) return best;
  const inGroup = [];
  for (let b = 0; b < FINE_BANDS; b++) if (groupIndexOfFineBand(b) === groupIndex) inGroup.push(b);
  const avgBand = fineBandIndexOfRatio(avgDocRatio);
  return Math.min(inGroup[inGroup.length - 1], Math.max(inGroup[0], avgBand));
}

/** 期間 [from, to) の中で、一度でもスマホ版を使ったか（PC版と両方使った人も true） */
function usedMobile(segments, from, to) {
  return segments.some((s) => s.device === 'mobile' && Math.min(s.end, to) > Math.max(s.start, from));
}

// ─── 自分で仕切りを動かしたか ─────────────────────────────

/** 自分で仕切りを動かしたときに残るログ（ドラッグ・ダブルクリック・丸のクリック） */
const MOVE_LOG_TYPES = ['split-drag-end', 'ratio-change', 'telomere-click'];

/**
 * 1件のログが「自分で仕切りを動かした」ものか。
 * - ジャンプで自動的に動いたもの（ratio-change）は除く。
 *   印（after.cause === 'jump'）があればそれで、古いログは説明文で見分ける。
 * - 前後の比率が同じ（つまんだだけ、半々でダブルクリックした等）は、動かしていないとみなす。
 */
function isOwnMove(l) {
  if (!MOVE_LOG_TYPES.includes(l.type)) return false;
  if (l.type === 'ratio-change') {
    if (l.after?.cause === 'jump') return false;
    if (typeof l.actionDetails === 'string' && l.actionDetails.startsWith('ジャンプにより')) return false;
  }
  const before = typeof l.before === 'number' ? l.before : l.before?.ratio;
  const after = typeof l.after === 'number' ? l.after : l.after?.ratio;
  if (isRatio(before) && isRatio(after) && Math.abs(before - after) < 0.001) return false;
  return true;
}

/** 期間 [from, to) の中で、自分で仕切りを動かしたことがある人の名前 */
function collectMovers(actionLogs, from, to) {
  const movers = new Set();
  for (const l of actionLogs) {
    if (!isValidAuthor(l.author) || !isOwnMove(l)) continue;
    const t = toMs(l.timestamp);
    if (t >= from && t < to) movers.add(l.author);
  }
  return movers;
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
 * @param {Array} input.systemLogs  SystemLog（join-doc・disconnect・server-start）
 * @param {string} input.period     'all'、'YYYY-MM-DD'、'YYYY-MM-DD..YYYY-MM-DD'（日本時間）
 * @param {number} [input.now]      集計した時刻（テスト用）
 * @param {string[]} [input.excludeUsers]      集計から除く人の名前（管理者用）
 * @param {boolean} [input.excludeMobile]      期間中に一度でもスマホ版を使った人を除くか（管理者用）
 * @param {boolean} [input.includeParticipants] 期間中の参加者の名前を返すか（除く人を選ぶため。管理者のときだけ true）
 */
function computeSummary({ actionLogs, systemLogs, period = 'all', now = Date.now(), excludeUsers = [], excludeMobile = false, includeParticipants = false }) {
  const days = listDays(actionLogs);
  const range = parsePeriod(period);
  if (!range) throw new Error('invalid period');
  const { from, to } = range;

  const timelines = buildTimelines(actionLogs, systemLogs, { until: Math.min(now, to) });
  let posts = extractPosts(actionLogs).filter((p) => p.t >= from && p.t < to);

  // 期間中にいた人（区間が重なる人、または投稿した人）を分類する
  const people = new Map();
  for (const [name, segs] of timelines) {
    const c = classifyPerson(segs, from, to);
    if (c) people.set(name, c);
  }
  for (const p of posts) {
    if (!people.has(p.author)) people.set(p.author, { kind: 'unknown' });
  }

  // 除く人を選ぶための一覧（除いた人も選び直せるよう、除く前に作る）
  const participants = includeParticipants ? [...people.keys()].sort((a, b) => a.localeCompare(b, 'ja')) : undefined;

  // 選ばれた人を、人数からも投稿からも除く。
  // ログの段階で除くと、その人が書いた行を後で編集した別の人の投稿として数えてしまうので、数えたあとで除く
  const excluded = new Set(excludeUsers);
  let excludedPeople = 0;
  for (const name of excluded) if (people.delete(name)) excludedPeople++;
  let excludedMobilePeople = 0;
  if (excludeMobile) {
    for (const [name, segs] of timelines) {
      if (!usedMobile(segs, from, to)) continue;
      excluded.add(name);
      if (people.delete(name)) excludedMobilePeople++;
    }
  }
  posts = posts.filter((p) => !excluded.has(p.author));

  const movers = collectMovers(actionLogs, from, to);
  // グループ（5つ）と10%ごとの帯（10本）で、同じ形の数を持つ。
  // - people / chatPosts / docPosts：全員の人数と、その人たちの投稿数
  // - notMoved*：そのうち、期間中に自分で仕切りを一度も動かさなかった人の人数・投稿数
  //   （画面で「動かさなかった人を除く」を選んだときは、引き算して表示する）
  const emptyCounts = () => ({ people: 0, notMovedPeople: 0, chatPosts: 0, docPosts: 0, notMovedChatPosts: 0, notMovedDocPosts: 0 });
  const groups = GROUPS.map((g) => ({ ...g, ...emptyCounts() }));
  // 10%ごと（左端=チャット90〜100%）。group はその帯が入るグループの番号（色分け用）
  const fineBands = Array.from({ length: FINE_BANDS }, (_, b) => ({ group: groupIndexOfFineBand(b), ...emptyCounts() }));
  const notes = {
    totalPeople: people.size,
    excludedPeople, // 管理者が選んで除いた人のうち、期間中にいた人（totalPeople には含めない）
    excludedMobilePeople, // スマホ版を使ったために除いた人（上の人とは重ならない。totalPeople には含めない）
    unknownPeople: 0,
    mobilePeople: 0,
    notMovedPeople: 0, // 5グループの人のうち、期間中に自分で仕切りを一度も動かさなかった人
    unknownPosts: { chat: 0, doc: 0 },
    mobilePosts: { chat: 0, doc: 0 },
    includesDeletedPosts: true,
  };
  /** グループと帯の両方に足す */
  const addTo = (c, field, n = 1) => {
    groups[c.index][field] += n;
    if (c.fineBand >= 0) fineBands[c.fineBand][field] += n;
  };
  for (const [name, c] of people) {
    if (c.kind === 'group') {
      addTo(c, 'people');
      if (!movers.has(name)) {
        addTo(c, 'notMovedPeople');
        notes.notMovedPeople++;
      }
    } else if (c.kind === 'mobile') notes.mobilePeople++;
    else notes.unknownPeople++;
  }
  for (const p of posts) {
    const c = people.get(p.author);
    if (c.kind === 'group') {
      addTo(c, p.source === 'chat' ? 'chatPosts' : 'docPosts');
      if (!movers.has(p.author)) addTo(c, p.source === 'chat' ? 'notMovedChatPosts' : 'notMovedDocPosts');
    } else if (c.kind === 'mobile') notes.mobilePosts[p.source]++;
    else notes.unknownPosts[p.source]++;
  }

  return { period, days, groups, fineBands, notes, participants, generatedAt: new Date(now).toISOString() };
}

// ─── 時間の流れ（ヒートマップ・割合の推移・個人の推移） ───

const NUM_BANDS = 20; // 仕切りの丸（テロメア）と同じ帯の数（1つの帯が5%。グループの境目が帯の切れ目に重なる）
const BIN_CANDIDATES_MIN = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360];
const TARGET_BINS = 60;
const MIN_MS = 60 * 1000;

/** ratio(ドキュメント側) → 0〜19 の帯番号（上端=チャット100% が 0） */
function bandIndexOfRatio(docRatio) {
  return Math.min(NUM_BANDS - 1, Math.max(0, Math.floor(docRatio * NUM_BANDS)));
}

/** 時間の幅に合わせて、区切りの長さ（分）を選ぶ（60本前後になるように） */
function chooseBinMs(spanMs) {
  const roughMin = spanMs / TARGET_BINS / MIN_MS;
  const m = BIN_CANDIDATES_MIN.find((c) => c >= roughMin) ?? BIN_CANDIDATES_MIN[BIN_CANDIDATES_MIN.length - 1];
  return m * MIN_MS;
}
const round2 = (v) => Math.round(v * 100) / 100;

/**
 * 1日の中の時間の流れを計算する（純粋な関数）。
 * - bins：区切りごとの「平均人数」。帯（20）とグループ（5）ごと。スマホと比率不明は別に数える。
 *   平均人数 = その区切りの中にいた時間の合計 ÷ 区切りの長さ
 * - people：includePeople のときだけ。1人ずつの区間（名前つき。管理者用）
 */
function computeTimeline({ actionLogs, systemLogs, period, now = Date.now(), includePeople = false, excludeUsers = [], excludeMobile = false }) {
  if (!isDateKey(period)) throw new Error('period must be YYYY-MM-DD');
  const day = jstDayRange(period);
  const timelines = buildTimelines(actionLogs, systemLogs, { until: Math.min(now, day.to) });
  for (const name of excludeUsers) timelines.delete(name);
  if (excludeMobile) {
    for (const [name, segs] of timelines) if (usedMobile(segs, day.from, day.to)) timelines.delete(name);
  }

  // この日に人がいた範囲（最初に来た時刻〜最後に帰った時刻）
  let from = Infinity;
  let to = -Infinity;
  for (const segs of timelines.values()) {
    for (const s of segs) {
      const a = Math.max(s.start, day.from);
      const b = Math.min(s.end, day.to);
      if (b > a) {
        from = Math.min(from, a);
        to = Math.max(to, b);
      }
    }
  }
  if (from === Infinity) return { period, range: null, binMs: 0, bins: [], people: includePeople ? [] : undefined };

  const binMs = chooseBinMs(to - from);
  from = Math.floor(from / binMs) * binMs; // 区切りのよい時刻にそろえる
  const count = Math.ceil((to - from) / binMs);
  const bins = Array.from({ length: count }, (_, i) => ({
    start: from + i * binMs,
    bands: new Array(NUM_BANDS).fill(0),
    groups: [0, 0, 0, 0, 0],
    unknown: 0,
    mobile: 0,
  }));

  for (const segs of timelines.values()) {
    for (const s of segs) {
      const a = Math.max(s.start, from);
      const b = Math.min(s.end, from + count * binMs);
      if (b <= a) continue;
      for (let i = Math.floor((a - from) / binMs); i < count && from + i * binMs < b; i++) {
        const bs = from + i * binMs;
        const share = (Math.min(b, bs + binMs) - Math.max(a, bs)) / binMs;
        if (share <= 0) continue;
        const bin = bins[i];
        if (s.device === 'mobile') bin.mobile += share;
        else if (s.ratio === null) bin.unknown += share;
        else {
          bin.bands[bandIndexOfRatio(s.ratio)] += share;
          bin.groups[groupIndexOfRatio(s.ratio)] += share;
        }
      }
    }
  }
  for (const bin of bins) {
    bin.bands = bin.bands.map(round2);
    bin.groups = bin.groups.map(round2);
    bin.unknown = round2(bin.unknown);
    bin.mobile = round2(bin.mobile);
  }

  let people;
  if (includePeople) {
    const posts = extractPosts(actionLogs).filter((p) => p.t >= day.from && p.t < day.to);
    people = [];
    for (const [name, segs] of timelines) {
      const inDay = segs
        .map((s) => ({ start: Math.max(s.start, day.from), end: Math.min(s.end, day.to), ratio: s.ratio, device: s.device }))
        .filter((s) => s.end > s.start);
      if (inDay.length === 0) continue;
      const c = classifyPerson(inDay, day.from, day.to);
      people.push({
        name,
        group: c.kind === 'group' ? c.index : c.kind, // 0〜4 / 'mobile' / 'unknown'
        chatPosts: posts.filter((p) => p.author === name && p.source === 'chat').length,
        docPosts: posts.filter((p) => p.author === name && p.source === 'doc').length,
        segments: inDay.map((s) => ({ ...s, group: s.device === 'mobile' || s.ratio === null ? null : groupIndexOfRatio(s.ratio) })),
      });
    }
    people.sort((x, y) => x.name.localeCompare(y.name, 'ja'));
  }

  return { period, range: { from, to: from + count * binMs }, binMs, bins, people };
}

// ─── DBから読む ───────────────────────────────────────────

/** DBから、集計に使うログを読む */
async function fetchRoomLogs({ UserActionLog, SystemLog }, docId) {
  const [actionLogs, systemLogs] = await Promise.all([
    UserActionLog.find(
      { docId, type: { $in: [...RATIO_LOG_TYPES, ...POST_LOG_TYPES] } },
      // actionDetails は、古いログでジャンプによる仕切りの移動を見分けるために読む
      { _id: 0, type: 1, author: 1, timestamp: 1, before: 1, after: 1, targetId: 1, contentPreview: 1, actionDetails: 1 }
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
  return { actionLogs, systemLogs };
}

/** DBからログを読み、サマリーを返す（excludeUsers・excludeMobile・includeParticipants は管理者のときだけ渡す） */
async function getRoomSummary(models, docId, period = 'all', { excludeUsers = [], excludeMobile = false, includeParticipants = false } = {}) {
  const { actionLogs, systemLogs } = await fetchRoomLogs(models, docId);
  return computeSummary({ actionLogs, systemLogs, period, excludeUsers, excludeMobile, includeParticipants });
}

/** DBからログを読み、1日の時間の流れを返す（includePeople・excludeUsers・excludeMobile は管理者のときだけ渡す） */
async function getRoomTimeline(models, docId, period, { includePeople = false, excludeUsers = [], excludeMobile = false } = {}) {
  const { actionLogs, systemLogs } = await fetchRoomLogs(models, docId);
  return computeTimeline({ actionLogs, systemLogs, period, includePeople, excludeUsers, excludeMobile });
}

module.exports = {
  GROUPS,
  NUM_BANDS,
  FINE_BANDS,
  groupIndexOfRatio,
  fineBandIndexOfRatio,
  groupIndexOfFineBand,
  bandIndexOfRatio,
  chooseBinMs,
  computeTimeline,
  getRoomTimeline,
  jstDateKey,
  jstDayRange,
  isDateKey,
  parsePeriod,
  buildTimelines,
  classifyPerson,
  isOwnMove,
  collectMovers,
  extractPosts,
  listDays,
  computeSummary,
  getRoomSummary,
};
