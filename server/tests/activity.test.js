const test = require('node:test');
const assert = require('node:assert/strict');
const { createPostCounter, createActivityDetector, describeActivity, minCountOf } = require('../lib/activity');

const cfg = {
  WINDOW_MS: 180000,
  BASELINE_MS: 1800000,
  MIN_COUNT: { posts: { base: 5, perPerson: 0.15 }, logins: { base: 5, perPerson: 0.1 } },
  RATIO: 2,
  MIN_GAP_MS: 180000,
  REJOIN_GRACE_MS: 600000,
};
const MIN = 60000;

test('投稿の数え方：チャットは1件ずつ、ドキュメントは空の行に初めて本文が入ったときだけ', () => {
  const isNew = createPostCounter();
  assert.equal(isNew('r', 'a', { type: 'chat', targetId: 'chat-1' }), true);
  assert.equal(isNew('r', 'a', { type: 'chat', targetId: 'chat-1' }), false); // 同じブロック
  assert.equal(isNew('r', 'a', { type: 'doc-add', targetId: 'blk-1', contentPreview: '' }), false); // 空の行
  assert.equal(isNew('r', 'a', { type: 'doc-edit', targetId: 'blk-1', before: { text: '' }, after: { text: 'こんにちは' } }), true);
  assert.equal(isNew('r', 'a', { type: 'doc-edit', targetId: 'blk-1', before: { text: '' }, after: { text: 'また' } }), false); // 2回目
  assert.equal(isNew('r', 'a', { type: 'doc-edit', targetId: 'blk-2', before: { text: '前から' }, after: { text: '前からある行' } }), false);
  assert.equal(isNew('r', 'a', { type: 'doc-edit', targetId: 'chat-1', before: { text: '' }, after: { text: 'x' } }), false);
  assert.equal(isNew('r', 'a', { type: 'doc-add', targetId: 'blk-3', contentPreview: '新しい行' }), true);
  assert.equal(isNew('r', 'admin', { type: 'chat', targetId: 'chat-9' }), false);
  assert.equal(isNew('r', 'a', { type: 'reaction', targetId: 'chat-8' }), false);
});

test('投稿が多い：少ないうちは記録せず、しきい値を超えたら1回だけ記録する', () => {
  const d = createActivityDetector(cfg);
  const t0 = 10 * MIN;
  for (let i = 0; i < 4; i++) d.record('r', 'posts', t0 + i * 1000);
  assert.deepEqual(d.check('r', t0 + 5000), []); // 4件ではまだ
  d.record('r', 'posts', t0 + 6000);
  const hits = d.check('r', t0 + 7000);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].kind, 'posts');
  assert.equal(hits[0].count, 5);
  // 山が続いている間は、もう記録しない
  d.record('r', 'posts', t0 + 8000);
  assert.deepEqual(d.check('r', t0 + 9000), []);
  // 山が終わり（窓から外れ）、間隔も空いたあとの次の山は記録する
  assert.deepEqual(d.check('r', t0 + 4 * MIN), []);
  for (let i = 0; i < 5; i++) d.record('r', 'posts', t0 + 5 * MIN + i * 1000);
  assert.equal(d.check('r', t0 + 5 * MIN + 6000).length, 1);
});

test('投稿が多い：ふだんから多いルームでは、ふだんの2倍まで記録しない', () => {
  const d = createActivityDetector(cfg);
  // 30分のあいだ、1分に3件（窓3分あたり9件）
  for (let m = 0; m < 30; m++) for (let k = 0; k < 3; k++) d.record('r', 'posts', m * MIN + k * 1000);
  assert.deepEqual(d.check('r', 30 * MIN), []);
  // 直近3分で14件（ふだんの分6件＋8件）：ふだん（約9件）の2倍の19件に届かない
  for (let k = 0; k < 8; k++) d.record('r', 'posts', 30 * MIN + k * 1000);
  assert.deepEqual(d.check('r', 30 * MIN + 20000).filter((h) => h.kind === 'posts'), []);
  // さらに増えて24件になったら記録する
  for (let k = 0; k < 10; k++) d.record('r', 'posts', 30 * MIN + 30000 + k * 1000);
  const hits = d.check('r', 30 * MIN + 45000);
  assert.equal(hits.length, 1);
  assert.ok(hits[0].baseline > 0);
});

test('入室が多い：同じ名前のつなぎ直しは1人と数える', () => {
  const d = createActivityDetector(cfg);
  for (let i = 0; i < 6; i++) d.record('r', 'logins', 1000 + i, 'alice');
  assert.deepEqual(d.check('r', 2000), []);
  for (const n of ['b', 'c', 'd', 'e']) d.record('r', 'logins', 3000, n);
  const hits = d.check('r', 4000);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].kind, 'logins');
  assert.equal(hits[0].count, 5);
});

test('理由の文', () => {
  assert.equal(describeActivity({ kind: 'posts', count: 12, baseline: 0 }, cfg), '投稿が多くなりました（直近3分で12件）');
  assert.equal(describeActivity({ kind: 'logins', count: 8, baseline: 2 }, cfg), '入室が多くなりました（直近3分で8人。ふだんの約4.0倍）');
});

test('最低件数は想定参加者数から決める（100人なら投稿15件・入室10人、少ない・不明なら5）', () => {
  assert.equal(minCountOf('posts', 100, cfg), 15);
  assert.equal(minCountOf('logins', 100, cfg), 10);
  assert.equal(minCountOf('posts', 10, cfg), 5);
  assert.equal(minCountOf('posts', undefined, cfg), 5);
  const d = createActivityDetector(cfg);
  for (let i = 0; i < 14; i++) d.record('r', 'posts', 1000 + i);
  assert.deepEqual(d.check('r', 2000, { expected: 100 }), []);
  d.record('r', 'posts', 2001);
  assert.equal(d.check('r', 3000, { expected: 100 }).length, 1);
});

test('入室：10分以内に出ていった人が戻っても数えない（全員のつなぎ直しで記録しない）', () => {
  const d = createActivityDetector(cfg);
  const names = ['a', 'b', 'c', 'd', 'e', 'f'];
  for (const n of names) d.record('r', 'logins', 0, n);
  d.check('r', 1000); // 最初の入室の山はここで記録される
  // 20分後、全員が一度切れてすぐ戻る
  const t = 20 * MIN;
  for (const n of names) d.record('r', 'leave', t, n);
  for (const n of names) d.record('r', 'logins', t + 5000, n);
  assert.deepEqual(d.check('r', t + 6000), []);
  // 出ていってから10分より後に戻った人は、入室として数える
  const t2 = t + 11 * MIN;
  for (const n of names) d.record('r', 'logins', t2, n);
  assert.equal(d.check('r', t2 + 1000).length, 1);
});
