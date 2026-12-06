/**
 * 偽の参加者をまとめて動かす（run.js から子プロセスとして起動される）。
 *
 * 1人ずつ本物の画面と同じ手順で入室し（端末の種類 → ログイン → 入室）、
 * 仕切りのドラッグ・チャットの投稿・リアクション・文書の編集を、ばらばらの間隔で行う。
 * 文書の変更は、画面側の schema.ts の関数をそのまま使って作る。
 *
 * 文書は、このプロセスの偽の参加者全員で1つを共有する。
 * - ほかの人の変更はためておき、誰かが操作する直前にまとめて取り込む。
 *   （本物の画面は常に最新の文書に対して操作する。取り込まずに古い文書に対して操作し続けると、
 *     すべての変更が「同時に起きた変更」になり、サーバーで合わせる手間が実際より大きく膨らむ）
 * - 操作するときは、その人の peer ID に切り替えてから変更する。サーバーから見ると、
 *   一人ひとりが自分の画面で変更したのと同じ形になる。
 *   （一人ひとりが文書を持つと、200人がそれぞれ全員の変更を取り込むことになり、偽の参加者の側が詰まる）
 */
const { io } = require('socket.io-client');
const { LoroDoc } = require('loro-crdt');
const { monitorEventLoopDelay } = require('perf_hooks');
const { loadClientSchema } = require('./lib/client-schema');

const schema = loadClientSchema();

/** 1人あたりの平均の間隔（秒）。heavy は normal の3倍の頻度 */
const PROFILES = {
  normal: { dragEvery: 30, chatEvery: 120, reactionEvery: 30, editEvery: 180 },
  heavy: { dragEvery: 10, chatEvery: 40, reactionEvery: 10, editEvery: 60 },
};
const DRAG_SEND_INTERVAL_MS = 100; // 画面と同じ（useSyncedSplitView）
const EMOJIS = ['👍', '❤️', '😂', '🎉', '👀', '✨'];
const PHRASES = [
  'なるほど', 'それは面白い視点ですね', '質問です。いまの例はどういう場面を想定していますか？',
  '前のスライドの図をもう一度見たいです', '賛成です', '具体例があると分かりやすいと思いました',
  'ここは少し難しかった', '資料のリンクはどこにありますか', 'メモ：あとで調べる', '同じことを考えていました',
];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
/** 平均 mean 秒の、ばらつきのある待ち時間（ミリ秒） */
const nextDelay = (mean) => -Math.log(1 - Math.random()) * mean * 1000;
const once = (socket, event, ms = 15000) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`timeout: ${event}`)), ms);
  socket.once(event, (data) => { clearTimeout(timer); resolve(data); });
});

let stats;
let loopDelay;
let cpuStart;
let wallStart;
function resetStats() {
  stats = { sent: {}, receivedBytes: {}, receivedCount: {}, errors: {} };
  cpuStart = process.cpuUsage();
  wallStart = Date.now();
  loopDelay?.disable();
  loopDelay = monitorEventLoopDelay({ resolution: 10 });
  loopDelay.enable();
}
resetStats();
const inc = (obj, key, n = 1) => { obj[key] = (obj[key] || 0) + n; };
const sizeOf = (args) => args.reduce((sum, a) => sum + (a instanceof Uint8Array || Buffer.isBuffer(a) ? a.byteLength : Buffer.byteLength(JSON.stringify(a ?? null))), 0);

/** このプロセスの偽の参加者が共有する文書 */
const shared = { doc: null, inbox: [], current: null, listener: null };

const bots = [];
const timers = new Set();
let stopped = false;
function later(fn, ms) {
  const t = setTimeout(() => { timers.delete(t); if (!stopped) fn(); }, ms);
  timers.add(t);
}

class Bot {
  constructor(i, { url, docId, profile, disable = [] }) {
    this.i = i;
    this.docId = docId;
    this.profile = profile;
    this.disable = new Set(disable);
    // プロセスをまたいでも重ならない peer ID（offset ごとに分けている）
    this.peerId = BigInt(1_000_000 + i);
    this.author = { displayName: `参加者${i}`, realName: `bot${i}`, userId: `bot-${i}` };
    this.ratio = Math.random();
    this.socket = io(url, { transports: ['websocket'], forceNew: true, reconnection: false });
    this.socket.onAny((event, ...args) => {
      inc(stats.receivedCount, event);
      inc(stats.receivedBytes, event, sizeOf(args));
    });
    this.socket.on('sync-error', (e) => inc(stats.errors, `sync-error:${e?.code}`));
    this.socket.on('room-error', (e) => inc(stats.errors, `room-error:${e?.code}`));
    this.socket.on('connect_error', () => inc(stats.errors, 'connect_error'));
  }

