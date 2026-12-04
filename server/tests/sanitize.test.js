const test = require('node:test');
const assert = require('node:assert/strict');
const { LIMITS, limitState, sanitizeUserAction, toUpdateBytes } = require('../lib/sanitize');

test('sanitizeUserAction: 正しい内容はそのまま通す', () => {
  const payload = {
    type: 'doc-edit',
    targetId: 'blk-1',
    before: { text: 'a' },
    after: { text: 'b' },
    contentPreview: 'b',
    actionDetails: 'ブロックを編集',
  };
  assert.deepEqual(sanitizeUserAction(payload), payload);
});

test('sanitizeUserAction: 中身がない・種類がおかしいものは捨てる', () => {
  assert.equal(sanitizeUserAction(null), null);
  assert.equal(sanitizeUserAction(undefined), null);
  assert.equal(sanitizeUserAction('doc-edit'), null);
  assert.equal(sanitizeUserAction([]), null);
  assert.equal(sanitizeUserAction({}), null);
  assert.equal(sanitizeUserAction({ type: '' }), null);
  assert.equal(sanitizeUserAction({ type: 123 }), null);
  assert.equal(sanitizeUserAction({ type: 'a b' }), null);
  assert.equal(sanitizeUserAction({ type: '$where' }), null);
  assert.equal(sanitizeUserAction({ type: 'x'.repeat(LIMITS.TYPE + 1) }), null);
});

test('sanitizeUserAction: 長すぎる文字列は切り、文字列でないものは外す', () => {
  const r = sanitizeUserAction({
    type: 'chat',
    targetId: { $ne: null },
    contentPreview: 'x'.repeat(LIMITS.CONTENT_PREVIEW + 10),
    actionDetails: 'y'.repeat(LIMITS.ACTION_DETAILS + 10),
  });
  assert.equal(r.targetId, undefined);
  assert.equal(r.contentPreview.length, LIMITS.CONTENT_PREVIEW);
  assert.equal(r.actionDetails.length, LIMITS.ACTION_DETAILS);
  assert.equal(r.before, null);
  assert.equal(r.after, null);
});

test('limitState: 上限以内はそのまま、超えたら印つきの値にする', () => {
  assert.equal(limitState(0.5), 0.5);
  assert.deepEqual(limitState({ ratio: 0.3 }), { ratio: 0.3 });
  assert.equal(limitState(undefined), null);
  const big = { text: 'あ'.repeat(LIMITS.STATE_BYTES) };
  const r = limitState(big);
  assert.equal(r.truncated, true);
  assert.ok(r.size > LIMITS.STATE_BYTES);
  assert.ok(typeof r.preview === 'string' && r.preview.length > 0);
  const circular = {};
  circular.self = circular;
  assert.deepEqual(limitState(circular), { invalid: true });
});

test('toUpdateBytes：空でないバイナリだけを受け付ける', () => {
  for (const bad of [null, undefined, 'abc', 123, [1, 2, 3], {}, { length: 1e8 }, new Uint8Array(0), new ArrayBuffer(0)]) {
    assert.equal(toUpdateBytes(bad), null);
  }
  const bytes = new Uint8Array([1, 2]);
  assert.equal(toUpdateBytes(bytes), bytes);
  assert.ok(toUpdateBytes(Buffer.from([1])) instanceof Uint8Array);
  assert.deepEqual([...toUpdateBytes(new Uint8Array([3]).buffer)], [3]);
});

test('sanitizeUserAction: 相手の投稿の情報は、送られたときだけ整えて残す', () => {
  // 送られていなければ項目を作らない
  const none = sanitizeUserAction({ type: 'chat' });
  assert.equal('targetAuthor' in none, false);
  assert.equal('targetSource' in none, false);

  assert.deepEqual(
    pick(sanitizeUserAction({ type: 'reaction', targetAuthor: 'テストB', targetSource: 'doc' })),
    { targetAuthor: 'テストB', targetSource: 'doc' },
  );
  // 書き手のいない空の行・おかしな値は null にする
  assert.deepEqual(
    pick(sanitizeUserAction({ type: 'doc-edit', targetAuthor: null, targetSource: 'chat' })),
    { targetAuthor: null, targetSource: 'chat' },
  );
  assert.deepEqual(
    pick(sanitizeUserAction({ type: 'doc-move', targetAuthor: { $ne: 1 }, targetSource: 'other' })),
    { targetAuthor: null, targetSource: null },
  );
  // 長すぎる名前は切る
  const long = sanitizeUserAction({ type: 'indent', targetAuthor: 'x'.repeat(LIMITS.TARGET_AUTHOR + 5), targetSource: 'doc' });
  assert.equal(long.targetAuthor.length, LIMITS.TARGET_AUTHOR);
});

function pick(r) {
  return { targetAuthor: r.targetAuthor, targetSource: r.targetSource };
}
