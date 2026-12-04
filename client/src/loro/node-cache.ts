import type { LoroDoc, LoroEvent, LoroMap } from 'loro-crdt';
import type { AuthorInfo, StreamNode, StreamNodeWithIndex } from '../types';
import { getStream, readNode } from './schema';

/** 並びの変化で新しく入った位置（あとで読む） */
const NEEDS_READ: unique symbol = Symbol('needs-read');

/**
 * 画面に渡すブロックの一覧を、変わったところだけ読み直して作る。
 *
 * 以前は、誰かの変更が1件届くたびに文書の全ブロックを読み直していた（getAllNodes）。
 * そのたびに全ブロックが新しいオブジェクトになり、リアクションの入れ物も作り直されるため、
 * 描画を減らす比べ方（React.memo）をすり抜けて、全投稿・全行が描き直されていた。
 * 200人・300件の測定では、これがブラウザの重さのほとんどを占めていた。
 *
 * ここでは Loro の変更通知（doc.subscribe のイベント）を使い、
 * - 並びの変化（追加・削除・移動）は、一覧の差分（delta）をそのまま当てはめる
 * - 中身の変化は、イベントの path（['stream', 位置, ...]）から、そのブロックだけを読み直す
 * - 読み直しても中身が同じなら、前のオブジェクトを使い回す（描き直さない）
 * 位置だけが変わったブロックは、index だけを変えた新しい入れ物にする。
 *
 * 想定外の形のイベントが来たときや、数が合わないときは、全部を読み直す（中身が同じものは使い回す）。
 */
export class NodeCache {
  private readonly doc: LoroDoc;
  /** stream の位置ごとのブロック。チャット・ドキュメント以外は null、読み直しが要る位置は NEEDS_READ */
  private slots: Array<StreamNodeWithIndex | null | typeof NEEDS_READ> = [];
  private nodes: StreamNodeWithIndex[] = [];
  private built = false;

  constructor(doc: LoroDoc) {
    this.doc = doc;
  }

  /** 今の一覧 */
  current(): StreamNodeWithIndex[] {
    return this.nodes;
  }

  /** 全部を読み直す。中身が前と同じブロックは、前のオブジェクトを使い回す */
  rebuild(): StreamNodeWithIndex[] {
    const prevById = new Map(this.nodes.map((n) => [n.id, n]));
    const stream = getStream(this.doc);
    const length = stream.length;
    const slots: Array<StreamNodeWithIndex | null> = new Array(length);
    for (let i = 0; i < length; i++) {
      const next = readNode(stream.get(i) as LoroMap, i);
      slots[i] = next ? share(prevById.get(next.id), next) : null;
    }
    return this.commit(slots);
  }

  /** doc.subscribe で届いたイベントを当てはめる */
  applyEvents(events: LoroEvent[]): StreamNodeWithIndex[] {
    if (!this.built) return this.rebuild();
    const stream = getStream(this.doc);
    const streamId = stream.id;

    const slots = this.slots.slice();
    const dirty = new Set<number>();
    let structural = false;

    for (const event of events) {
      if (event.target === streamId) {
        if (event.diff.type !== 'list') return this.rebuild();
        structural = true;
        let pos = 0;
        for (const op of event.diff.diff) {
          if ('retain' in op && typeof op.retain === 'number') {
            pos += op.retain;
          } else if ('delete' in op && typeof op.delete === 'number') {
            slots.splice(pos, op.delete);
          } else if ('insert' in op && Array.isArray(op.insert)) {
            slots.splice(pos, 0, ...op.insert.map((): typeof NEEDS_READ => NEEDS_READ));
            pos += op.insert.length;
          } else {
            return this.rebuild();
          }
        }
      } else {
        // path はイベントが届いた時点（変更のあと）の位置。['stream', 位置, ...]
        const [root, index] = event.path;
        if (root === 'stream' && typeof index === 'number') dirty.add(index);
      }
    }

    if (!structural && dirty.size === 0) return this.nodes;
    if (slots.length !== stream.length) return this.rebuild();

    // 移動してきたブロックも、前の中身と比べて使い回せるように
    const prevById = structural ? new Map(this.nodes.map((n) => [n.id, n])) : null;
    let changed = false;
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (slot === NEEDS_READ || dirty.has(i) || (slot && slot.index !== i && isPositionalId(slot))) {
        const next = readNode(stream.get(i) as LoroMap, i);
        const prev = slot && slot !== NEEDS_READ ? slot : (next ? prevById?.get(next.id) : undefined);
        const shared = next ? share(prev, next) : null;
        if (shared !== slot) changed = true;
        slots[i] = shared;
      } else if (slot && slot.index !== i) {
        slots[i] = { ...slot, index: i };
        changed = true;
      }
    }
    if (!changed && !structural) return this.nodes;
    return this.commit(slots as Array<StreamNodeWithIndex | null>);
  }

  private commit(slots: Array<StreamNodeWithIndex | null>): StreamNodeWithIndex[] {
    this.slots = slots;
    this.nodes = slots.filter((s): s is StreamNodeWithIndex => s !== null);
    this.built = true;
    return this.nodes;
  }
}


