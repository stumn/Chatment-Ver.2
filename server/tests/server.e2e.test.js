/**
 * サーバー全体の動作確認（REST API と Socket.IO）。データベースは偽物を使う。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { io: connect } = require('socket.io-client');
const { LoroDoc } = require('loro-crdt');
const { startTestServer } = require('./helpers/test-server');

let srv;
const clients = [];

test.before(async () => { srv = await startTestServer(); });
test.after(async () => {
  clients.forEach((c) => c.disconnect());
  await srv.docs.flushAllSaves();
  await srv.close();
});

const api = (path, opts = {}) => fetch(`${srv.url}${path}`, {
  ...opts,
  headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  body: opts.body ? JSON.stringify(opts.body) : undefined,
});

async function createRoom(extra = {}) {
  const res = await api('/api/rooms', { method: 'POST', body: { title: 't', expectedParticipants: 10 } });
  const room = await res.json();
  Object.assign(srv.models.Room.docs.find((r) => r.docId === room.docId), extra);
  return room;
}

function client() {
  const c = connect(srv.url, { transports: ['websocket'], forceNew: true });
  clients.push(c);
  return c;
}
const once = (c, event, ms = 2000) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), ms);
  c.once(event, (data) => { clearTimeout(timer); resolve(data); });
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function joined(docId, { device = 'desktop', isAdmin = false } = {}) {
  const c = client();
  await once(c, 'connect');
  c.emit('client-device', device);
  const snap = once(c, 'sync-snapshot');
  c.emit('join-doc', { docId, isAdmin });
  const doc = new LoroDoc();
  doc.import(new Uint8Array(await snap));
  return { c, doc };
}

// ─── REST ───

test('POST /api/rooms：想定参加者数は必須で、範囲外は丸める', async () => {
  assert.equal((await api('/api/rooms', { method: 'POST', body: {} })).status, 400);
  assert.equal((await api('/api/rooms', { method: 'POST', body: { expectedParticipants: 'abc' } })).status, 400);
  const res = await api('/api/rooms', { method: 'POST', body: { title: 'x', expectedParticipants: 5000 } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).expectedParticipants, 1000);
});

test('GET /api/rooms と /api/rooms/:id：想定参加者数がないルームは50で補う', async () => {
  const room = await createRoom({ expectedParticipants: undefined });
  const list = await (await api('/api/rooms')).json();
  assert.equal(list.find((r) => r.docId === room.docId).expectedParticipants, 50);
  assert.equal((await (await api(`/api/rooms/${room.docId}`)).json()).expectedParticipants, 50);
  assert.equal((await api('/api/rooms/nope')).status, 404);
});

test('GET /api/snapshot：存在しない docId は404で、文書も作らない', async () => {
  const res = await api('/api/snapshot/does-not-exist');
  assert.equal(res.status, 404);
  const docsBefore = srv.models.DocumentSnapshot.docs.length;
  await srv.docs.flushAllSaves();
  assert.equal(srv.models.DocumentSnapshot.docs.length, docsBefore);
});

test('GET /api/snapshot：非公開ルームは管理者だけ。返した新規文書は保存される', async () => {
  const room = await createRoom({ status: 'hidden' });
  assert.equal((await api(`/api/snapshot/${room.docId}`)).status, 403);
  const res = await api(`/api/snapshot/${room.docId}?admin=true`);
  assert.equal(res.status, 200);
  const doc = new LoroDoc();
  doc.import(new Uint8Array(await res.arrayBuffer()));
  assert.equal(doc.getMovableList('stream').length, 5);
  await srv.docs.flushAllSaves();
  assert.ok(srv.models.DocumentSnapshot.docs.some((d) => d.docId === room.docId));
});

test('500エラーでは内部のエラー内容を返さない', async () => {
  const original = srv.models.Room.find;
  srv.models.Room.find = () => { throw new Error('secret internal detail'); };
  try {
    const res = await api('/api/rooms');
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.ok(!JSON.stringify(body).includes('secret'));
  } finally {
    srv.models.Room.find = original;
  }
});

test('サマリー：非公開は403、管理者は見られる、日付の形が違えば400', async () => {
  const room = await createRoom();
  assert.equal((await api(`/api/rooms/${room.docId}/summary`)).status, 403);
  assert.equal((await api(`/api/rooms/${room.docId}/summary?admin=true`)).status, 200);
  assert.equal((await api(`/api/rooms/${room.docId}/summary?admin=true&day=2026-1-1`)).status, 400);
  assert.equal((await api(`/api/rooms/${room.docId}/summary/timeline?admin=true`)).status, 400);
  assert.equal((await api(`/api/rooms/${room.docId}/summary/timeline?admin=true&day=2026-12-01`)).status, 200);
  assert.equal((await api(`/api/rooms/nope/summary?admin=true`)).status, 404);

  await api(`/api/rooms/${room.docId}/summary-visibility`, { method: 'POST', body: { summaryPublic: true } });
  assert.equal((await api(`/api/rooms/${room.docId}/summary`)).status, 200);
  const snaps = await (await api(`/api/rooms/${room.docId}/summary/snapshots?day=2026-12-01`)).json();
  assert.deepEqual(snaps, { snapshots: [] });
});

test('サマリー：日付の範囲と、除く人の指定（管理者だけ）。名前は参加者には返さない', async () => {
  const room = await createRoom();
  const base = `/api/rooms/${room.docId}/summary`;
  await api(`${base}-visibility`, { method: 'POST', body: { summaryPublic: true } });
  const chat = (author, day, n) => srv.models.UserActionLog.create({
    docId: room.docId, type: 'chat', author, targetId: `chat-${n}`, timestamp: new Date(`${day}T03:00:00Z`),
  });
  await chat('sample-a', '2026-12-09', 1);
  await chat('sample-b', '2026-12-11', 2);
  await chat('sample-a', '2026-12-12', 3);

  const day = 'day=2026-12-09..2026-12-11';
  const admin = await (await api(`${base}?admin=true&${day}`)).json();
  assert.equal(admin.notes.unknownPosts.chat, 2);
  assert.deepEqual(admin.participants, ['sample-a', 'sample-b']);

  const body = { excludeUsers: ['sample-a'] };
  const excluded = await (await api(`${base}?admin=true&${day}`, { method: 'POST', body })).json();
  assert.equal(excluded.notes.unknownPosts.chat, 1);
  assert.equal(excluded.notes.excludedPeople, 1);

  // スマホ版を使った人を除く指定も、管理者だけ
  await srv.models.UserActionLog.create({
    docId: room.docId, type: 'ratio-state', author: 'sample-b', after: { ratio: 0, device: 'mobile' }, timestamp: new Date('2026-12-11T02:00:00Z'),
  });
  const mobileOf = async (query) => (await (await api(`${base}?${query}${day}`, { method: 'POST', body: { excludeMobile: true } })).json()).notes;
  assert.equal((await mobileOf('admin=true&')).excludedMobilePeople, 1);
  assert.equal((await mobileOf('')).excludedMobilePeople, 0);

  // 参加者が除く人を送っても無視する（1人分の値を引き算で割り出せないように）
  const pub = await (await api(`${base}?${day}`, { method: 'POST', body })).json();
  assert.equal(pub.notes.unknownPosts.chat, 1); // sample-b は、上で足した記録によりスマホの人として数える
  assert.equal(pub.notes.excludedPeople, 0);
  assert.ok(!JSON.stringify(pub).includes('sample-'));

  assert.equal((await api(`${base}?admin=true&day=2026-12-11..2026-12-09`)).status, 400);
  assert.equal((await api(`${base}/timeline?admin=true&${day}`)).status, 400); // 時間の流れは1日だけ
  assert.equal((await api(`${base}/timeline?admin=true&day=2026-12-09`, { method: 'POST', body })).status, 200);
  assert.equal((await api(`${base}/snapshots?admin=true&${day}`)).status, 200);
});

test('サマリーの手動保存：管理者だけ。仕切りを使う人がいなければ409、いれば保存', async () => {
  const room = await createRoom();
  const path = `/api/rooms/${room.docId}/summary/snapshots`;
  assert.equal((await api(path, { method: 'POST', body: {} })).status, 403);
  assert.equal((await api(`${path}?admin=true`, { method: 'POST', body: {} })).status, 409);

  const { c } = await joined(room.docId);
  c.emit('ratioChange', 0.95);
  await wait(50);
  const res = await api(`${path}?admin=true`, { method: 'POST', body: { note: 'メモ' } });
  assert.equal(res.status, 200);
  const saved = await res.json();
  assert.equal(saved.total, 1);
  assert.deepEqual(saved.groups, [0, 0, 0, 0, 1]);
  c.disconnect();
});

test('一定間隔のスナップショット：接続数・スマホの数つきで保存し、source=interval で読める', async () => {
  const { startIntervalSnapshot } = require('../summary-snapshots');
  const room = await createRoom();
  const pc = await joined(room.docId);
  const phone = await joined(room.docId, { device: 'mobile' });
  pc.c.emit('ratioChange', 0.95);
  await wait(50);

  const runner = startIntervalSnapshot({
    SummarySnapshot: srv.models.SummarySnapshot,
    Room: srv.models.Room,
    getLive: srv.realtime.getLiveDistribution,
    getPresence: srv.realtime.getPresence,
    listDocs: srv.realtime.listActiveDocIds,
    intervalMs: 60 * 60 * 1000, // テスト中に勝手に動かないよう長くして、tick を直接呼ぶ
  });
  await runner.tick();
  runner.stop();

  const base = `/api/rooms/${room.docId}/summary/snapshots?admin=true`;
  const interval = await (await api(`${base}&source=interval`)).json();
  assert.equal(interval.snapshots.length, 1);
  assert.equal(typeof interval.intervalMs, 'number');
  const s = interval.snapshots[0];
  assert.equal(s.source, 'interval');
  assert.deepEqual(s.groups, [0, 0, 0, 0, 1]);
  assert.equal(s.connected, 2);
  assert.equal(s.mobile, 1);
  // 省略したときは、手動・自動だけ（一定間隔の記録は混ぜない）
  const normal = await (await api(base)).json();
  assert.equal(normal.snapshots.filter((x) => x.source === 'interval').length, 0);

  // 終了したルームでは保存しない
  srv.models.Room.docs.find((r) => r.docId === room.docId).status = 'closed';
  const runner2 = startIntervalSnapshot({
    SummarySnapshot: srv.models.SummarySnapshot,
    Room: srv.models.Room,
    getLive: srv.realtime.getLiveDistribution,
    getPresence: srv.realtime.getPresence,
    listDocs: srv.realtime.listActiveDocIds,
    intervalMs: 60 * 60 * 1000,
  });
  await runner2.tick();
  runner2.stop();
  assert.equal((await (await api(`${base}&source=interval`)).json()).snapshots.length, 1);
  pc.c.disconnect();
  phone.c.disconnect();
});

// ─── Socket.IO ───

test('存在しないルーム・非公開ルームには入れない', async () => {
  const c = client();
  await once(c, 'connect');
  const err = once(c, 'room-error');
  c.emit('join-doc', { docId: 'nope' });
  assert.equal((await err).code, 'not-found');

  const hidden = await createRoom({ status: 'hidden' });
  const err2 = once(c, 'room-error');
  c.emit('join-doc', { docId: hidden.docId });
  assert.equal((await err2).code, 'hidden');
  c.disconnect();
});

test('更新はほかの参加者に届き、閉じたルームでは捨てられる', async () => {
  const room = await createRoom();
  const a = await joined(room.docId);
  const b = await joined(room.docId);

  a.doc.getMovableList('stream').get(0).get('content').insert(0, 'hello');
  a.doc.commit();
  const received = once(b.c, 'receive-update');
  a.c.emit('send-update', { docId: room.docId, update: a.doc.export({ mode: 'update' }) });
  b.doc.import(new Uint8Array(await received));
  assert.equal(b.doc.getMovableList('stream').get(0).get('content').toString(), 'hello');

  // 管理画面で終了にすると、入室中の人に知らされる
  const statusMsg = once(b.c, 'room-status');
  await api(`/api/rooms/${room.docId}/status`, { method: 'POST', body: { status: 'closed' } });
  assert.equal(await statusMsg, 'closed');

  const before = (await srv.docs.getOrCreateDoc(room.docId)).export({ mode: 'snapshot' }).length;
  const reply = once(a.c, 'room-status');
  a.doc.getMovableList('stream').get(0).get('content').insert(0, 'x');
  a.doc.commit();
  a.c.emit('send-update', { docId: room.docId, update: a.doc.export({ mode: 'update' }) });
  assert.equal(await reply, 'closed');
  const after = (await srv.docs.getOrCreateDoc(room.docId)).export({ mode: 'snapshot' }).length;
  assert.equal(after, before);
  a.c.disconnect();
  b.c.disconnect();
});

test('send-update：バイナリ以外は捨て、サーバーは止まらない', async () => {
  const room = await createRoom();
  const a = await joined(room.docId);
  const b = await joined(room.docId);
  let relayed = 0;
  b.c.on('receive-update', () => { relayed += 1; });

  const started = Date.now();
  a.c.emit('send-update', { docId: room.docId, update: { length: 1e8 } });
  a.c.emit('send-update', { docId: room.docId, update: 'abc' });
  a.c.emit('send-update', { docId: room.docId, update: [1, 2, 3] });
  // その後の正しい更新は、すぐに届く
  a.doc.getMovableList('stream').get(0).get('content').insert(0, 'ok');
  a.doc.commit();
  const received = once(b.c, 'receive-update');
  a.c.emit('send-update', { docId: room.docId, update: a.doc.export({ mode: 'update' }) });
  b.doc.import(new Uint8Array(await received));
  assert.ok(Date.now() - started < 1000, 'サーバーが止まっていない');
  assert.equal(b.doc.getMovableList('stream').get(0).get('content').toString(), 'ok');
  await wait(50);
  assert.equal(relayed, 1, 'バイナリ以外は他の人に配られない');
  a.c.disconnect();
  b.c.disconnect();
});

test('join-doc：参加者の記録に失敗しても、文書は届き、読み込み失敗とは扱わない', async () => {
  const room = await createRoom();
  const c = client();
  await once(c, 'connect');
  const ack = once(c, 'login-ack');
  c.emit('login', { userName: 'はなこ' });
  await ack;

  const original = srv.models.RoomMember.updateOne;
  srv.models.RoomMember.updateOne = async () => { throw new Error('database is down'); };
  try {
    let syncError = null;
    c.on('sync-error', (e) => { syncError = e; });
    const snap = once(c, 'sync-snapshot');
    const count = once(c, 'user-count');
    c.emit('join-doc', { docId: room.docId });
    await snap;
    assert.equal(await count, 1, '人数の知らせも届く');
    await wait(50);
    assert.equal(syncError, null, '入り直しの原因になる sync-error は送らない');
    const logged = srv.models.SystemLog.docs.some((l) => String(l.details?.message).includes('Error recording room member'));
    assert.ok(logged, '失敗はログに残す');
  } finally {
    srv.models.RoomMember.updateOne = original;
    c.disconnect();
  }
});

test('user-action：正しいものだけ保存し、名前などはソケットの情報を使う', async () => {
  const room = await createRoom();
  const { c } = await joined(room.docId);
  const ack = once(c, 'login-ack');
  c.emit('login', { userName: 'たろう', attribute: '学部生', ageGroup: '20s' });
  await ack;
  c.emit('user-action', { type: 'doc-edit', targetId: 'blk-1', after: { text: 'a' }, author: 'なりすまし' });
  c.emit('user-action', { type: 'bad type!' });
  c.emit('user-action', null);
  c.emit('user-action', { type: 'huge', after: { text: 'x'.repeat(50 * 1024) } });
  await wait(100);
  const logs = srv.models.UserActionLog.docs.filter((l) => l.docId === room.docId && l.type !== 'ratio-state');
  assert.deepEqual(logs.map((l) => l.type).sort(), ['doc-edit', 'huge']);
  const edit = logs.find((l) => l.type === 'doc-edit');
  assert.equal(edit.author, 'たろう');
  assert.equal(edit.userAttribute, '学部生');
  assert.deepEqual(edit.after, { text: 'a' });
  assert.equal(logs.find((l) => l.type === 'huge').after.truncated, true);
  c.disconnect();
});

test('仕切りの位置：PC表示の人に配られ、スマホ表示の人には配られない', async () => {
  const room = await createRoom();
  const a = await joined(room.docId);
  const b = await joined(room.docId);
  const m = await joined(room.docId, { device: 'mobile' });
  let mobileGot = false;
  m.c.on('ratioChange', () => { mobileGot = true; });
  m.c.on('ratioDelta', () => { mobileGot = true; });

  // 動いた人の分だけが、差分（ratioDelta）として、番号と1万分の1刻みの整数で届く。
  // 動いた本人には、自分の番号（ratioKey）が届く
  const myKey = once(a.c, 'ratioKey');
  const got = new Promise((resolve) => {
    b.c.on('ratioDelta', (delta) => { if (delta.s.length > 0) resolve(delta); });
  });
  a.c.emit('ratioChange', 0.3);
  const delta = await got;
  const aKey = await myKey;
  assert.equal(typeof aKey, 'number');
  assert.deepEqual(delta, { s: [aKey, 3000] });
  m.c.emit('ratioChange', 0.9); // スマホからの位置は無視される
  await wait(100);
  assert.equal(mobileGot, false);
  // ドキュメント30% = チャット70% → 「チャット多め」
  assert.deepEqual(srv.realtime.getLiveDistribution(room.docId).groups, [0, 1, 0, 0, 0]);
  assert.ok(srv.realtime.listRatioDocIds().includes(room.docId));
  [a, b, m].forEach(({ c }) => c.disconnect());
});

test('仕切りの位置：入室した人には全員分の一覧、スマホ表示に切り替えた人は「いなくなった」として届く', async () => {
  const room = await createRoom();
  const a = await joined(room.docId);
  const aKeyP = once(a.c, 'ratioKey');
  a.c.emit('ratioChange', 0.4);
  const aKey = await aKeyP;

  // あとから入った人には、入室時に全員分の一覧が届く
  const c = client();
  await once(c, 'connect');
  c.emit('client-device', 'desktop');
  const full = once(c, 'ratioChange');
  c.emit('join-doc', { docId: room.docId });
  const list = await full;
  assert.deepEqual(list.find((r) => r.id === a.c.id), { id: a.c.id, k: aKey, ratio: 0.4, docId: room.docId });

  // a がスマホ表示に切り替えると、c には「いなくなった」が届く（配信の間引きを待つ）
  const removed = new Promise((resolve) => {
    c.on('ratioDelta', (delta) => { if (delta.x?.includes(aKey)) resolve(); });
  });
  a.c.emit('client-device', 'mobile');
  await removed;
  [a.c, c].forEach((s) => s.disconnect());
});

test('入室前に届いた仕切りの位置も、入室後に反映される', async () => {
  const room = await createRoom();
  const c = client();
  await once(c, 'connect');
  c.emit('client-device', 'desktop');
  c.emit('ratioChange', 0.5);
  const snap = once(c, 'sync-snapshot');
  c.emit('join-doc', { docId: room.docId });
  await snap;
  assert.deepEqual(srv.realtime.getLiveDistribution(room.docId).groups, [0, 0, 1, 0, 0]);
  c.disconnect();
});

test('編集中のブロック：ほかの人には occupied を返し、編集終了・切断で解除する', async () => {
  const room = await createRoom();
  const a = await joined(room.docId);
  const b = await joined(room.docId);
  const begin = (c, blockId) => new Promise((r) => c.emit('edit-begin', { blockId }, r));

  assert.deepEqual(await begin(a.c, 'blk-1'), { occupied: false });
  assert.deepEqual(await begin(b.c, 'blk-1'), { occupied: true });
  a.c.emit('edit-end', { blockId: 'blk-1' });
  await wait(50);
  assert.deepEqual(await begin(b.c, 'blk-1'), { occupied: false });
  assert.deepEqual(await begin(a.c, 'blk-1'), { occupied: true });
  b.c.disconnect();
  await wait(50);
  assert.deepEqual(await begin(a.c, 'blk-1'), { occupied: false });
  assert.deepEqual(await begin(a.c, ''), { occupied: false }, '不正な blockId は押さえない');
  a.c.disconnect();
});

test('人数が入室・退室のたびに配られる', async () => {
  const room = await createRoom();
  const a = await joined(room.docId);
  const counted = once(a.c, 'user-count');
  const b = await joined(room.docId);
  assert.equal(await counted, 2);
  const after = once(a.c, 'user-count');
  b.c.disconnect();
  assert.equal(await after, 1);
  a.c.disconnect();
});
