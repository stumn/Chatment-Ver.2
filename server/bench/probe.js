/**
 * サーバーの応答の遅れを測る（run.js から子プロセスとして起動される）。
 * 偽の参加者とは別のプロセスで動かし、偽の参加者側の詰まりが測定に混ざらないようにする。
 *
 * - 返事の速さ：edit-begin を 250ms ごとに送り、返事が届くまでの時間（サーバーの処理待ちを含む）
 * - 中継の速さ：A が文書の小さな変更を1秒ごとに送り、B に届くまでの時間
 * - 1人が受け取る量：B が受け取ったイベントの量（仕切りの位置のお知らせなど）
 */
const { io } = require('socket.io-client');
const { LoroDoc } = require('loro-crdt');
const { summarize } = require('./lib/stats');
const { loadClientSchema } = require('./lib/client-schema');

const schema = loadClientSchema();
const once = (socket, event, ms = 15000) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`timeout: ${event}`)), ms);
  socket.once(event, (data) => { clearTimeout(timer); resolve(data); });
});

let ackTimes = [];
let relayTimes = [];
let lost = 0;
let received = {};
let startedAt = Date.now();
const pending = []; // { bytes, sentAt }
const timers = [];

async function join(url, docId, name) {
  const socket = io(url, { transports: ['websocket'], forceNew: true, reconnection: false });
  await once(socket, 'connect');
  socket.emit('client-device', 'desktop');
  socket.emit('login', { userName: name });
  const snap = once(socket, 'sync-snapshot');
  socket.emit('join-doc', { docId });
  const doc = new LoroDoc();
  doc.import(new Uint8Array(await snap));
  return { socket, doc };
}

async function start({ url, docId }) {
  const a = await join(url, docId, '測定A');
  const b = await join(url, docId, '測定B');

  b.socket.onAny((event, ...args) => {
    const bytes = args.reduce((s, x) => s + (Buffer.isBuffer(x) || x instanceof Uint8Array ? x.byteLength : Buffer.byteLength(JSON.stringify(x ?? null))), 0);
    received[event] = received[event] || { count: 0, bytes: 0 };
    received[event].count++;
    received[event].bytes += bytes;
  });
  b.socket.on('receive-update', (update) => {
    const buf = Buffer.from(update);
    const i = pending.findIndex((p) => p.bytes.equals(buf));
    if (i !== -1) {
      relayTimes.push(Date.now() - pending[i].sentAt);
      pending.splice(i, 1);
    }
  });

  // 返事の速さ
  timers.push(setInterval(() => {
    const sentAt = process.hrtime.bigint();
    a.socket.emit('edit-begin', { blockId: 'bench-probe' }, () => {
      ackTimes.push(Number(process.hrtime.bigint() - sentAt) / 1e6);
    });
  }, 250));

  // 中継の速さ（自分専用の行のリアクションを付け外しする）
  let probeIndex = -1;
  const nodes = schema.getAllNodes(a.doc);
  if (nodes.length > 0) probeIndex = nodes[0].index;
  let toggle = 0;
  // A も、ほかの人の変更を取り込んでから操作する（bots.js と同じ理由）
  let inbox = [];
  a.socket.on('receive-update', (update) => inbox.push(new Uint8Array(update)));
  a.doc.subscribeLocalUpdates((update) => {
    pending.push({ bytes: Buffer.from(update), sentAt: Date.now() });
    a.socket.emit('send-update', { docId, update });
  });
  timers.push(setInterval(() => {
    // 3秒経っても届かないものは、届かなかったものとして数える
    while (pending.length > 0 && Date.now() - pending[0].sentAt > 3000) { pending.shift(); lost++; }
    if (probeIndex < 0) return;
    if (inbox.length > 0) { a.doc.importBatch(inbox); inbox = []; }
    schema.toggleEmojiReaction(a.doc, probeIndex, 'bench-probe', ['👍', '🎉'][toggle++ % 2]);
  }, 1000));
}

process.on('message', async (msg) => {
  if (msg.type === 'start') {
    await start(msg.config);
    process.send({ type: 'started' });
  } else if (msg.type === 'reset') {
    ackTimes = []; relayTimes = []; lost = 0; received = {}; startedAt = Date.now();
    process.send({ type: 'reset-done' });
  } else if (msg.type === 'report') {
    const seconds = (Date.now() - startedAt) / 1000;
    const perSecond = Object.fromEntries(Object.entries(received).map(([k, v]) => [k, { perSec: Math.round((v.count / seconds) * 10) / 10, bytesPerSec: Math.round(v.bytes / seconds) }]));
    process.send({ type: 'report', report: { ackMs: summarize(ackTimes), relayMs: summarize(relayTimes), relayLost: lost, receivedPerClient: perSecond } });
  } else if (msg.type === 'stop') {
    timers.forEach(clearInterval);
    process.send({ type: 'stopped' });
    setTimeout(() => process.exit(0), 100);
  }
});
