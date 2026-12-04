const test = require('node:test');
const assert = require('node:assert/strict');
const { RatioTracker, NUM_BANDS } = require('../lib/ratio-tracker');

test('ルームごとに位置を返し、ほかのルームの人は含めない', () => {
  const t = new RatioTracker();
  t.set('s1', 'A', 0.2);
  t.set('s2', 'A', 0.8);
  t.set('s3', 'B', 0.5);
  assert.deepEqual(t.ratios('A').map((r) => r.id).sort(), ['s1', 's2']);
  assert.deepEqual(t.ratios('B'), [{ id: 's3', ratio: 0.5, docId: 'B' }]);
  assert.deepEqual(t.docIds().sort(), ['A', 'B']);
});

test('分布：帯とグループを数える（端の値も帯からはみ出さない）', () => {
  const t = new RatioTracker();
  t.set('s1', 'A', 0);     // チャット100% → グループ0
  t.set('s2', 'A', 1);     // ドキュメント100% → グループ4、最後の帯
  t.set('s3', 'A', 0.5);   // 半々 → グループ2
  const { bands, groups } = t.distribution('A');
  assert.equal(bands.length, NUM_BANDS);
  assert.equal(bands[0], 1);
  assert.equal(bands[NUM_BANDS - 1], 1);
  assert.equal(bands[10], 1);
  assert.deepEqual(groups, [1, 0, 1, 0, 1]);
});

test('別のルームへ移ったら、前のルームの集計から外れる', () => {
  const t = new RatioTracker();
  t.set('s1', 'A', 0.3);
  t.set('s1', 'B', 0.4);
  assert.deepEqual(t.ratios('A'), []);
  assert.deepEqual(t.ratios('B'), [{ id: 's1', ratio: 0.4, docId: 'B' }]);
  assert.deepEqual(t.docIds(), ['B']);
});

test('delete は消したルームを返し、空になったルームは一覧から消える', () => {
  const t = new RatioTracker();
  t.set('s1', 'A', 0.3);
  assert.equal(t.delete('s1'), 'A');
  assert.equal(t.delete('s1'), null);
  assert.deepEqual(t.docIds(), []);
});

test('切断の猶予：時間が来たら消えて通知、途中で戻れば消えない', async () => {
  const t = new RatioTracker();
  t.set('s1', 'A', 0.3);
  t.set('s2', 'A', 0.6);
  const removed = [];
  t.scheduleRemoval('s1', 10, (docId) => removed.push(docId));
  t.scheduleRemoval('s2', 10, (docId) => removed.push(docId));
  t.set('s2', 'A', 0.7); // 戻ってきた
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(removed, ['A']);
  assert.equal(t.has('s1'), false);
  assert.equal(t.has('s2'), true);
});
