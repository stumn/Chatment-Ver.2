const test = require('node:test');
const assert = require('node:assert/strict');
const {
  groupIndexOfRatio,
  jstDayRange,
  classifyPerson,
  buildTimelines,
  extractPosts,
  computeSummary,
} = require('../summary');

// 2026-11-29 10:00（日本時間）を基準にする
const T0 = Date.parse('2026-11-29T01:00:00Z');
const MIN = 60 * 1000;
const at = (m) => new Date(T0 + m * MIN);

const state = (author, m, ratio, device = 'desktop', panel) => ({
  type: 'ratio-state', author, timestamp: at(m), before: null,
  after: { ratio, chatRatio: 1 - ratio, device, ...(panel ? { panel } : {}) },
});
const disconnect = (name, m) => ({ event: 'disconnect', timestamp: at(m), details: { userName: name } });

test('グループの境目（チャット側の割合で分ける）', () => {
  assert.equal(groupIndexOfRatio(0.0), 0); // チャット100%
  assert.equal(groupIndexOfRatio(0.1), 0); // チャット90% → だけ
  assert.equal(groupIndexOfRatio(0.11), 1);
  assert.equal(groupIndexOfRatio(0.4), 1); // チャット60% → 多め
  assert.equal(groupIndexOfRatio(0.5), 2);
  assert.equal(groupIndexOfRatio(0.6), 3); // ドキュメント60% → ドキュメント多め
  assert.equal(groupIndexOfRatio(0.9), 4); // ドキュメント90% → だけ
  assert.equal(groupIndexOfRatio(1.0), 4);
});

test('日本時間の1日の範囲', () => {
  const { from, to } = jstDayRange('2026-11-29');
  assert.equal(new Date(from).toISOString(), '2026-11-28T15:00:00.000Z');
  assert.equal(to - from, 24 * 60 * MIN);
});

test('B-1：いちばん長くいたグループに入れる', () => {
  // チャットだけに10分、半々に20分 → 半々
  const segs = [
    { start: 0, end: 10, ratio: 0.0, device: 'desktop' },
    { start: 10, end: 30, ratio: 0.5, device: 'desktop' },
  ];
  assert.deepEqual(classifyPerson(segs, -Infinity, Infinity), { kind: 'group', index: 2 });
});

test('同じ長さのときは半々に近いほう、それも同じなら半々', () => {
  const tie1 = [
    { start: 0, end: 10, ratio: 0.0, device: 'desktop' }, // チャットだけ
    { start: 10, end: 20, ratio: 0.3, device: 'desktop' }, // チャット多め
  ];
  assert.deepEqual(classifyPerson(tie1, -Infinity, Infinity), { kind: 'group', index: 1 });
  const tie2 = [
    { start: 0, end: 10, ratio: 0.3, device: 'desktop' }, // チャット多め
    { start: 10, end: 20, ratio: 0.7, device: 'desktop' }, // ドキュメント多め
  ];
  assert.deepEqual(classifyPerson(tie2, -Infinity, Infinity), { kind: 'group', index: 2 });
});

test('スマホの時間のほうが長い人はスマホ、比率が分からない人は不明', () => {
  const mobile = [
    { start: 0, end: 5, ratio: 0.5, device: 'desktop' },
    { start: 5, end: 20, ratio: 0, device: 'mobile' },
  ];
  assert.deepEqual(classifyPerson(mobile, -Infinity, Infinity), { kind: 'mobile' });
  const unknown = [{ start: 0, end: 10, ratio: null, device: 'desktop' }];
  assert.deepEqual(classifyPerson(unknown, -Infinity, Infinity), { kind: 'unknown' });
});

test('過去データ：split-drag-start の before で、それまでの比率をさかのぼって埋める', () => {
  const actionLogs = [
    { type: 'split-drag-start', author: 'a', timestamp: at(30), before: 0.05 },
    { type: 'split-drag-end', author: 'a', timestamp: at(31), before: 0.05, after: 0.5 },
  ];
  const systemLogs = [
    { event: 'join-doc', timestamp: at(0), details: { userName: 'a' } },
    disconnect('a', 40),
  ];
  const segs = buildTimelines(actionLogs, systemLogs, { until: T0 + 100 * MIN }).get('a');
  assert.deepEqual(segs.map((s) => [(s.start - T0) / MIN, (s.end - T0) / MIN, s.ratio]), [
    [0, 31, 0.05], // 入室〜ドラッグ終了まで：before の値でさかのぼる
    [31, 40, 0.5],
  ]);
});

