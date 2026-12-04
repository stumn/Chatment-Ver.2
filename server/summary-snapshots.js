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
async function saveSnapshot({ SummarySnapshot, Room }, { docId, source, note = '', reason = '', change = null, live }) {
  const room = await Room.findOne({ docId }).select('_id');
  return SummarySnapshot.create({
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
 * 自動検知を始める。
 * getLive(docId) → { bands, groups }、listDocs() → 今仕切りの記録があるルームの docId 一覧
 */
function startAutoSnapshot({ SummarySnapshot, Room, getLive, listDocs, config = AUTO_SNAPSHOT }) {
  const detector = createDetector(config);
  const timer = setInterval(async () => {
    for (const docId of listDocs()) {
      // 1つのルームで思わぬエラーが起きても、他のルームの検知は続ける
      try {
        const live = getLive(docId);
        const result = detector.check(docId, live, Date.now());
        if (!result.save) continue;
        const room = await Room.findOne({ docId }).select('status');
        if (!room || room.status !== 'open') continue;
        await saveSnapshot({ SummarySnapshot, Room }, {
          docId,
          source: 'auto',
          reason: `分布が大きく変わりました（変化量 ${Math.round(result.change * 100)}%）`,
          change: Number(result.change.toFixed(3)),
          live,
        });
        console.log(`[Snapshot] Auto summary snapshot saved for "${docId}" (change ${result.change.toFixed(2)})`);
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

module.exports = { AUTO_SNAPSHOT, toShares, distributionChange, createDetector, saveSnapshot, startAutoSnapshot };
