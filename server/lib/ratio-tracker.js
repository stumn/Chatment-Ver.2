const { groupIndexOfRatio } = require('../summary');

/** 帯の数（1つの帯が5%）。丸（Telomere）・サマリーと同じ */
const NUM_BANDS = 20;

const clamp01 = (v) => Math.max(0, Math.min(1, v));

/**
 * 参加者ごとの仕切りの位置（ratio）をメモリに覚えておく。
 * 丸の共有（ratioChange / ratioDelta の配信）とスナップショットで使う。
 *
 * 配信は差分で行う。前回の配信から変わった人（位置が動いた人・いなくなった人）を
 * ルームごとに覚えておき、takeChanges で取り出す。全員の一覧（ratios）を送るのは
 * 入室したときなど、ブラウザが一覧を持っていないときだけにする。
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
    /** docId -> Map<socketId, ratio | null>（前回の配信からの変化。null はいなくなった人） */
    this.changes = new Map();
  }

  /**
   * 位置を記録する。切断の猶予中だった場合は、集計から外す予定を取り消す。
   * 別のルームから移ってきた場合は、前のルームの docId を返す（前のルームにも配信が要る）。
   */
  set(socketId, docId, ratio) {
    const existing = this.entries.get(socketId);
    if (existing) {
      this.cancelRemoval(socketId);
      const prevDocId = existing.docId;
      const changed = existing.ratio !== ratio || prevDocId !== docId;
      existing.ratio = ratio;
      if (prevDocId !== docId) {
        this.unindex(socketId, prevDocId);
        this.recordChange(prevDocId, socketId, null);
        existing.docId = docId;
        this.index(socketId, docId);
      }
      if (changed) this.recordChange(docId, socketId, ratio);
      return prevDocId !== docId ? prevDocId : null;
    }
    this.entries.set(socketId, { ratio, docId, disconnectTimer: null });
    this.index(socketId, docId);
    this.recordChange(docId, socketId, ratio);
    return null;
  }

  has(socketId) {
    return this.entries.has(socketId);
  }

  /** その接続の今の位置（0〜1）。記録がなければ null */
  ratioOf(socketId) {
    const entry = this.entries.get(socketId);
    return entry && typeof entry.ratio === 'number' && !Number.isNaN(entry.ratio) ? entry.ratio : null;
  }

  /** 記録を消す。消したならそのルームの docId、記録がなければ null を返す */
  delete(socketId) {
    const entry = this.entries.get(socketId);
    if (!entry) return null;
    if (entry.disconnectTimer) clearTimeout(entry.disconnectTimer);
    this.entries.delete(socketId);
    this.unindex(socketId, entry.docId);
    this.recordChange(entry.docId, socketId, null);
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
   * 前回取り出してからの変化を取り出す（取り出した分は消える）。変化がなければ null。
   * set: { socketId: ratio }（動いた人・新しく来た人）、removed: [socketId]（いなくなった人）
   */
  takeChanges(docId) {
    const pending = this.changes.get(docId);
    if (!pending) return null;
    this.changes.delete(docId);
    const set = {};
    const removed = [];
    for (const [socketId, ratio] of pending) {
      if (ratio === null) removed.push(socketId);
      else set[socketId] = ratio;
    }
    return { set, removed };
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

  recordChange(docId, socketId, ratio) {
    if (!docId) return;
    let pending = this.changes.get(docId);
    if (!pending) {
      pending = new Map();
      this.changes.set(docId, pending);
    }
    pending.set(socketId, ratio);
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
