const test = require('node:test');
const assert = require('node:assert/strict');
const {
  groupIndexOfRatio,
  fineBandIndexOfRatio,
  groupIndexOfFineBand,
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
  assert.equal(groupIndexOfRatio(0.41), 2); // チャット59% → 半々
  assert.equal(groupIndexOfRatio(0.5), 2); // 最初の位置
  assert.equal(groupIndexOfRatio(0.59), 2);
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
  assert.deepEqual(classifyPerson(segs, -Infinity, Infinity), { kind: 'group', index: 2, fineBand: 4 });
});

test('同じ長さのときは半々に近いほう、それも同じなら半々', () => {
  const tie1 = [
    { start: 0, end: 10, ratio: 0.0, device: 'desktop' }, // チャットだけ
    { start: 10, end: 20, ratio: 0.3, device: 'desktop' }, // チャット多め
  ];
  assert.deepEqual(classifyPerson(tie1, -Infinity, Infinity), { kind: 'group', index: 1, fineBand: 2 });
  const tie2 = [
    { start: 0, end: 10, ratio: 0.3, device: 'desktop' }, // チャット多め
    { start: 10, end: 20, ratio: 0.7, device: 'desktop' }, // ドキュメント多め
  ];
  // 半々には一度もいないので、10%ごとの帯は平均の位置（ドキュメント50%＝チャット50〜60%）にする
  assert.deepEqual(classifyPerson(tie2, -Infinity, Infinity), { kind: 'group', index: 2, fineBand: 4 });
});

test('10%ごとの帯：境目ちょうどは半々から遠いほう。どの帯も1つのグループに収まる', () => {
  assert.equal(fineBandIndexOfRatio(0), 0); // チャット100%
  assert.equal(fineBandIndexOfRatio(0.1), 0); // チャット90%ちょうど → チャット90〜100%（チャットだけ）
  assert.equal(fineBandIndexOfRatio(0.4), 3); // チャット60%ちょうど → チャット60〜70%（チャット多め）
  assert.equal(fineBandIndexOfRatio(0.5), 4); // 動かしていない人（ちょうど半々）→ チャット50〜60%
  assert.equal(fineBandIndexOfRatio(0.6), 6); // チャット40%ちょうど → チャット30〜40%（ドキュメント多め）
  assert.equal(fineBandIndexOfRatio(0.9), 9);
  assert.equal(fineBandIndexOfRatio(1), 9);
  for (let i = 0; i <= 1000; i++) {
    const r = i / 1000;
    assert.equal(groupIndexOfFineBand(fineBandIndexOfRatio(r)), groupIndexOfRatio(r), `ratio ${r}`);
  }
});

