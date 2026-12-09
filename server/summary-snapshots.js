/**
 * サマリーのスナップショット（ある瞬間の仕切りの分布を保存する）
 *
 * - 手動：管理者がサマリー画面のボタンで保存する
 * - 自動：分布が大きく変わり、その状態がしばらく続いたときに保存する
 *
 * 「今の分布」は、サーバーのメモリにある仕切りの位置（丸の共有と同じもの）から作る。
 * 人数だけを保存し、名前は持たない。
 */

/** 自動検知の設定（必要に応じて調整する） */
const AUTO_SNAPSHOT = {
  CHECK_INTERVAL_MS: 10 * 1000, // 何秒ごとに分布を確かめるか
  MIN_PEOPLE: 3, // これより少ない人数のときは判定しない
  CHANGE_THRESHOLD: 0.3, // 「大きな変化」とみなす変化量（0〜1。下の distributionChange）
  STABLE_CHECKS: 2, // 変化が何回続けて見えたら保存するか（ドラッグ途中の一瞬を拾わないため）
  COOLDOWN_MS: 3 * 60 * 1000, // 自動保存のあと、次の自動保存まで空ける時間
};

/**
 * 一定間隔の保存の設定。
 * 「丸を見たあとに自分の仕切りが動いたか」をあとで調べるため、分布の変化に関係なく決まった間隔で残す。
 * 環境変数 SUMMARY_SNAPSHOT_INTERVAL_MS で変えられる（既定は1分）。0 にすると止める。
 */
const INTERVAL_SNAPSHOT_MS = (() => {
  const raw = process.env.SUMMARY_SNAPSHOT_INTERVAL_MS;
  if (raw === undefined || raw === '') return 60 * 1000;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 60 * 1000;
})();

const { describeActivity } = require('./lib/activity');

/** 人数の配列 → 割合の配列 */
function toShares(groups) {
  const total = groups.reduce((a, b) => a + b, 0);
  return total > 0 ? groups.map((g) => g / total) : groups.map(() => 0);
}

/**
 * 2つの分布の変化量（0〜1）。
 * 5グループの割合の差の絶対値を足して半分にしたもの。
 * 例：全員が「チャットだけ」→ 全員が「ドキュメントだけ」なら 1、半分が移ったら 0.5。
 */
function distributionChange(sharesA, sharesB) {
  return sharesA.reduce((sum, a, i) => sum + Math.abs(a - sharesB[i]), 0) / 2;
}

/**
 * 自動検知の判定（純粋な状態機械。保存はしない）。
 * check(docId, live, now) を定期的に呼ぶと、保存すべきときに { save: true, change } を返す。
 */
function createDetector(config = AUTO_SNAPSHOT) {
  const state = new Map(); // docId -> { baseline, pending, lastAutoAt }

  function check(docId, live, now) {
    const total = live.groups.reduce((a, b) => a + b, 0);
    let s = state.get(docId);
    if (!s) {
      s = { baseline: null, pending: 0, lastAutoAt: -Infinity };
      state.set(docId, s);
    }
    if (total < config.MIN_PEOPLE) {
      s.pending = 0;
      return { save: false };
    }
    const shares = toShares(live.groups);
    if (!s.baseline) {
      // 最初に見た分布を「基準」にする（ここでは保存しない）
      s.baseline = shares;
      return { save: false };
    }
    const change = distributionChange(s.baseline, shares);
    if (change < config.CHANGE_THRESHOLD) {
      s.pending = 0;
      return { save: false, change };
    }
    s.pending++;
    if (s.pending < config.STABLE_CHECKS || now - s.lastAutoAt < config.COOLDOWN_MS) {
      return { save: false, change };
    }
    s.baseline = shares;
    s.pending = 0;
    s.lastAutoAt = now;
    return { save: true, change };
  }

  /** 手動で保存したときは、その分布を新しい基準にする */
  function resetBaseline(docId, live) {
    const total = live.groups.reduce((a, b) => a + b, 0);
    const s = state.get(docId) || { baseline: null, pending: 0, lastAutoAt: -Infinity };
    s.baseline = total > 0 ? toShares(live.groups) : null;
    s.pending = 0;
    state.set(docId, s);
  }

  return { check, resetBaseline };
}

/** スナップショットを1件保存する */
async function saveSnapshot({ SummarySnapshot, Room }, { docId, source, note = '', reason = '', change = null, live, presence = null, trigger = null, metrics = null }) {
  const room = await Room.findOne({ docId }).select('_id');
  return SummarySnapshot.create({
    ...(trigger ? { trigger } : {}),
    ...(metrics ? { metrics } : {}),
    ...(presence ? { connected: presence.connected, mobile: presence.mobile } : {}),
    docId,
    roomId: room ? room._id.toString() : null,
    source,
    note: String(note).slice(0, 200),
    reason,
    bands: live.bands,
    groups: live.groups,
    total: live.groups.reduce((a, b) => a + b, 0),
    change,
  });
}