test('ratio-state が始まったあとは、古い形式のログを使わない', () => {
  const actionLogs = [
    state('a', 0, 0.5),
    { type: 'ratio-change', author: 'a', timestamp: at(5), before: { ratio: 0.5 }, after: { ratio: 0.0 } },
  ];
  const segs = buildTimelines(actionLogs, [disconnect('a', 10)], { until: T0 + 100 * MIN }).get('a');
  assert.deepEqual(segs.map((s) => s.ratio), [0.5]);
});

test('サーバーの再起動で区間を閉じる', () => {
  const segs = buildTimelines([state('a', 0, 0.5)], [{ event: 'server-start', timestamp: at(10) }], {
    until: T0 + 100 * MIN,
  }).get('a');
  assert.equal((segs[0].end - T0) / MIN, 10);
});

test('投稿：ブロックごとに初めて本文が入った1回だけ数える', () => {
  const logs = [
    { type: 'chat', author: 'a', timestamp: at(1), targetId: 'chat-1' },
    // 空の行の追加 → 本文あり → 消して書き直し（二重に数えない）
    { type: 'doc-add', author: 'a', timestamp: at(2), targetId: 'blk-1', contentPreview: '' },
    { type: 'doc-edit', author: 'a', timestamp: at(3), targetId: 'blk-1', before: { text: '' }, after: { text: 'こんにちは' } },
    { type: 'doc-edit', author: 'a', timestamp: at(4), targetId: 'blk-1', before: { text: 'こんにちは' }, after: { text: '' } },
    { type: 'doc-edit', author: 'a', timestamp: at(5), targetId: 'blk-1', before: { text: '' }, after: { text: 'やり直し' } },
    // 作成の記録が抜けて「前にも本文あり」しかないブロックも数える
    { type: 'doc-edit', author: 'b', timestamp: at(6), targetId: 'blk-2', before: { text: 'x' }, after: { text: 'xy' } },
    // チャットのブロックの編集は数えない
    { type: 'doc-edit', author: 'a', timestamp: at(7), targetId: 'chat-1', before: { text: '' }, after: { text: '編集' } },
    // unknown は数えない
    { type: 'chat', author: 'unknown', timestamp: at(8), targetId: 'chat-2' },
  ];
  const posts = extractPosts(logs);
  assert.deepEqual(posts.map((p) => `${p.author}:${p.source}`), ['a:chat', 'a:doc', 'b:doc']);
});

test('computeSummary：人数・投稿・注記と、日ごとの期間', () => {
  const day2 = 24 * 60; // 翌日の同じ時刻（分）
  const actionLogs = [
    state('chatter', 0, 0.0),
    { type: 'chat', author: 'chatter', timestamp: at(5), targetId: 'chat-1' },
    state('writer', 0, 1.0),
    { type: 'doc-add', author: 'writer', timestamp: at(6), targetId: 'blk-1', contentPreview: '本文' },
    state('phone', 0, 0, 'mobile', 'chat'),
    { type: 'chat', author: 'phone', timestamp: at(7), targetId: 'chat-2' },
    { type: 'chat', author: 'ghost', timestamp: at(8), targetId: 'chat-3' }, // 比率の記録なし → 不明
    state('nextday', day2, 0.5),
  ];
  const systemLogs = [disconnect('chatter', 30), disconnect('writer', 30), disconnect('phone', 30), disconnect('nextday', day2 + 30)];
  const now = T0 + 3 * day2 * MIN;

  const all = computeSummary({ actionLogs, systemLogs, period: 'all', now });
  assert.deepEqual(all.days, ['2026-11-29', '2026-11-30']);
  assert.deepEqual(all.groups.map((g) => g.people), [1, 0, 1, 0, 1]);
  assert.deepEqual(all.groups.map((g) => [g.chatPosts, g.docPosts]), [[1, 0], [0, 0], [0, 0], [0, 0], [0, 1]]);
  assert.equal(all.notes.mobilePeople, 1);
  assert.equal(all.notes.unknownPeople, 1);
  assert.deepEqual(all.notes.mobilePosts, { chat: 1, doc: 0 });
  assert.deepEqual(all.notes.unknownPosts, { chat: 1, doc: 0 });

  const d1 = computeSummary({ actionLogs, systemLogs, period: '2026-11-29', now });
  assert.deepEqual(d1.groups.map((g) => g.people), [1, 0, 0, 0, 1]);
  const d2 = computeSummary({ actionLogs, systemLogs, period: '2026-11-30', now });
  assert.deepEqual(d2.groups.map((g) => g.people), [0, 0, 1, 0, 0]);
  assert.equal(d2.notes.totalPeople, 1);

  // 名前が返り値に含まれないこと
  const json = JSON.stringify(all);
  for (const name of ['chatter', 'writer', 'phone', 'ghost', 'nextday']) assert.ok(!json.includes(name));
});