  emit(event, ...args) {
    inc(stats.sent, event);
    this.socket.emit(event, ...args);
  }

  get doc() {
    return shared.doc;
  }

  /** ためておいた、ほかの人の変更を取り込む */
  catchUp() {
    if (shared.inbox.length === 0) return;
    shared.doc.importBatch(shared.inbox);
    shared.inbox = [];
  }

  /** 画面の schema.ts の関数で文書を変える（操作ログも画面と同じものを送る） */
  withSchema(fn) {
    this.catchUp();
    shared.doc.setPeerId(this.peerId);
    shared.current = this;
    schema.setUserActionSender((payload) => this.emit('user-action', payload));
    try { fn(); } finally {
      schema.setUserActionSender(null);
      shared.current = null;
    }
  }

  async join() {
    await once(this.socket, 'connect');
    this.emit('client-device', 'desktop');
    const ack = once(this.socket, 'login-ack');
    this.emit('login', { userName: this.author.displayName, attribute: '学部生', ageGroup: '20s' });
    const snap = once(this.socket, 'sync-snapshot');
    this.emit('join-doc', { docId: this.docId });
    const snapshot = new Uint8Array(await snap);
    if (!shared.doc) {
      // 最初に入室した人の文書を、このプロセスで共有する。変更は、そのとき操作している人の接続で送る
      shared.doc = new LoroDoc();
      shared.doc.import(snapshot);
      shared.doc.subscribeLocalUpdates((update) => shared.current?.emit('send-update', { docId: this.docId, update }));
      // ほかの人の変更は、この人の接続で受け取ったものを取り込む（同じプロセスの人の変更は、すでに文書にある）
      shared.listener = this;
      this.socket.on('receive-update', (update) => shared.inbox.push(new Uint8Array(update)));
    } else {
      // 入室までのあいだに入った変更も取り込む（すでにあるものは重ねて取り込んでも変わらない）
      shared.inbox.push(snapshot);
    }
    await ack;
    this.emit('ratioChange', this.ratio);
  }

  start() {
    const p = PROFILES[this.profile];
    if (!this.disable.has('drag')) later(() => this.drag(), nextDelay(p.dragEvery));
    if (!this.disable.has('chat')) later(() => this.chat(), nextDelay(p.chatEvery));
    if (!this.disable.has('reaction')) later(() => this.react(), nextDelay(p.reactionEvery));
    if (!this.disable.has('edit')) later(() => this.edit(), nextDelay(p.editEvery));
  }

  /** 仕切りを1〜3秒ドラッグする（画面と同じく 100ms ごとに送り、最後に操作ログ） */
  drag() {
    const start = this.ratio;
    const target = Math.random();
    // ドラッグの長さ（1〜3秒）を先に決め、送る間隔で割って送る回数にする
    // （以前は回数を固定していたため、送る間隔を短くするとドラッグも短くなっていた）
    const durationMs = 1000 + Math.random() * 2000;
    const steps = Math.max(1, Math.round(durationMs / DRAG_SEND_INTERVAL_MS));
    this.emit('user-action', { type: 'split-drag-start', actionDetails: '仕切り位置ドラッグ開始', before: Number(start.toFixed(3)) });
    for (let s = 1; s <= steps; s++) {
      later(() => {
        this.ratio = start + ((target - start) * s) / steps;
        this.emit('ratioChange', this.ratio);
        if (s === steps) {
          this.emit('user-action', { type: 'split-drag-end', actionDetails: `仕切り位置ドラッグ終了 (${steps * DRAG_SEND_INTERVAL_MS}ms)`, before: Number(start.toFixed(3)), after: Number(this.ratio.toFixed(3)) });
        }
      }, s * DRAG_SEND_INTERVAL_MS);
    }
    later(() => this.drag(), steps * DRAG_SEND_INTERVAL_MS + nextDelay(PROFILES[this.profile].dragEvery));
  }

  chat() {
    this.withSchema(() => schema.addChatNode(this.doc, pick(PHRASES), this.author));
    later(() => this.chat(), nextDelay(PROFILES[this.profile].chatEvery));
  }

