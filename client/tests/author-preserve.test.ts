import { describe, expect, test, vi } from 'vitest';
import { LoroMap } from 'loro-crdt';
import {
  createDoc,
  getStream,
  getAllNodes,
  addChatNode,
  updateDocContent,
  insertDocNodeAfter,
} from '../src/loro/schema';
import type { AuthorInfo } from '../src/types';

// 操作ログの送信はテストでは行わない
vi.mock('../src/loro/user-action', () => ({ emitUserAction: () => {} }));

const A: AuthorInfo = { displayName: 'Aさん', realName: 'Aさん', userId: 'ua' };
const B: AuthorInfo = { displayName: 'Bさん', realName: 'Bさん', userId: 'ub' };

const nodeMapAt = (doc: ReturnType<typeof createDoc>, i: number) => getStream(doc).get(i) as LoroMap;
const chatIndex = (doc: ReturnType<typeof createDoc>, text: string) =>
  getAllNodes(doc).findIndex(n => n.node.content === text);

describe('他人の投稿を編集しても、投稿者と作成時刻は変わらない', () => {
  test('B が A のチャットに書き足すと、投稿者・時刻は A のまま、最後に編集した人に B が記録される', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T15:54:34+09:00'));
    const doc = createDoc();
    addChatNode(doc, 'テストです', A);
    const i = chatIndex(doc, 'テストです');
    const postedAt = getAllNodes(doc)[i].node.timestamp;

    vi.setSystemTime(new Date('2026-12-09T16:05:06+09:00'));
    updateDocContent(doc, i, 'テストです（追記）', B);
    vi.useRealTimers();

    const node = getAllNodes(doc)[i].node;
    expect(node.content).toBe('テストです（追記）');
    expect(node.author.realName).toBe('Aさん');
    expect(node.author.userId).toBe('ua');
    expect(node.timestamp).toBe(postedAt);
    expect(node.type).toBe('chat');

    const m = nodeMapAt(doc, i);
    expect(m.get('lastEditedBy')).toBe('Bさん');
    expect(m.get('lastEditedByUserId')).toBe('ub');
    expect(m.get('lastEditedAt')).toBe(new Date('2026-12-09T16:05:06+09:00').getTime());
  });

  test('文が変わらない保存では、最後に編集した人を記録しない', () => {
    const doc = createDoc();
    addChatNode(doc, 'テストです', A);
    const i = chatIndex(doc, 'テストです');
    updateDocContent(doc, i, 'テストです', B);
    expect(nodeMapAt(doc, i).get('lastEditedBy')).toBeUndefined();
  });
});

describe('行の分割', () => {
  test('行の途中で分けた後ろ半分は、元の投稿者と作成時刻を引き継ぐ', () => {
    const doc = createDoc();
    addChatNode(doc, 'テストです（追記）', A);
    const i = chatIndex(doc, 'テストです（追記）');
    const postedAt = getAllNodes(doc)[i].node.timestamp;

    // 画面の Enter と同じ呼び方：前半を保存し、後ろ半分を新しい行にする
    updateDocContent(doc, i, 'テストです（追記', B);
    insertDocNodeAfter(doc, i, '）', A, 0, 0, null, B, { timestamp: postedAt, editor: B });

    const [first, second] = [getAllNodes(doc)[i].node, getAllNodes(doc)[i + 1].node];
    expect(first.author.userId).toBe('ua');
    expect(first.timestamp).toBe(postedAt);
    expect(second.content).toBe('）');
    expect(second.author.userId).toBe('ua');
    expect(second.timestamp).toBe(postedAt);
    expect(nodeMapAt(doc, i + 1).get('lastEditedBy')).toBe('Bさん');
  });

  test('行末で Enter した新しい空の行は、投稿者なし（書き始めた人の行になる）', () => {
    const doc = createDoc();
    addChatNode(doc, 'テストです', A);
    const i = chatIndex(doc, 'テストです');
    insertDocNodeAfter(doc, i, '', B, 0, 0, null, null);
    const blank = getAllNodes(doc)[i + 1].node;
    expect(blank.author.userId).toBe('');

    // B が書き込むと、B の行になる
    updateDocContent(doc, i + 1, 'Bの行', B);
    const written = getAllNodes(doc)[i + 1].node;
    expect(written.author.userId).toBe('ub');
  });
});
