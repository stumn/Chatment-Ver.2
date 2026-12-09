/**
 * 投稿・入室が多いときの検知（スナップショットの自動保存に使う）。
 *
 * - 投稿：チャットの送信と、ドキュメントの行に初めて本文が入ったとき（サマリーの extractPosts と同じ数え方）
 * - 入室：ルームに入った人（同じ名前は、窓の中で1人と数える。つなぎ直しを重ねて数えないため）
 *
 * 「多い」の判定：直近 WINDOW_MS の件数が、次の両方を満たしたとき
 *   1. 最低件数以上（人が少ないときに、少しの投稿を「多い」としないため）。
 *      最低件数はルームの想定参加者数から決める：max(base, 想定参加者数 × perPerson)
 *      例）想定100人 → 投稿は3分で15件、入室は3分で10人
 *   2. 直前 BASELINE_MS の「窓あたりの平均」の RATIO 倍以上（いつも多いルームで、ふだんの量を「多い」としないため）
 * 入室は、REJOIN_GRACE_MS 以内に出ていった人が戻ってきた場合は数えない
 * （Wi-Fi が切れて全員がつなぎ直したときに「入室が多い」と記録しないため）。
 * 1回記録したら、件数がしきい値を下回るまでは同じ種類を記録しない（1つの山で1回）。さらに MIN_GAP_MS は空ける。
 *
 * 記録はサーバーのメモリだけに持つ（再起動すると、ふだんの量はまた0から数える）。
 */

const ACTIVITY = {
  WINDOW_MS: 3 * 60 * 1000, // 直近何分の件数を見るか
  BASELINE_MS: 30 * 60 * 1000, // 「ふだん」として比べる長さ
  // 最低件数：max(base, 想定参加者数 × perPerson)。想定参加者数が分からないときは base
  MIN_COUNT: {
    posts: { base: 5, perPerson: 0.15 },
    logins: { base: 5, perPerson: 0.1 },
  },
  RATIO: 2, // ふだんの何倍で「多い」とするか
  MIN_GAP_MS: 3 * 60 * 1000, // 同じ種類の記録どうしを空ける時間
  REJOIN_GRACE_MS: 10 * 60 * 1000, // 出ていってから、この時間内に戻ったら入室と数えない
};

/** 最低件数（想定参加者数に合わせる） */
function minCountOf(kind, expected, config = ACTIVITY) {
  const { base, perPerson } = config.MIN_COUNT[kind];
  return typeof expected === 'number' && expected > 0 ? Math.max(base, Math.ceil(expected * perPerson)) : base;
}

const KINDS = ['posts', 'logins'];

const hasText = (s) => typeof s === 'string' && s.replace(/[\s　]+/g, '').length > 0;
const isValidAuthor = (a) => typeof a === 'string' && a !== '' && a !== 'unknown' && a !== 'admin';

/**
 * 操作ログが「新しい投稿」かどうかを判定する（ルームごと・ブロックごとに1回だけ true）。
 * サマリーの extractPosts と同じ数え方にする。
 */
function createPostCounter() {
  const seen = new Map(); // docId -> Set(blockId)

  return function isNewPost(docId, author, action) {
    if (!docId || !isValidAuthor(author) || !action) return false;
    const id = action.targetId ? String(action.targetId) : '';
    let set = seen.get(docId);
    if (!set) {
      set = new Set();
      seen.set(docId, set);
    }
    if (action.type === 'chat') {
      if (!id) return true;
      if (set.has(id)) return false;
      set.add(id);
      return true;
    }
    if (action.type !== 'doc-add' && action.type !== 'doc-edit') return false;
    // ドキュメント側：チャットのブロック（chat-）の編集は数えない
    if (!id || id.startsWith('chat-') || set.has(id)) return false;
    // 編集は「空の行に初めて本文が入った」ときだけ数える
    // （メモリの記録はサーバーの再起動で消えるため、以前からある行の編集を新しい投稿と数えないように）
    const filled = action.type === 'doc-add'
      ? hasText(action.contentPreview)
      : hasText(action.after?.text) && !hasText(action.before?.text);
    if (!filled) return false;
    set.add(id);
    return true;
  };
}