/** blockId を持たない古いブロックは、位置から仮の ID を作っている（readNode）。位置が変わったら読み直す */
function isPositionalId(entry: StreamNodeWithIndex): boolean {
  const { type, timestamp } = entry.node;
  return entry.id === `${type}-${timestamp}-${entry.index}`;
}

/**
 * 読み直したブロック next を、前のブロック prev と比べ、同じ部分は前のオブジェクトを使う。
 * 全部同じなら prev そのものを返す（React.memo の比べ方で、描き直しが起きない）。
 */
function share(prev: StreamNodeWithIndex | undefined, next: StreamNodeWithIndex): StreamNodeWithIndex {
  if (!prev || prev.id !== next.id) return next;
  const node = shareNode(prev.node, next.node);
  const sameContainers = prev.loroMap.id === next.loroMap.id && prev.loroText?.id === next.loroText?.id;
  if (node === prev.node && prev.index === next.index && sameContainers) return prev;
  return {
    ...next,
    node,
    // 入れ物（LoroMap・LoroText）が同じなら、前の参照を使う
    loroMap: sameContainers ? prev.loroMap : next.loroMap,
    loroText: sameContainers ? prev.loroText : next.loroText,
  };
}

function shareNode(prev: StreamNode, next: StreamNode): StreamNode {
  const author = sameAuthor(prev.author, next.author) ? prev.author : next.author;
  const reactions = shallowEqual(prev.reactions, next.reactions) ? prev.reactions : next.reactions;
  const emojiReactions = shallowEqual(prev.emojiReactions, next.emojiReactions) ? prev.emojiReactions : next.emojiReactions;
  const subAuthors = sameAuthors(prev.subAuthors, next.subAuthors) ? prev.subAuthors : next.subAuthors;
  if (
    prev.type === next.type &&
    prev.content === next.content &&
    prev.blockId === next.blockId &&
    prev.timestamp === next.timestamp &&
    prev.emphasis === next.emphasis &&
    prev.heading === next.heading &&
    prev.indent === next.indent &&
    author === prev.author &&
    reactions === prev.reactions &&
    emojiReactions === prev.emojiReactions &&
    subAuthors === prev.subAuthors
  ) {
    return prev;
  }
  return { ...next, author, reactions, emojiReactions, subAuthors } as StreamNode;
}

function sameAuthor(a: AuthorInfo, b: AuthorInfo): boolean {
  return a.displayName === b.displayName && a.realName === b.realName && a.userId === b.userId;
}

function sameAuthors(a: AuthorInfo[] | undefined, b: AuthorInfo[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((x, i) => sameAuthor(x, b[i]));
}

function shallowEqual<T>(a: Record<string, T> | undefined, b: Record<string, T> | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ak = Object.keys(a);
  if (ak.length !== Object.keys(b).length) return false;
  return ak.every((k) => Object.prototype.hasOwnProperty.call(b, k) && Object.is(a[k], b[k]));
}
