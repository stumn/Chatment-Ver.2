/**
 * 「誰がどのブロックを編集中か」の記録。
 *
 * サーバーだけが知っていればよく、ほかの参加者には一切配らない。
 * 同じブロックを編集しようとした本人にだけ、「ほかの人が編集中かどうか」を返事する。
 * 1人が同時に編集するのは1ブロックだけなので、新しく押さえると前のブロックは解除する。
 */

/** この時間、操作がなければ編集中を解除したとみなす */
const EDIT_IDLE_MS = 60 * 1000;
const MAX_BLOCK_ID_LENGTH = 200;

function isValidBlockId(blockId) {
  return typeof blockId === 'string' && blockId.length > 0 && blockId.length <= MAX_BLOCK_ID_LENGTH;
}

class EditLockRegistry {
  constructor({ idleMs = EDIT_IDLE_MS } = {}) {
    this.idleMs = idleMs;
    /** docId -> Map(blockId -> { socketId, lastActive }) */
    this.locks = new Map();
    /** socketId -> { docId, blockIds: Set<blockId> } */
    this.held = new Map();
  }

  /** ほかの人が、操作が途切れずに編集中か */
  isHeldByOther(docId, blockId, socketId, now = Date.now()) {
    const entry = this.locks.get(docId)?.get(blockId);
    return !!entry && entry.socketId !== socketId && now - entry.lastActive <= this.idleMs;
  }

  /**
   * ブロックの編集中を記録する。ほかの人が編集中なら記録せず false を返す。
   * 押さえ直すたびに「最後に操作した時刻」も新しくなる。
   */
  claim(socketId, docId, blockId, now = Date.now()) {
    const mine = this.held.get(socketId);
    if (mine && mine.docId !== docId) this.releaseAll(socketId);
    if (this.isHeldByOther(docId, blockId, socketId, now)) return false;
    // 先に、ほかに押さえていたブロックを解除する。
    // （解除で記録が空になると入れ物ごと片付けられるので、入れ物はそのあとで取り出す）
    this.releaseAll(socketId, blockId);

    let map = this.locks.get(docId);
    if (!map) {
      map = new Map();
      this.locks.set(docId, map);
    }
    map.set(blockId, { socketId, lastActive: now });

    let held = this.held.get(socketId);
    if (!held) {
      held = { docId, blockIds: new Set() };
      this.held.set(socketId, held);
    }
    held.docId = docId;
    held.blockIds.add(blockId);
    return true;
  }

  /** 1つのブロックの編集中を解除する（本人が押さえているときだけ） */
  release(socketId, blockId) {
    const held = this.held.get(socketId);
    if (!held || !held.blockIds.has(blockId)) return;
    this.removeLock(held.docId, blockId, socketId);
    held.blockIds.delete(blockId);
    if (held.blockIds.size === 0) this.held.delete(socketId);
  }

  /** このソケットが押さえている編集中の記録をすべて解除する（exceptBlockId 以外） */
  releaseAll(socketId, exceptBlockId = null) {
    const held = this.held.get(socketId);
    if (!held) return;
    for (const blockId of [...held.blockIds]) {
      if (blockId === exceptBlockId) continue;
      this.removeLock(held.docId, blockId, socketId);
      held.blockIds.delete(blockId);
    }
    if (held.blockIds.size === 0) this.held.delete(socketId);
  }

  removeLock(docId, blockId, socketId) {
    const map = this.locks.get(docId);
    if (!map) return;
    if (map.get(blockId)?.socketId === socketId) map.delete(blockId);
    if (map.size === 0) this.locks.delete(docId);
  }
}

module.exports = { EditLockRegistry, isValidBlockId, EDIT_IDLE_MS, MAX_BLOCK_ID_LENGTH };