test('グループの中で、いちばん長くいた10%の帯に入れる', () => {
  // チャットだけ(帯0)に4分、チャット多め(帯1)に3分・(帯3)に5分 → チャット多めの帯3
  const segs = [
    { start: 0, end: 4, ratio: 0.02, device: 'desktop' },
    { start: 4, end: 7, ratio: 0.17, device: 'desktop' },
    { start: 7, end: 12, ratio: 0.32, device: 'desktop' },
  ];
  assert.deepEqual(classifyPerson(segs, -Infinity, Infinity), { kind: 'group', index: 1, fineBand: 3 });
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
  // 10%ごと：チャット100%(帯0)・半々ちょうど(帯4)・ドキュメント100%(帯9)。色分け用のグループ番号もつく
  assert.equal(all.fineBands.length, 10);
  assert.deepEqual(all.fineBands.map((b) => b.group).join(''), '0111223334');
  assert.deepEqual(all.fineBands.map((b, i) => (b.people ? i : -1)).filter((i) => i >= 0), [0, 4, 9]);
  // 誰も仕切りを動かしていないので、全員が「動かさなかった人」。投稿も同じ
  assert.deepEqual(all.fineBands.map((b) => b.notMovedPeople), all.fineBands.map((b) => b.people));
  assert.deepEqual(all.groups.map((g) => [g.notMovedChatPosts, g.notMovedDocPosts]), [[1, 0], [0, 0], [0, 0], [0, 0], [0, 1]]);
  assert.equal(all.fineBands[0].chatPosts, 1);
  assert.equal(all.fineBands[9].docPosts, 1);
  // 5グループごとに足すと、グループの数と同じ
  for (const f of ['people', 'notMovedPeople', 'chatPosts', 'docPosts', 'notMovedChatPosts', 'notMovedDocPosts']) {
    const sums = [0, 0, 0, 0, 0];
    for (const b of all.fineBands) sums[b.group] += b[f];
    assert.deepEqual(sums, all.groups.map((g) => g[f]), f);
  }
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

// ─── 時間の流れ ───
const { computeTimeline, chooseBinMs, bandIndexOfRatio } = require('../summary');

test('帯の番号（上端=チャット100% が 0、20本）', () => {
  assert.equal(bandIndexOfRatio(0), 0);
  assert.equal(bandIndexOfRatio(0.5), 10);
  assert.equal(bandIndexOfRatio(1), 19);
});

test('グループの境目（10・40・60・90%）が、帯の切れ目に重なる', () => {
  // 境目の帯は、どれか1つのグループの中だけに入っている
  for (let band = 0; band < 20; band++) {
    const lo = band / 20 + 0.001;
    const hi = (band + 1) / 20 - 0.001;
    assert.equal(groupIndexOfRatio(lo), groupIndexOfRatio(hi), `帯 ${band} がグループをまたいでいる`);
  }
});

test('区切りの長さは60本前後になるように選ぶ', () => {
  assert.equal(chooseBinMs(90 * MIN), 2 * MIN); // 90分 → 2分ごと
  assert.equal(chooseBinMs(8 * 60 * MIN), 10 * MIN); // 8時間 → 10分ごと
});

test('computeTimeline：区切りごとの平均人数と、管理者用の個人の推移', () => {
  // 10:00〜10:20 に a がチャットだけ、10:00〜10:10 に b が半々、10:10〜10:20 に b がスマホ
  const actionLogs = [
    state('a', 0, 0.0),
    state('b', 0, 0.5),
    state('b', 10, 0, 'mobile', 'chat'),
    { type: 'chat', author: 'a', timestamp: at(3), targetId: 'chat-1' },
  ];
  const systemLogs = [disconnect('a', 20), disconnect('b', 20)];
  const now = T0 + 24 * 60 * MIN;
  const tl = computeTimeline({ actionLogs, systemLogs, period: '2026-11-29', now, includePeople: true });
  assert.equal(tl.binMs, MIN); // 20分 → 1分ごと
  assert.equal(tl.bins.length, 20);
  assert.deepEqual(tl.bins[0].groups, [1, 0, 1, 0, 0]); // 最初の1分：a と b
  assert.deepEqual(tl.bins[15].groups, [1, 0, 0, 0, 0]); // b はスマホへ
  assert.equal(tl.bins[15].mobile, 1);
  assert.equal(tl.bins[0].bands[0], 1); // a は一番上の帯
  assert.equal(tl.bins[0].bands[10], 1); // b は真ん中の帯
  const a = tl.people.find((p) => p.name === 'a');
  assert.equal(a.group, 0);
  assert.equal(a.chatPosts, 1);
  const b = tl.people.find((p) => p.name === 'b');
  assert.deepEqual(b.segments.map((s) => [s.device, s.group]), [['desktop', 2], ['mobile', null]]);

  // includePeople が false なら名前を返さない
  const pub = computeTimeline({ actionLogs, systemLogs, period: '2026-11-29', now });
  assert.equal(pub.people, undefined);
  assert.ok(!JSON.stringify(pub).includes('"a"'));
});

test('computeTimeline：区切りの途中で始まる区間は、いた時間の分だけ数える', () => {
  // 10:00:30 から 10:02 まで（1分ごとの区切り）
  const actionLogs = [{ ...state('a', 0, 0.0), timestamp: new Date(T0 + 30 * 1000) }];
  const tl = computeTimeline({ actionLogs, systemLogs: [disconnect('a', 2)], period: '2026-11-29', now: T0 + 60 * MIN });
  assert.deepEqual(tl.bins.map((b) => b.groups[0]), [0.5, 1]);
});

test('computeTimeline：その日に誰もいなければ空', () => {
  const tl = computeTimeline({ actionLogs: [state('a', 0, 0)], systemLogs: [disconnect('a', 5)], period: '2026-12-25', now: T0 + 60 * MIN });
  assert.equal(tl.range, null);
  assert.deepEqual(tl.bins, []);
});

// ─── 自分で仕切りを動かしたか ───
const { isOwnMove } = require('../summary');

test('自分で動かした操作：ドラッグ・ダブルクリック・丸のクリック。ジャンプと、前後が同じものは除く', () => {
  const log = (type, before, after, extra = {}) => ({ type, author: 'a', timestamp: at(0), before, after, ...extra });
  assert.equal(isOwnMove(log('split-drag-end', 0.5, 0.3)), true);
  assert.equal(isOwnMove(log('split-drag-end', 0.5, 0.5)), false); // つまんだだけ
  assert.equal(isOwnMove(log('telomere-click', { ratio: 0.5 }, { ratio: 0.8 })), true);
  assert.equal(isOwnMove(log('ratio-change', { ratio: 0.3 }, { ratio: 0.5 })), true); // ダブルクリック
  assert.equal(isOwnMove(log('ratio-change', { ratio: 0.5 }, { ratio: 0.5 })), false); // 半々でダブルクリック
  assert.equal(isOwnMove(log('ratio-change', { ratio: 0.1 }, { ratio: 0.4, cause: 'jump' })), false);
  assert.equal(isOwnMove(log('ratio-change', { ratio: 0.1 }, { ratio: 0.4 }, { actionDetails: 'ジャンプによりスプリット比率を 40% に変更しました' })), false);
  assert.equal(isOwnMove(log('split-drag-start', 0.5, undefined)), false); // つまみ始めだけでは数えない
});

test('computeSummary：仕切りを一度も動かさなかった人を、グループごとと合計で数える', () => {
  const actionLogs = [
    state('still', 0, 0.5), // 動かさない → 半々・動かさなかった人
    state('mover', 0, 0.5),
    { type: 'split-drag-end', author: 'mover', timestamp: at(1), before: 0.5, after: 0.05 },
    state('mover', 2, 0.05), // 動かした → チャットだけ
    state('jumped', 0, 0.1),
    { type: 'ratio-change', author: 'jumped', timestamp: at(1), before: { ratio: 0.1 }, after: { ratio: 0.3, cause: 'jump' } },
    state('jumped', 1, 0.3), // ジャンプで動いただけ → チャット多め・動かさなかった人
    state('phone', 0, 0, 'mobile', 'chat'), // スマホは数えない
  ];
  const systemLogs = ['still', 'mover', 'jumped', 'phone'].map((n) => disconnect(n, 30));
  const r = computeSummary({ actionLogs, systemLogs, period: 'all', now: T0 + 60 * MIN });
  assert.deepEqual(r.groups.map((g) => g.people), [1, 1, 1, 0, 0]);
  assert.deepEqual(r.groups.map((g) => g.notMovedPeople), [0, 1, 1, 0, 0]);
  assert.equal(r.notes.notMovedPeople, 2);
  assert.equal(r.notes.mobilePeople, 1);
  // 10%ごと：mover はチャット90〜100%、jumped は70〜80%、still は50〜60%。動かさなかったのは後の2人
  assert.deepEqual(r.fineBands.map((b) => b.people), [1, 0, 1, 0, 1, 0, 0, 0, 0, 0]);
  assert.deepEqual(r.fineBands.map((b) => b.notMovedPeople), [0, 0, 1, 0, 1, 0, 0, 0, 0, 0]);
});

// ─── 日付の範囲と、参加者を除いた集計 ───
const { parsePeriod } = require('../summary');
const DAY = 24 * 60; // 分

test('parsePeriod：全期間・1日・範囲（両端の日を含む）。形や順番がおかしければ null', () => {
  assert.deepEqual(parsePeriod('all'), { from: -Infinity, to: Infinity });
  assert.deepEqual(parsePeriod('2026-11-29'), jstDayRange('2026-11-29'));
  const r = parsePeriod('2026-12-09..2026-12-11');
  assert.equal(new Date(r.from).toISOString(), '2026-12-08T15:00:00.000Z');
  assert.equal(r.to - r.from, 3 * DAY * MIN);
  assert.deepEqual(parsePeriod('2026-11-29..2026-11-29'), jstDayRange('2026-11-29'));
  for (const bad of ['', '2026-1-1', '2026-02-30', '2026-12-11..2026-12-09', '2026-12-09..', 'a..b', '2026-12-09..2026-12-10..2026-12-11']) {
    assert.equal(parsePeriod(bad), null, bad);
  }
});

test('computeSummary：日付の範囲は、範囲の中だけを通して1回ずつ数える', () => {
  const actionLogs = [
    state('a', 0, 0), state('a', DAY, 0), // 1・2日目
    state('b', DAY, 1), // 2日目
    state('c', 2 * DAY, 0.5), // 3日目
    { type: 'chat', author: 'a', timestamp: at(1), targetId: 'chat-1' },
    { type: 'chat', author: 'a', timestamp: at(DAY + 1), targetId: 'chat-2' },
    { type: 'chat', author: 'c', timestamp: at(2 * DAY + 1), targetId: 'chat-3' },
  ];
  const systemLogs = [disconnect('a', 30), disconnect('a', DAY + 30), disconnect('b', DAY + 30), disconnect('c', 2 * DAY + 30)];
  const r = computeSummary({ actionLogs, systemLogs, period: '2026-11-29..2026-11-30', now: T0 + 9 * DAY * MIN });
  assert.deepEqual(r.groups.map((g) => g.people), [1, 0, 0, 0, 1]); // 2日ともいた a は1人
  assert.equal(r.groups[0].chatPosts, 2);
  assert.deepEqual(r.days, ['2026-11-29', '2026-11-30', '2026-12-01']); // 日の一覧は範囲で減らない
});

test('除いた人は人数・投稿・時間の流れに入らず、その人の行を別の人の投稿にもしない', () => {
  const actionLogs = [
    state('teacher', 0, 0), state('student', 0, 1),
    { type: 'chat', author: 'teacher', timestamp: at(1), targetId: 'chat-1' },
    { type: 'doc-add', author: 'teacher', timestamp: at(2), targetId: 'blk-1', contentPreview: '本文' },
    { type: 'doc-edit', author: 'student', timestamp: at(3), targetId: 'blk-1', before: { text: '本文' }, after: { text: '本文を直した' } },
  ];
  const systemLogs = [disconnect('teacher', 10), disconnect('student', 10)];
  const input = { actionLogs, systemLogs, period: '2026-11-29', now: T0 + DAY * MIN, excludeUsers: ['teacher', 'いない人'] };
  const r = computeSummary({ ...input, includeParticipants: true });
  assert.deepEqual(r.groups.map((g) => g.people), [0, 0, 0, 0, 1]);
  assert.equal(r.groups.reduce((n, g) => n + g.chatPosts + g.docPosts, 0), 0);
  assert.equal(r.notes.totalPeople, 1);
  assert.equal(r.notes.excludedPeople, 1);
  assert.deepEqual(r.participants, ['student', 'teacher']); // 選び直せるよう、除いた人も残す
  assert.equal(computeSummary(input).participants, undefined);

  const tl = computeTimeline({ ...input, includePeople: true });
  assert.deepEqual(tl.bins[0].groups, [0, 0, 0, 0, 1]);
  assert.deepEqual(tl.people.map((p) => p.name), ['student']);
});

test('excludeMobile：期間中に一度でもスマホ版を使った人を、比率・投稿・時間の流れから除く', () => {
  const actionLogs = [
    state('pc', 0, 0), state('pc', DAY, 0, 'mobile', 'chat'), // 1日目はPCだけ、2日目はスマホ
    state('both', 0, 1), state('both', 25, 0, 'mobile', 'chat'), // PCのほうが長いが、スマホも使った
    state('phone', 0, 0, 'mobile', 'chat'),
    { type: 'chat', author: 'both', timestamp: at(1), targetId: 'chat-1' },
    { type: 'chat', author: 'pc', timestamp: at(2), targetId: 'chat-2' },
  ];
  const systemLogs = ['pc', 'both', 'phone'].map((n) => disconnect(n, 30)).concat(disconnect('pc', DAY + 5));
  const input = { actionLogs, systemLogs, period: '2026-11-29', now: T0 + 3 * DAY * MIN };
  assert.deepEqual(computeSummary(input).groups.map((g) => g.people), [1, 0, 0, 0, 1]); // これまでどおり both も数える

  const r = computeSummary({ ...input, excludeMobile: true });
  assert.deepEqual(r.groups.map((g) => g.people), [1, 0, 0, 0, 0]); // 別の日にスマホを使った pc は残る
  assert.equal(r.groups.reduce((n, g) => n + g.chatPosts, 0), 1);
  assert.deepEqual([r.notes.totalPeople, r.notes.mobilePeople, r.notes.excludedMobilePeople], [1, 0, 2]);

  // 名前で除いた人とは二重に数えない。範囲を広げると pc もスマホを使った人になる
  assert.equal(computeSummary({ ...input, excludeMobile: true, excludeUsers: ['both'] }).notes.excludedMobilePeople, 1);
  assert.equal(computeSummary({ ...input, excludeMobile: true, period: 'all' }).notes.totalPeople, 0);

  const tl = computeTimeline({ ...input, excludeMobile: true, includePeople: true });
  assert.deepEqual(tl.people.map((p) => p.name), ['pc']);
  assert.ok(tl.bins.every((b) => b.mobile === 0 && b.groups[4] === 0));
});
