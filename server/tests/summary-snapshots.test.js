const test = require('node:test');
const assert = require('node:assert/strict');
const { distributionChange, toShares, createDetector, nextSlot } = require('../summary-snapshots');

const cfg = { CHECK_INTERVAL_MS: 10000, MIN_PEOPLE: 3, CHANGE_THRESHOLD: 0.3, STABLE_CHECKS: 2, COOLDOWN_MS: 180000 };
const live = (groups) => ({ bands: [], groups });

test('変化量：全員が移ると1、半分が移ると0.5', () => {
  assert.equal(distributionChange(toShares([4, 0, 0, 0, 0]), toShares([0, 0, 0, 0, 4])), 1);
  assert.equal(distributionChange(toShares([4, 0, 0, 0, 0]), toShares([2, 0, 0, 0, 2])), 0.5);
});

test('自動検知：最初は基準にするだけ。小さな変化では保存しない', () => {
  const d = createDetector(cfg);
  assert.equal(d.check('r', live([5, 0, 0, 0, 0]), 0).save, false); // 基準
  assert.equal(d.check('r', live([4, 1, 0, 0, 0]), 10000).save, false); // 変化 0.2
  assert.equal(d.check('r', live([4, 1, 0, 0, 0]), 20000).save, false);
});

test('自動検知：大きな変化が2回続いたら保存。一瞬だけなら保存しない', () => {
  const d = createDetector(cfg);
  d.check('r', live([5, 0, 0, 0, 0]), 0);
  assert.equal(d.check('r', live([0, 0, 5, 0, 0]), 10000).save, false); // 1回目
  assert.equal(d.check('r', live([5, 0, 0, 0, 0]), 20000).save, false); // 元に戻った → 数え直し
  assert.equal(d.check('r', live([0, 0, 5, 0, 0]), 30000).save, false);
  const r = d.check('r', live([0, 0, 5, 0, 0]), 40000);
  assert.equal(r.save, true);
  assert.equal(r.change, 1);
});

test('自動検知：保存のあとは間隔を空ける。人数が少ないときは判定しない', () => {
  const d = createDetector(cfg);
  d.check('r', live([5, 0, 0, 0, 0]), 0);
  d.check('r', live([0, 0, 5, 0, 0]), 10000);
  assert.equal(d.check('r', live([0, 0, 5, 0, 0]), 20000).save, true);
  // すぐにまた大きく変わっても、3分たつまでは保存しない
  d.check('r', live([0, 0, 0, 0, 5]), 30000);
  assert.equal(d.check('r', live([0, 0, 0, 0, 5]), 40000).save, false);
  assert.equal(d.check('r', live([0, 0, 0, 0, 5]), 20000 + 180000).save, true);
  // 2人では判定しない
  const d2 = createDetector(cfg);
  d2.check('x', live([2, 0, 0, 0, 0]), 0);
  assert.equal(d2.check('x', live([0, 0, 0, 0, 2]), 10000).save, false);
});

test('手動で保存したら、その分布が新しい基準になる', () => {
  const d = createDetector(cfg);
  d.check('r', live([5, 0, 0, 0, 0]), 0);
  d.resetBaseline('r', live([0, 0, 5, 0, 0]));
  assert.equal(d.check('r', live([0, 0, 5, 0, 0]), 10000).save, false);
  assert.equal(d.check('r', live([0, 0, 5, 0, 0]), 20000).save, false);
});

test('一定間隔：次の区切りは間隔のちょうど倍数（1分ごとなら毎分0秒）', () => {
  assert.equal(nextSlot(0, 60000), 60000);
  assert.equal(nextSlot(59999, 60000), 60000);
  assert.equal(nextSlot(60000, 60000), 120000);
  assert.equal(nextSlot(125000, 60000), 180000);
});
