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