  /**
   * 条件に合う行を、ランダムに1つ選ぶ（{ index, map }）。
   * 全部の行を読む getAllNodes は、行が多いと偽の参加者の側が重くなるので使わない。
   */
  pickBlock(match) {
    const stream = this.doc.getMovableList('stream');
    for (let tries = 0; tries < 10 && stream.length > 0; tries++) {
      const index = Math.floor(Math.random() * stream.length);
      const map = stream.get(index);
      if (map && match(map)) return { index, map };
    }
    return null;
  }

  react() {
    this.catchUp();
    const target = this.pickBlock((m) => String(m.get('content') ?? '').trim().length > 0);
    if (target) {
      this.withSchema(() => schema.toggleEmojiReaction(this.doc, target.index, this.author.userId, pick(EMOJIS)));
    }
    later(() => this.react(), nextDelay(PROFILES[this.profile].reactionEvery));
  }

  /** 文書の行を5〜15秒かけて編集する（編集中の知らせ → 入力欄を離れたときに保存） */
  edit() {
    this.catchUp();
    const target = this.pickBlock((m) => m.get('type') === 'doc');
    if (target) {
      const blockId = target.map.get('blockId');
      const base = schema.captureEditBase(this.doc, target.index);
      this.socket.emit('edit-begin', { blockId }, () => {});
      inc(stats.sent, 'edit-begin');
      later(() => this.emit('edit-active', { blockId }), 3000);
      later(() => {
        // 編集のあいだに、ほかの人の変更で行の位置が変わっていることがあるので、取り込んでから確かめる
        this.catchUp();
        const stream = this.doc.getMovableList('stream');
        let index = target.index;
        if (stream.get(index)?.get('blockId') !== blockId) {
          index = -1;
          for (let i = 0; i < stream.length; i++) if (stream.get(i).get('blockId') === blockId) { index = i; break; }
        }
        if (index >= 0) {
          const current = String(stream.get(index).get('content') ?? '');
          const text = current + (current ? ' ' : '') + pick(PHRASES);
          this.withSchema(() => schema.updateDocContent(this.doc, index, text, this.author, base));
        }
        this.emit('edit-end', { blockId });
      }, 5000 + Math.random() * 10000);
    }
    later(() => this.edit(), nextDelay(PROFILES[this.profile].editEvery));
  }
}

async function startBots({ url, docId, users, profile, rampMs, disable, offset = 0 }) {
  const gap = rampMs / users;
  const joins = [];
  for (let i = 0; i < users; i++) {
    const bot = new Bot(offset + i, { url, docId, profile, disable });
    bots.push(bot);
    joins.push(bot.join().then(() => bot.start()).catch((err) => inc(stats.errors, `join:${err.message}`)));
    await new Promise((r) => setTimeout(r, gap));
  }
  await Promise.all(joins);
  return bots.filter((b) => b.socket.connected).length;
}

function report() {
  const cpu = process.cpuUsage(cpuStart);
  return {
    cpuPercent: Math.round(((cpu.user + cpu.system) / 1000 / (Date.now() - wallStart)) * 1000) / 10,
    connected: bots.filter((b) => b.socket.connected).length,
    sent: stats.sent,
    receivedCount: stats.receivedCount,
    receivedBytes: stats.receivedBytes,
    errors: stats.errors,
    // 偽の参加者の側が詰まっていないか（詰まっていると、測った遅れに偽の参加者側の遅れが混ざる）
    loopDelayMs: { p50: Math.max(0, loopDelay.percentile(50) / 1e6 - 10), p99: Math.max(0, loopDelay.percentile(99) / 1e6 - 10), max: Math.max(0, loopDelay.max / 1e6 - 10) },
  };
}

process.on('message', async (msg) => {
  if (msg.type === 'start') {
    const connected = await startBots(msg.config);
    process.send({ type: 'started', connected });
  } else if (msg.type === 'reset') {
    resetStats();
    process.send({ type: 'reset-done' });
  } else if (msg.type === 'report') {
    process.send({ type: 'report', report: report() });
  } else if (msg.type === 'stop') {
    stopped = true;
    timers.forEach(clearTimeout);
    bots.forEach((b) => b.socket.disconnect());
    process.send({ type: 'stopped' });
    setTimeout(() => process.exit(0), 100);
  }
});
