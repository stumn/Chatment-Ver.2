const test = require('node:test');
const assert = require('node:assert/strict');
const { RatioTracker, NUM_BANDS } = require('../lib/ratio-tracker');

test('ルームごとに位置を返し、ほかのルームの人は含めない', () => {
  const t = new RatioTracker();
  t.set('s1', 'A', 0.2);
  t.set('s2', 'A', 0.8);
  t.set('s3', 'B', 0.5);
  assert.deepEqual(t.ratios('A').map((r) => r.id).sort(), ['s1', 's2']);
  assert.deepEqual(t.ratios('B'), [{ id: 's3', k: t.keyOf('s3'), ratio: 0.5, docId: 'B' }]);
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
  assert.deepEqual(t.ratios('B'), [{ id: 's1', k: t.keyOf('s1'), ratio: 0.4, docId: 'B' }]);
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

test('差分：前回取り出してからの変化だけを、短い形（番号と1万分の1刻みの整数）で返す', () => {
  const t = new RatioTracker();
  assert.equal(t.takeChanges('A'), null);
  t.set('s1', 'A', 0.2);
  t.set('s2', 'A', 0.8);
  t.set('s1', 'A', 0.30004); // 同じ人が続けて動いたら、最後の位置だけ
  const k1 = t.keyOf('s1');
  const k2 = t.keyOf('s2');
  assert.notEqual(k1, k2);
  assert.deepEqual(t.takeChanges('A'), { s: [k1, 3000, k2, 8000] });
  assert.equal(t.takeChanges('A'), null);

  t.set('s2', 'A', 0.8); // 位置が変わっていなければ送らない
  assert.equal(t.takeChanges('A'), null);

  t.delete('s1');
  assert.deepEqual(t.takeChanges('A'), { s: [], x: [k1] });
  // 記録（スナップショット・ratio-state）には丸める前の値が残る
  assert.equal(t.ratioOf('s2'), 0.8);
});

test('差分：いなくなってから戻ってきたら、別の番号の人として送る', () => {
  const t = new RatioTracker();
  t.set('s1', 'A', 0.2);
  const k1 = t.keyOf('s1');
  t.takeChanges('A');
  t.delete('s1');
  assert.equal(t.keyOf('s1'), null);
  t.set('s1', 'A', 0.6);
  const k2 = t.keyOf('s1');
  assert.notEqual(k1, k2);
  assert.deepEqual(t.takeChanges('A'), { s: [k2, 6000], x: [k1] });
});

test('差分：別のルームへ移ったら、前のルームには「いなくなった」を送り、前の docId を返す', () => {
  const t = new RatioTracker();
  assert.equal(t.set('s1', 'A', 0.3), null);
  const k = t.keyOf('s1');
  t.takeChanges('A');
  assert.equal(t.set('s1', 'B', 0.4), 'A');
  assert.equal(t.keyOf('s1'), k); // 同じ接続なら番号は変わらない
  assert.deepEqual(t.takeChanges('A'), { s: [], x: [k] });
  assert.deepEqual(t.takeChanges('B'), { s: [k, 4000] });
});

test('差分：一覧に差分を重ねると、今の全員の位置と一致する', () => {
  const t = new RatioTracker();
  const view = new Map();
  const applyDelta = (d) => {
    if (!d) return;
    (d.x || []).forEach((k) => view.delete(k));
    for (let i = 0; i < d.s.length; i += 2) view.set(d.s[i], d.s[i + 1]);
  };
  let seed = 1;
  const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let step = 0; step < 2000; step++) {
    const id = `s${Math.floor(rand() * 20)}`;
    if (rand() < 0.15) t.delete(id);
    else t.set(id, 'A', Math.round(rand() * 100) / 100);
    if (rand() < 0.3) applyDelta(t.takeChanges('A'));
  }
  applyDelta(t.takeChanges('A'));
  const expected = Object.fromEntries(t.ratios('A').map((r) => [r.k, Math.round(r.ratio * 10000)]));
  assert.deepEqual(Object.fromEntries(view), expected);
});

test('ratioOf：その接続の今の位置を返し、記録がなければ null', () => {
  const t = new RatioTracker();
  assert.equal(t.ratioOf('s1'), null);
  t.set('s1', 'doc-a', 0.3);
  assert.equal(t.ratioOf('s1'), 0.3);
  t.set('s1', 'doc-a', 0.8);
  assert.equal(t.ratioOf('s1'), 0.8);
  t.delete('s1');
  assert.equal(t.ratioOf('s1'), null);
});
