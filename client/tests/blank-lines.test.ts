import { describe, expect, test, vi } from 'vitest';
import { LoroMap, LoroText } from 'loro-crdt';
import {
  createDoc,
  getStream,
  getAllNodes,
  addChatNode,
  updateDocContent,
  ensureTrailingBlanksBelow,
  captureEditBase,
  computeHeldOrder,
  placeHeldLine,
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

/** 書いている人の画面での並び（DocPanel と同じ決まりで並べ替えた結果） */
function displayShape(doc: ReturnType<typeof createDoc>, hold: NonNullable<ReturnType<typeof captureEditBase>>['hold']) {
  const nodes = getAllNodes(doc);
  const names = shape(doc);
  if (!hold) return names;
  const heldAt = nodes.findIndex(n => n.id === hold.id);
  const plan = computeHeldOrder(
    nodes.length,
    (i) => nodes[i].id,
    (i) => nodes[i].node.type === 'doc' && nodes[i].node.content.length === 0,
    (i) => nodes[i].node.type === 'chat',
    hold
  );
  const order = plan ? [...Array(plan.start).keys(), ...plan.order] : [];
  for (let i = order.length; i < nodes.length; i++) order.push(i);
  return order.map(i => (i === heldAt ? 'B' : names[i]));
}

describe('書きかけの空の行は、上にチャットが来てもずれない', () => {
  test('すぐ下の空の行に書いている途中のチャット：画面では書いている行が上、保存で実際にその位置へ', () => {
    const doc = seededDoc();
    addChatNode(doc, 'c1', A);
    // B が c1 のすぐ下の空の行に書き始めた（まだ保存していない）
    const base = captureEditBase(doc, 1)!;
    expect(base.hold).not.toBeNull();
    addChatNode(doc, 'c2', A);
    // 文書の並びではチャットが上に入っている
    expect(shape(doc)).toEqual(['c1', 'c2', '_', '_', '_']);
    // B の画面では、書いている行は元の位置のまま
    expect(displayShape(doc, base.hold)).toEqual(['c1', 'B', 'c2', '_', '_']);
    // 保存すると、実際にその位置へ動く
    const at = updateDocContent(doc, 2, 'b', B, base);
    expect(at).toBe(1);
    expect(shape(doc)).toEqual(['c1', 'b', 'c2', '_', '_', '_']);
  });

  test('下のほうの空の行に書いている途中でも、間の空の行ごと元の位置に保つ', () => {
    const doc = seededDoc();
    addChatNode(doc, 'c1', A);
    addChatNode(doc, 'c2', A);
    // [c1, c2, _, _, _] の3つ目の空の行に書き始めた
    const base = captureEditBase(doc, 4)!;
    addChatNode(doc, 'c3', A);
    expect(shape(doc)).toEqual(['c1', 'c2', 'c3', '_', '_', '_']);
    expect(displayShape(doc, base.hold)).toEqual(['c1', 'c2', '_', '_', 'B', 'c3']);
    updateDocContent(doc, 5, 'b', B, base);
    expect(shape(doc).slice(0, 6)).toEqual(['c1', 'c2', '_', '_', 'b', 'c3']);
  });

  test('チャットが書いている行より下に入ったときは、何も動かさない', () => {
    const doc = seededDoc();
    updateDocContent(doc, 0, 'd1', A);
    const base = captureEditBase(doc, 1)!;
    addChatNode(doc, 'c1', B); // ドキュメントの行のあとなので、空の行を1行はさんで入る
    expect(shape(doc)).toEqual(['d1', '_', 'c1', '_', '_', '_']);
    expect(displayShape(doc, base.hold)).toEqual(['d1', 'B', 'c1', '_', '_', '_']);
    expect(updateDocContent(doc, 1, 'b', B, base)).toBe(1);
  });

  test('何も書かずに離れたときは動かさない（空の行は元の並びに戻るだけ）', () => {
    const doc = seededDoc();
    addChatNode(doc, 'c1', A);
    const base = captureEditBase(doc, 1)!;
    addChatNode(doc, 'c2', A);
    updateDocContent(doc, 2, '', B, base);
    expect(shape(doc)).toEqual(['c1', 'c2', '_', '_', '_']);
  });

  test('空のまま Enter を押すときも、先に元の位置へ動かす', () => {
    const doc = seededDoc();
    addChatNode(doc, 'c1', A);
    const base = captureEditBase(doc, 1)!;
    addChatNode(doc, 'c2', A);
    const heldId = getAllNodes(doc)[2].id;
    expect(placeHeldLine(doc, 2, base)).toBe(1);
    expect(getAllNodes(doc)[1].id).toBe(heldId);
  });

  test('中身のある行を編集するときは、位置を保つ記録を付けない', () => {
    const doc = seededDoc();
    addChatNode(doc, 'c1', A);
    expect(captureEditBase(doc, 0)!.hold).toBeNull();
  });
});
