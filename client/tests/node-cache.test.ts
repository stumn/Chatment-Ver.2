import { describe, expect, test } from 'vitest';
import { LoroDoc, LoroMap, type LoroEvent } from 'loro-crdt';
import {
  createDoc,
  getAllNodes,
  getStream,
  addChatNode,
  addDocNode,
  insertDocNodeAfter,
  moveNode,
  toggleEmojiReaction,
  addReaction,
  updateDocContent,
  deleteDocNode,
} from '../src/loro/schema';
import { NodeCache } from '../src/loro/node-cache';
import type { StreamNodeWithIndex } from '../src/types';

/** LoroMap・LoroText の入れ物は毎回別の参照になるので、id で比べる */
const plain = (nodes: StreamNodeWithIndex[]) =>
  nodes.map(({ node, id, index, loroMap, loroText }) => ({ node, id, index, map: loroMap.id, text: loroText?.id ?? null }));

const author = (n: number) => ({ displayName: `人${n}`, realName: `本名${n}`, userId: `u${n}` });

/** 0 以上 1 未満の決まった並びの乱数（毎回同じ結果になるように） */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

/** doc に NodeCache をつなぎ、イベントのたびに一覧を更新する */
function watch(doc: LoroDoc) {
  const cache = new NodeCache(doc);
  cache.rebuild();
  let batches = 0;
  doc.subscribe((batch) => {
    batches++;
    cache.applyEvents(batch.events as LoroEvent[]);
  });
  return { cache, get batches() { return batches; } };
}

/** 画面と同じ関数で、ランダムに1つ操作する */
function randomOp(doc: LoroDoc, rand: () => number, who: number) {
  const nodes = getAllNodes(doc);
  const pick = () => nodes[Math.floor(rand() * nodes.length)];
  const r = rand();
  const me = author(who);
  if (r < 0.2 || nodes.length < 3) {
    addChatNode(doc, `チャット${Math.floor(rand() * 1000)}`, me);
  } else if (r < 0.3) {
    addDocNode(doc, `行${Math.floor(rand() * 1000)}`, me, 0, Math.floor(rand() * 2));
  } else if (r < 0.4) {
    insertDocNodeAfter(doc, pick().index, `挿入${Math.floor(rand() * 1000)}`, me);
  } else if (r < 0.55) {
    const t = pick();
    updateDocContent(doc, t.index, `${t.node.content}+${who}`, me);
  } else if (r < 0.7) {
    toggleEmojiReaction(doc, pick().index, me.userId, ['👍', '❤️', '😂'][Math.floor(rand() * 3)]);
  } else if (r < 0.75) {
    addReaction(doc, pick().index, me.userId, rand() < 0.5 ? '⇧' : '');
  } else if (r < 0.85) {
    moveNode(doc, pick().index, Math.floor(rand() * nodes.length), me);
  } else if (r < 0.92) {
    deleteDocNode(doc, pick().index, me);
  } else {
    // チャット・ドキュメント以外の種類のブロック（画面には出ない）
    const m = getStream(doc).insertContainer(Math.floor(rand() * (getStream(doc).length + 1)), new LoroMap());
    m.set('type', 'other');
  }
  doc.commit();
}

describe('NodeCache（変わったブロックだけを読み直す）', () => {
  test('自分の操作のあと、全部を読み直した結果と一致する', () => {
    const doc = createDoc(1n);
    const { cache } = watch(doc);
    const rand = seeded(42);
    for (let i = 0; i < 400; i++) {
      randomOp(doc, rand, 1);
      expect(plain(cache.current())).toEqual(plain(getAllNodes(doc)));
    }
  });

  test('ほかの人の変更をまとめて取り込んでも、全部を読み直した結果と一致する（同時の変更・移動・削除を含む）', () => {
    const a = createDoc(1n);
    const b = createDoc(2n);
    const c = createDoc(3n);
    const toB: Uint8Array[] = [];
    const toC: Uint8Array[] = [];
    a.subscribeLocalUpdates((u) => { toB.push(u); toC.push(u); });
    b.subscribeLocalUpdates((u) => { toC.push(u); });
    c.subscribeLocalUpdates((u) => { toB.push(u); });
    const watchB = watch(b);
    const watchC = watch(c);
    const rand = seeded(7);
    for (let round = 0; round < 150; round++) {
      // それぞれが手元で操作し、ときどき相手の変更をまとめて取り込む
      randomOp(a, rand, 1);
      if (rand() < 0.6) randomOp(b, rand, 2);
      if (rand() < 0.6) randomOp(c, rand, 3);
      if (rand() < 0.4 && toB.length) { b.importBatch(toB.splice(0)); }
      if (rand() < 0.4 && toC.length) { c.importBatch(toC.splice(0)); }
      expect(plain(watchB.cache.current())).toEqual(plain(getAllNodes(b)));
      expect(plain(watchC.cache.current())).toEqual(plain(getAllNodes(c)));
    }
    expect(watchB.batches).toBeGreaterThan(100);
  });

  test('ほかのブロックが変わっても、変わっていないブロックは同じオブジェクトのまま（描き直さない）', () => {
    const doc = createDoc(1n);
    for (let i = 0; i < 5; i++) addChatNode(doc, `投稿${i}`, author(1));
    doc.commit();
    const { cache } = watch(doc);
    const before = cache.current();
    const target = before[before.length - 1];

    toggleEmojiReaction(doc, target.index, 'u9', '👍');
    doc.commit();
    const after = cache.current();
    expect(after).not.toBe(before);
    after.forEach((entry, i) => {
      if (entry.id === target.id) {
        expect(entry).not.toBe(before[i]);
        expect(entry.node.emojiReactions).toEqual({ 'u9|👍': true });
        // 変わっていない項目は前の参照のまま
        expect(entry.node.author).toBe(before[i].node.author);
        expect(entry.node.reactions).toBe(before[i].node.reactions);
      } else {
        expect(entry).toBe(before[i]);
      }
    });
  });

  test('前に行が入ると、後ろのブロックは位置（index）だけが変わり、中身（node）は同じオブジェクトのまま', () => {
    const doc = createDoc(1n);
    for (let i = 0; i < 4; i++) addDocNode(doc, `行${i}`, author(1));
    doc.commit();
    const { cache } = watch(doc);
    const before = cache.current();
    insertDocNodeAfter(doc, before[0].index, '新しい行', author(1));
    doc.commit();
    const after = cache.current();
    expect(after.length).toBe(before.length + 1);
    for (const prev of before.slice(1)) {
      const next = after.find((e) => e.id === prev.id)!;
      expect(next.index).toBe(prev.index + 1);
      expect(next.node).toBe(prev.node);
    }
  });

  test('何も変わらない操作では、同じ配列を返す', () => {
    const doc = createDoc(1n);
    addChatNode(doc, 'a', author(1));
    doc.commit();
    const { cache } = watch(doc);
    const before = cache.current();
    // 同じ値を書き直しても一覧は変わらない
    (getStream(doc).get(before[0].index) as LoroMap).set('indent', before[0].node.indent ?? 0);
    doc.commit();
    expect(cache.current()).toBe(before);
  });
});
