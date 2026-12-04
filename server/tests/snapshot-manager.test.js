const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// データベース（./db）の代わりに、メモリだけで動く偽物を差し込む
const store = new Map(); // docId -> Buffer
const writes = [];
// この回数だけ、保存をわざと失敗させる（データベースが一時的に落ちた場合を真似る）
let failWrites = 0;
const fakeDb = {
  DocumentSnapshot: {
    async findOne({ docId }) {
      return store.has(docId) ? { docId, snapshot: store.get(docId) } : null;
    },
    async findOneAndUpdate({ docId }, update) {
      if (failWrites > 0) {
        failWrites -= 1;
        throw new Error('database is down');
      }
      writes.push(docId);
      store.set(docId, update.snapshot);
      return update;
    },
  },
};
const dbPath = path.join(__dirname, '..', 'db.js');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const { getOrCreateDoc, getSnapshot, flushAllSaves, applyUpdate, toUpdateBytes } = require('../snapshot-manager');
const { LoroDoc } = require('loro-crdt');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** 文書 docId の最初のブロックに text を書き足す更新データを作る */
async function makeUpdate(docId, text) {
  const client = new LoroDoc();
  client.import(await getSnapshot(docId));
  const from = client.oplogVersion();
  client.getMovableList('stream').get(0).get('content').insert(0, text);
  client.commit();
  return client.export({ mode: 'update', from });
}

/** 保存済みのデータから、最初のブロックの文字を読む */
function savedText(docId) {
  const doc = new LoroDoc();
  doc.import(new Uint8Array(store.get(docId)));
  return doc.getMovableList('stream').get(0).get('content').toString();
}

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

test('保存に失敗しても、未保存のまま残して次の保存でやり直す', async () => {
  await getSnapshot('doc-retry', { persistNew: true });
  await flushAllSaves();

  await applyUpdate('doc-retry', await makeUpdate('doc-retry', 'A'));
  failWrites = 1;
  const unsaved = await flushAllSaves();
  assert.deepEqual(unsaved, ['doc-retry'], '保存できなかった文書を知らせる');
  assert.equal(savedText('doc-retry'), '', 'まだ保存されていない');

  // 編集がなくても、もう一度保存すれば失敗した分が保存される
  assert.deepEqual(await flushAllSaves(), []);
  assert.equal(savedText('doc-retry'), 'A');
});

test('保存に失敗したら、少し待って自動でやり直す', async () => {
  await getSnapshot('doc-auto', { persistNew: true });
  await flushAllSaves();

  await applyUpdate('doc-auto', await makeUpdate('doc-auto', 'B'));
  failWrites = 1;
  await wait(1100); // 1回目の保存（失敗する）
  assert.equal(savedText('doc-auto'), '');
  await wait(1100); // やり直し（成功する）
  assert.equal(savedText('doc-auto'), 'B');
});

test('更新はバイナリだけを受け付ける', async () => {
  await getSnapshot('doc-bin', { persistNew: true });

  // 以前はこれでサーバーが数秒止まっていた
  const started = Date.now();
  await assert.rejects(applyUpdate('doc-bin', { length: 1e8 }), TypeError);
  assert.ok(Date.now() - started < 500, 'すぐに断る');

  for (const bad of [null, undefined, 'abc', 123, [1, 2, 3], {}, new Uint8Array(0)]) {
    assert.equal(toUpdateBytes(bad), null);
  }
  const bytes = new Uint8Array([1, 2]);
  assert.equal(toUpdateBytes(bytes), bytes);
  assert.ok(toUpdateBytes(Buffer.from([1])) instanceof Uint8Array);
  assert.deepEqual([...toUpdateBytes(new Uint8Array([3]).buffer)], [3]);
});
