const test = require('node:test');
const assert = require('node:assert/strict');
const { EditLockRegistry, isValidBlockId, MAX_BLOCK_ID_LENGTH } = require('../lib/edit-locks');

test('ほかの人が編集中のブロックは押さえられない', () => {
  const r = new EditLockRegistry();
  assert.equal(r.claim('a', 'D', 'b1', 0), true);
  assert.equal(r.claim('b', 'D', 'b1', 1000), false);
  assert.equal(r.claim('a', 'D', 'b1', 1000), true, '本人は押さえ直せる');
});

test('操作が途切れたら、ほかの人が引き継げる', () => {
  const r = new EditLockRegistry({ idleMs: 100 });
  r.claim('a', 'D', 'b1', 0);
  assert.equal(r.claim('b', 'D', 'b1', 100), false, 'ちょうど idleMs ではまだ編集中');
  assert.equal(r.claim('b', 'D', 'b1', 101), true);
  assert.equal(r.claim('a', 'D', 'b1', 102), false, '引き継がれたあとは元の人も押さえられない');
});

test('新しいブロックを押さえると、前のブロックは解除される', () => {
  const r = new EditLockRegistry();
  r.claim('a', 'D', 'b1', 0);
  r.claim('a', 'D', 'b2', 1);
  assert.equal(r.claim('b', 'D', 'b1', 2), true);
  assert.equal(r.claim('b', 'D', 'b2', 2), false);
});

test('別の文書に移ったら、前の文書の記録はすべて解除される', () => {
  const r = new EditLockRegistry();
  r.claim('a', 'D1', 'b1', 0);
  r.claim('a', 'D2', 'b1', 1);
  assert.equal(r.claim('b', 'D1', 'b1', 2), true);
  assert.equal(r.locks.get('D2').get('b1').socketId, 'a');
});

test('release は本人の記録だけを消す。releaseAll で全部消え、入れ物も片付く', () => {
  const r = new EditLockRegistry();
  r.claim('a', 'D', 'b1', 0);
  r.release('b', 'b1');
  assert.equal(r.claim('b', 'D', 'b1', 1), false);
  r.release('a', 'b1');
  assert.equal(r.claim('b', 'D', 'b1', 2), true);
  r.releaseAll('b');
  assert.equal(r.locks.size, 0);
  assert.equal(r.held.size, 0);
});

test('isValidBlockId', () => {
  assert.equal(isValidBlockId('blk-1'), true);
  assert.equal(isValidBlockId(''), false);
  assert.equal(isValidBlockId(1), false);
  assert.equal(isValidBlockId('x'.repeat(MAX_BLOCK_ID_LENGTH + 1)), false);
});