/** 入室は同じ名前を1人と数え、投稿は件数をそのまま数える */
function countIn(events, kind, from, to) {
  if (kind === 'logins') {
    const names = new Set();
    for (const e of events) if (e.t >= from && e.t < to) names.add(e.key);
    return names.size;
  }
  let n = 0;
  for (const e of events) if (e.t >= from && e.t < to) n++;
  return n;
}

/**
 * 検知の本体（純粋な状態機械。保存はしない）。
 * record(docId, kind, now, key) で出来事を足し、check(docId, now) を定期的に呼ぶと、
 * 記録すべき種類の一覧 [{ kind, count, baseline, threshold }] を返す。
 */
function createActivityDetector(config = ACTIVITY) {
  const rooms = new Map(); // docId -> { firstAt, events: { posts: [], logins: [] }, armed, lastAt }

  function roomOf(docId, now) {
    let r = rooms.get(docId);
    if (!r) {
      r = {
        firstAt: now,
        events: { posts: [], logins: [] },
        armed: { posts: true, logins: true },
        lastAt: { posts: -Infinity, logins: -Infinity },
        lastLeftAt: new Map(), // 名前 -> 最後に出ていった時刻
      };
      rooms.set(docId, r);
    }
    return r;
  }

  /**
   * 出来事を足す。kind: 'posts' | 'logins' | 'leave'（出ていった。入室の数え方にだけ使う）
   * key：入室・退室では名前
   */
  function record(docId, kind, now, key = '') {
    if (!docId) return;
    if (kind === 'leave') {
      if (key) roomOf(docId, now).lastLeftAt.set(key, now);
      return;
    }
    if (!KINDS.includes(kind)) return;
    const r = roomOf(docId, now);
    if (kind === 'logins' && key) {
      const left = r.lastLeftAt.get(key);
      if (left !== undefined && now - left <= config.REJOIN_GRACE_MS) return; // つなぎ直し
    }
    r.events[kind].push({ t: now, key });
  }

  /** expected：ルームの想定参加者数（最低件数を決めるのに使う） */
  function check(docId, now, { expected } = {}) {
    const r = rooms.get(docId);
    if (!r) return [];
    const windowStart = now - config.WINDOW_MS;
    const baselineStart = Math.max(r.firstAt, windowStart - config.BASELINE_MS);
    const found = [];
    for (const kind of KINDS) {
      // 古い出来事は捨てる
      const events = r.events[kind].filter((e) => e.t >= windowStart - config.BASELINE_MS);
      r.events[kind] = events;

      const count = countIn(events, kind, windowStart, now + 1);
      // ふだんの量：直前の期間（ルームを見始めてからが短ければ、その分だけ）の、窓あたりの平均
      const baselineSpan = windowStart - baselineStart;
      const baseline = baselineSpan >= config.WINDOW_MS
        ? countIn(events, kind, baselineStart, windowStart) / (baselineSpan / config.WINDOW_MS)
        : 0;
      const threshold = Math.max(minCountOf(kind, expected, config), Math.ceil(config.RATIO * baseline));

      if (count < threshold) {
        r.armed[kind] = true; // 山が終わったので、次の山を記録できる
        continue;
      }
      if (!r.armed[kind] || now - r.lastAt[kind] < config.MIN_GAP_MS) continue;
      r.armed[kind] = false;
      r.lastAt[kind] = now;
      found.push({ kind, count, baseline: Number(baseline.toFixed(2)), threshold });
    }
    return found;
  }

  /** 出来事の記録があるルームの一覧 */
  function docIds() {
    return [...rooms.keys()];
  }

  return { record, check, docIds };
}

/** 記録の理由の文 */
function describeActivity({ kind, count, baseline }, config = ACTIVITY) {
  const minutes = Math.round(config.WINDOW_MS / 60000);
  const head = kind === 'posts'
    ? `投稿が多くなりました（直近${minutes}分で${count}件`
    : `入室が多くなりました（直近${minutes}分で${count}人`;
  const times = baseline > 0 ? `。ふだんの約${(count / baseline).toFixed(1)}倍` : '';
  return `${head}${times}）`;
}

module.exports = { ACTIVITY, minCountOf, createPostCounter, createActivityDetector, describeActivity };