/**
 * 自動検知を始める。10秒ごとに次の2つを確かめ、当てはまったら保存する。
 * - 仕切りの分布が大きく変わった（trigger: 'ratio'）
 * - 投稿・入室が多い（trigger: 'posts' | 'logins'。activity を渡したときだけ）
 * getLive(docId) → { bands, groups }、listDocs() → 確かめるルームの docId 一覧
 * activity：lib/activity.js の createActivityDetector の戻り値（投稿・入室を記録しているもの）
 */
function startAutoSnapshot({ SummarySnapshot, Room, getLive, listDocs, activity = null, config = AUTO_SNAPSHOT }) {
  const detector = createDetector(config);
  const timer = setInterval(async () => {
    const docIds = new Set([...listDocs(), ...(activity ? activity.docIds() : [])]);
    for (const docId of docIds) {
      // 1つのルームで思わぬエラーが起きても、他のルームの検知は続ける
      try {
        const now = Date.now();
        const live = getLive(docId);
        const found = [];
        const result = detector.check(docId, live, now);
        if (result.save) {
          found.push({
            trigger: 'ratio',
            reason: `分布が大きく変わりました（変化量 ${Math.round(result.change * 100)}%）`,
            change: Number(result.change.toFixed(3)),
          });
        }
        // 投稿・入室の最低件数は、ルームの想定参加者数から決める
        const roomInfo = activity ? await Room.findOne({ docId }).select('status expectedParticipants') : null;
        for (const hit of activity ? activity.check(docId, now, { expected: roomInfo?.expectedParticipants }) : []) {
          found.push({
            trigger: hit.kind,
            reason: describeActivity(hit),
            metrics: { count: hit.count, baseline: hit.baseline, threshold: hit.threshold },
          });
        }
        if (found.length === 0) continue;
        const room = await Room.findOne({ docId }).select('status');
        if (!room || room.status !== 'open') continue;
        for (const f of found) {
          await saveSnapshot({ SummarySnapshot, Room }, { docId, source: 'auto', live, ...f });
          console.log(`[Snapshot] Auto summary snapshot saved for "${docId}" (${f.reason})`);
        }
      } catch (err) {
        console.error('[Snapshot] Failed to save auto summary snapshot:', err.message);
      }
    }
  }, config.CHECK_INTERVAL_MS);
  timer.unref?.(); // これがあってもサーバーを終了できるように

  return {
    stop: () => clearInterval(timer),
    resetBaseline: detector.resetBaseline,
  };
}

/** 次の区切りの時刻（ちょうど intervalMs の倍数。1分ごとなら毎分0秒） */
function nextSlot(now, intervalMs) {
  return (Math.floor(now / intervalMs) + 1) * intervalMs;
}

/**
 * 一定間隔の保存を始める。分布が変わっていなくても、区切りの時刻ごとに保存する。
 * - getLive(docId) → { bands, groups }（今の仕切りの分布）
 * - getPresence(docId) → { connected, mobile }（今の接続数）
 * - listDocs() → 今、接続中の人か仕切りの記録があるルームの docId 一覧
 * - 開いている（open）ルームで、だれかいるときだけ保存する
 */
function startIntervalSnapshot({ SummarySnapshot, Room, getLive, getPresence, listDocs, intervalMs = INTERVAL_SNAPSHOT_MS }) {
  if (!intervalMs || intervalMs <= 0) return { stop: () => {}, intervalMs: 0 };
  let timer = null;
  let stopped = false;

  async function tick() {
    for (const docId of listDocs()) {
      try {
        const live = getLive(docId);
        const presence = getPresence(docId);
        const total = live.groups.reduce((a, b) => a + b, 0);
        if (total === 0 && presence.connected === 0) continue;
        const room = await Room.findOne({ docId }).select('status');
        if (!room || room.status !== 'open') continue;
        await saveSnapshot({ SummarySnapshot, Room }, { docId, source: 'interval', live, presence });
      } catch (err) {
        console.error('[Snapshot] Failed to save interval summary snapshot:', err.message);
      }
    }
  }

  // setInterval だと少しずつずれるので、毎回「次の区切り」までの時間を計り直す
  function schedule() {
    if (stopped) return;
    const now = Date.now();
    timer = setTimeout(async () => {
      await tick();
      schedule();
    }, nextSlot(now, intervalMs) - now);
    timer.unref?.();
  }
  schedule();

  return {
    stop: () => { stopped = true; clearTimeout(timer); },
    intervalMs,
    /** テスト用：今すぐ1回保存する */
    tick,
  };
}

module.exports = { AUTO_SNAPSHOT, INTERVAL_SNAPSHOT_MS, nextSlot, startIntervalSnapshot, toShares, distributionChange, createDetector, saveSnapshot, startAutoSnapshot };
