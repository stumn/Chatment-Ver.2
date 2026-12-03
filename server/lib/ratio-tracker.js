const { groupIndexOfRatio } = require('../summary');

/** 帯の数（1つの帯が5%）。丸（Telomere）・サマリーと同じ */
const NUM_BANDS = 20;

const clamp01 = (v) => Math.max(0, Math.min(1, v));

/**
 * 参加者ごとの仕切りの位置（ratio）をメモリに覚えておく。
 * 丸の共有（ratioChange の配信）とスナップショットで使う。
 *
 * 以前は socketId だけで引ける形だったため、1つのルームを数えるたびに
 * 全ルームの全員を走査していた。ルームごとの一覧も持ち、そのルームの人だけを見る。
 */
class RatioTracker {
  constructor() {
    /** socketId -> { ratio, docId, disconnectTimer } */
    this.entries = new Map();
    /** docId -> Set<socketId> */
    this.byDoc = new Map();
  }

  /** 位置を記録する。切断の猶予中だった場合は、集計から外す予定を取り消す */
  set(socketId, docId, ratio) {
    const existing = this.entries.get(socketId);
    if (existing) {
      this.cancelRemoval(socketId);
      existing.ratio = ratio;
      if (existing.docId !== docId) {
        this.unindex(socketId, existing.docId);
        existing.docId = docId;
        this.index(socketId, docId);
      }
      return;
    }
    this.entries.set(socketId, { ratio, docId, disconnectTimer: null });
    this.index(socketId, docId);
  }

  has(socketId) {
    return this.entries.has(socketId);
  }

  /** 記録を消す。消したならそのルームの docId、記録がなければ null を返す */
  delete(socketId) {
    const entry = this.entries.get(socketId);
    if (!entry) return null;
    if (entry.disconnectTimer) clearTimeout(entry.disconnectTimer);
    this.entries.delete(socketId);
    this.unindex(socketId, entry.docId);
    return entry.docId;
  }

  /** delayMs 後に記録を消す（切断後の猶予）。消したあと onRemoved(docId) を呼ぶ */
  scheduleRemoval(socketId, delayMs, onRemoved) {
    const entry = this.entries.get(socketId);
    if (!entry) return;
    this.cancelRemoval(socketId);
    entry.disconnectTimer = setTimeout(() => {
      entry.disconnectTimer = null;
      // 猶予中に別のルームへ移ったなどで記録が置き換わっていたら何もしない
      if (this.entries.get(socketId) !== entry) return;
      const docId = this.delete(socketId);
      if (docId) onRemoved(docId);
    }, delayMs);
  }

  cancelRemoval(socketId) {
    const entry = this.entries.get(socketId);
    if (entry?.disconnectTimer) {
      clearTimeout(entry.disconnectTimer);
      entry.disconnectTimer = null;
    }
  }

  /** ルームの全員の位置（ブラウザへ配る形） */
  ratios(docId) {
    const result = [];
    for (const socketId of this.byDoc.get(docId) || []) {
      const { ratio } = this.entries.get(socketId);
      if (typeof ratio === 'number') result.push({ id: socketId, ratio, docId });
    }
    return result;
  }

  /**
   * 今の分布（スナップショット用）。丸の共有と同じ人たち（PC表示の人）を数える。
   * bands: 20の帯ごとの人数、groups: 5グループごとの人数
   */
  distribution(docId) {
    const bands = new Array(NUM_BANDS).fill(0);
    const groups = [0, 0, 0, 0, 0];
    for (const { ratio } of this.ratios(docId)) {
      const clamped = clamp01(ratio);
      bands[Math.min(NUM_BANDS - 1, Math.floor(clamped * NUM_BANDS))]++;
      groups[groupIndexOfRatio(clamped)]++;
    }
    return { bands, groups };
  }

  /** 位置の記録があるルームの一覧 */
  docIds() {
    return [...this.byDoc.keys()];
  }

  index(socketId, docId) {
    if (!docId) return;
    let set = this.byDoc.get(docId);
    if (!set) {
      set = new Set();
      this.byDoc.set(docId, set);
    }
    set.add(socketId);
  }

  unindex(socketId, docId) {
    const set = this.byDoc.get(docId);
    if (!set) return;
    set.delete(socketId);
    if (set.size === 0) this.byDoc.delete(docId);
  }
}

module.exports = { RatioTracker, NUM_BANDS };
