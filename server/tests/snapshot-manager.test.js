const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// データベース（./db）の代わりに、メモリだけで動く偽物を差し込む
const store = new Map(); // docId -> Buffer
const writes = [];
const fakeDb = {
  DocumentSnapshot: {
    async findOne({ docId }) {
      return store.has(docId) ? { docId, snapshot: store.get(docId) } : null;
    },
    async findOneAndUpdate({ docId }, update) {
      writes.push(docId);
      store.set(docId, update.snapshot);
      return update;
    },
  },
};
const dbPath = path.join(__dirname, '..', 'db.js');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const { getOrCreateDoc, getSnapshot, flushAllSaves } = require('../snapshot-manager');

test('新しい文書は persistNew つきなら初期ブロックを保存する', async () => {
  await getSnapshot('doc-a', { persistNew: true });
  await flushAllSaves();
  assert.ok(store.has('doc-a'));
});

test('persistNew なしで先に読み込まれた新しい文書も、あとの persistNew つきの呼び出しで保存する', async () => {
  const first = await getOrCreateDoc('doc-b');
  await flushAllSaves();
  assert.equal(store.has('doc-b'), false, 'persistNew なしでは保存しない');

  const second = await getOrCreateDoc('doc-b', { persistNew: true });
  assert.equal(first, second, '同じ文書を使い続ける');
  await flushAllSaves();
  assert.ok(store.has('doc-b'), 'persistNew つきの呼び出しで保存される');

  // 一度保存した文書は、何度呼んでも保存し直さない
  const count = writes.filter((id) => id === 'doc-b').length;
  await getOrCreateDoc('doc-b', { persistNew: true });
  await flushAllSaves();
  assert.equal(writes.filter((id) => id === 'doc-b').length, count);
});

test('読み込み中に persistNew つきで呼ばれた場合も保存する', async () => {
  const [a, b] = await Promise.all([
    getOrCreateDoc('doc-c'),
    getOrCreateDoc('doc-c', { persistNew: true }),
  ]);
  assert.equal(a, b);
  await flushAllSaves();
  assert.ok(store.has('doc-c'));
});

test('保存済みの文書は読み込み直しても初期ブロックを作り直さない', async () => {
  const doc = await getOrCreateDoc('doc-a');
  assert.equal(doc.getMovableList('stream').length, 5);
});
