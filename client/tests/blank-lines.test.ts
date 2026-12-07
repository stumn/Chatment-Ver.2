import { describe, expect, test, vi } from 'vitest';
import { LoroMap, LoroText } from 'loro-crdt';
import {
  createDoc,
  getStream,
  getAllNodes,
  addChatNode,
  insertDocNodeAfter,
  updateDocContent,
  reuseNextEmptyDocLine,
  ensureTrailingBlanksBelow,
} from '../src/loro/schema';
import type { AuthorInfo } from '../src/types';

const A: AuthorInfo = { displayName: 'a', realName: 'a', userId: 'ua' };
const B: AuthorInfo = { displayName: 'b', realName: 'b', userId: 'ub' };

/** サーバーと同じ「最初の空の行5行」を作る */
function seededDoc() {
  const doc = createDoc();
  const stream = getStream(doc);
  for (let i = 0; i < 5; i++) {
    const m = stream.insertContainer(i, new LoroMap());
    m.set('type', 'doc');
    m.setContainer('content', new LoroText());
    m.set('blockId', `seed-${i}`);
    m.set('timestamp', 0);
  }
  doc.commit();
  return doc;
}

/** 行の並びを短い記号で表す（空の行は「_」） */
const shape = (doc: ReturnType<typeof createDoc>) =>
  getAllNodes(doc).map(n => (n.node.content.length === 0 && n.node.type === 'doc' ? '_' : n.node.content));

describe('最初の空の行は上から埋まる', () => {
  test('続けてのチャットは空の行を上から使う', () => {
    const doc = seededDoc();
    addChatNode(doc, 'c1', A);
    expect(shape(doc)).toEqual(['c1', '_', '_', '_', '_']);
    addChatNode(doc, 'c2', A);
    expect(shape(doc)).toEqual(['c1', 'c2', '_', '_', '_']);
    // そこからは空の行を3行残したまま増えていく
    addChatNode(doc, 'c3', B);
    expect(shape(doc)).toEqual(['c1', 'c2', 'c3', '_', '_', '_']);
    addChatNode(doc, 'c4', B);
    expect(shape(doc)).toEqual(['c1', 'c2', 'c3', 'c4', '_', '_', '_']);
  });

  test('ドキュメントの行のあとのチャットは、空の行を1行だけはさんで詰める', () => {
    const doc = seededDoc();
    updateDocContent(doc, 0, 'd1', A);
    addChatNode(doc, 'c1', B);
    expect(shape(doc)).toEqual(['d1', '_', 'c1', '_', '_', '_']);
  });

  test('流れが切れたチャット（もっと新しいチャットがほかにある）も1行だけ空ける', () => {
    vi.useFakeTimers();
    try {
      const doc = seededDoc();
      vi.setSystemTime(1000);
      addChatNode(doc, 'c1', A);
      vi.setSystemTime(2000);
      addChatNode(doc, 'c2', A);
      // c2 を上に動かしたことにする：最後の行 c1 は最新のチャットではない
      getStream(doc).move(1, 0);
      doc.commit();
      vi.setSystemTime(3000);
      addChatNode(doc, 'c3', B);
      expect(shape(doc)).toEqual(['c2', 'c1', '_', 'c3', '_', '_', '_']);
    } finally {
      vi.useRealTimers();
    }
  });

  test('ドキュメントで書き進めても、下に空の行が3行残る', () => {
    const doc = seededDoc();
    for (let i = 0; i < 5; i++) updateDocContent(doc, i, `d${i}`, A);
    expect(shape(doc)).toEqual(['d0', 'd1', 'd2', 'd3', 'd4', '_', '_', '_']);
    addChatNode(doc, 'c1', B);
    expect(shape(doc)).toEqual(['d0', 'd1', 'd2', 'd3', 'd4', '_', 'c1', '_', '_', '_']);
  });

  test('書き始めた時点で（保存前でも）下に空の行を補う', () => {
    const doc = seededDoc();
    addChatNode(doc, 'c1', A);
    addChatNode(doc, 'c2', A);
    // [c1, c2, _, _, _] の3つ目の空の行（index 2）に書き始めた
    expect(ensureTrailingBlanksBelow(doc, 2)).toBe(true);
    expect(shape(doc)).toEqual(['c1', 'c2', '_', '_', '_', '_']);
    // もう足りているときは何もしない
    expect(ensureTrailingBlanksBelow(doc, 2)).toBe(false);
  });

  test('ほかの人が書きかけの空の行は書き換えず、下にずらすだけ', () => {
    const doc = seededDoc();
    addChatNode(doc, 'c1', A);
    const writingId = getAllNodes(doc)[1].node.blockId;
    addChatNode(doc, 'c2', A);
    const ids = getAllNodes(doc).map(n => n.node.blockId);
    expect(ids[2]).toBe(writingId);
  });
});

describe('ドキュメントの Enter', () => {
  test('行末の Enter はすぐ下の空の行を使い、行を増やさない', () => {
    const doc = seededDoc();
    updateDocContent(doc, 0, 'd1', A);
    expect(reuseNextEmptyDocLine(doc, 0, 0, 1)).toBe(true);
    expect(shape(doc)).toEqual(['d1', '_', '_', '_', '_']);
    expect(getAllNodes(doc)[1].node.indent).toBe(1);
  });

  test('すぐ下が空の行でなければ使わない', () => {
    const doc = seededDoc();
    updateDocContent(doc, 0, 'd1', A);
    updateDocContent(doc, 1, 'd2', A);
    expect(reuseNextEmptyDocLine(doc, 0, 0, 0)).toBe(false);
  });

  test('行の途中で分けると、下の空の行を1つ使う', () => {
    const doc = seededDoc();
    updateDocContent(doc, 0, 'ab', A);
    // ['ab', _, _, _, _] → 分けると空の行を1つ使う
    insertDocNodeAfter(doc, 0, 'cd', A, 0, 0, null, null, { consumeTrailingBlank: true });
    expect(shape(doc)).toEqual(['ab', 'cd', '_', '_', '_']);
    // 空の行が3行しかないときは減らさない
    insertDocNodeAfter(doc, 1, 'ef', A, 0, 0, null, null, { consumeTrailingBlank: true });
    expect(shape(doc)).toEqual(['ab', 'cd', 'ef', '_', '_', '_']);
  });

  test('分けた行の下に中身のある行があるときは、空の行を減らさない', () => {
    const doc = seededDoc();
    updateDocContent(doc, 0, 'ab', A);
    updateDocContent(doc, 1, 'x', A);
    insertDocNodeAfter(doc, 0, 'cd', A, 0, 0, null, null, { consumeTrailingBlank: true });
    expect(shape(doc)).toEqual(['ab', 'cd', 'x', '_', '_', '_']);
  });
});
