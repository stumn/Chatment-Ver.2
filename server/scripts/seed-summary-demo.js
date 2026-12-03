/**
 * サマリー画面を確かめるための、ダミーデータを作る。
 * - デモ用ルーム「【デモ】サマリー確認用」（docId: demo-summary）を作り直す
 * - 一昨日と昨日（日本時間）の2日分の操作ログ・システムログを書き込む
 * - 参加者への公開はオン（参加者の見え方も確かめられるように）
 * - 乱数は固定なので、何度実行しても同じ結果になる
 *
 * 実行のしかた（プロジェクトのいちばん上のフォルダで）:
 *   node server/scripts/seed-summary-demo.js
 * 消すとき:
 *   node server/scripts/delete-summary-demo.js
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const { Room, UserActionLog, SystemLog, SummarySnapshot } = require('../db');
const { DEMO_DOC_ID, deleteDemo } = require('./delete-summary-demo');

const JST = 9 * 60 * 60 * 1000;
const MIN = 60 * 1000;

// 毎回同じ結果になる乱数
// （mulberry32 という、短くて偏りの少ない乱数の式）
let seed = 20261130;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const randInt = (a, b) => a + Math.floor(rand() * (b - a + 1));
const pick = (arr) => arr[Math.floor(rand() * arr.length)];

/** 日本時間の「今日から n 日前」の 0:00 */
function jstDayStart(daysAgo) {
  const now = Date.now();
  const today0 = Math.floor((now + JST) / (24 * 60 * MIN)) * (24 * 60 * MIN) - JST;
  return today0 - daysAgo * 24 * 60 * MIN;
}

// 画面の比率（ドキュメント側）の範囲。グループごと
const RATIO_RANGE = {
  'chat-only': [0.0, 0.08],
  'chat-more': [0.15, 0.38],
  half: [0.43, 0.57],
  'doc-more': [0.62, 0.85],
  'doc-only': [0.92, 1.0],
};
// 1日あたりの投稿数の範囲 [チャット, ドキュメント]
const POSTS = {
  'chat-only': [[3, 7], [0, 0]],
  'chat-more': [[2, 5], [0, 2]],
  half: [[1, 3], [1, 3]],
  'doc-more': [[0, 2], [2, 4]],
  'doc-only': [[0, 1], [3, 6]],
};

/**
 * 参加者の設定
 * kind: 'state'（ratio-state あり）/ 'legacy'（古い形式のログだけ）/ 'mobile' / 'unknown'（比率の記録なし）
 * day1, day2: その日のグループ（null は不参加）
 */
const PEOPLE = [];
const addPeople = (count, kind, day1, day2) => {
  for (let i = 0; i < count; i++) PEOPLE.push({ name: `デモ${String(PEOPLE.length + 1).padStart(2, '0')}`, kind, day1, day2 });
};
addPeople(5, 'state', 'chat-only', 'chat-only');
addPeople(4, 'state', 'chat-more', 'chat-more');
addPeople(3, 'state', 'chat-more', 'half'); // 2日目は半々へ
addPeople(5, 'state', 'half', 'half');
addPeople(2, 'state', 'half', 'doc-more'); // 2日目はドキュメント多めへ
addPeople(4, 'state', 'doc-more', 'doc-more');
addPeople(3, 'state', 'doc-only', 'doc-only');
addPeople(2, 'state', 'chat-only', null); // 1日目だけ
addPeople(2, 'state', null, 'doc-only'); // 2日目だけ
addPeople(2, 'legacy', 'chat-more', 'half'); // 過去データ形式：ドラッグのログからさかのぼる
addPeople(1, 'legacy-nodrag', 'half', 'half'); // 過去データ形式で、ドラッグしなかった人 → 不明
addPeople(3, 'mobile', 'chat-only', 'chat-only');
addPeople(2, 'unknown', 'half', 'half'); // 比率の記録がなく、投稿だけある → 不明

async function main() {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/compact-chatment';
  console.log(`接続先: ${uri.replace(/\/\/([^:/@]+):([^@]+)@/, '//$1:****@')}`);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });

  // 前回のデモを消してから作り直す
  await deleteDemo();
  const room = await Room.create({
    docId: DEMO_DOC_ID,
    title: '【デモ】サマリー確認用',
    status: 'open',
    expectedParticipants: PEOPLE.length,
    userIds: PEOPLE.map((p) => p.name),
    summaryPublic: true,
  });
  const roomId = room._id.toString();

  const actions = [];
  const systems = [];
  const act = (author, t, type, extra = {}) =>
    actions.push({ docId: DEMO_DOC_ID, roomId, author, timestamp: new Date(t), type, before: null, after: null, ...extra });
  const sys = (t, event, userName) =>
    systems.push({ docId: DEMO_DOC_ID, roomId, level: 'info', timestamp: new Date(t), event, details: { userName } });
  const ratioIn = (g) => Number((RATIO_RANGE[g][0] + rand() * (RATIO_RANGE[g][1] - RATIO_RANGE[g][0])).toFixed(3));

  let blk = 0;
  for (const [dayIndex, daysAgo] of [[1, 2], [2, 1]]) {
    const start = jstDayStart(daysAgo) + 10 * 60 * MIN; // 10:00 開始
    const end = start + 90 * MIN; // 11:30 終了

    for (const p of PEOPLE) {
      const g = dayIndex === 1 ? p.day1 : p.day2;
      if (!g) continue;
      const join = start + randInt(0, 10) * MIN;
      const leave = end - randInt(0, 10) * MIN;
      sys(join, 'join-doc', p.name);

      if (p.kind === 'state') {
        // 入室直後の比率 → 途中で少しだけ別のグループへ寄り道 → 元に戻る
        act(p.name, join, 'ratio-state', { after: { ratio: ratioIn(g), device: 'desktop' } });
        const away = join + randInt(15, 40) * MIN;
        const otherGroup = pick(Object.keys(RATIO_RANGE).filter((k) => k !== g));
        act(p.name, away, 'ratio-state', { after: { ratio: ratioIn(otherGroup), device: 'desktop' } });
        act(p.name, away + randInt(3, 10) * MIN, 'ratio-state', { after: { ratio: ratioIn(g), device: 'desktop' } });
      } else if (p.kind === 'legacy') {
        // 古い形式：ドラッグ開始の before が「それまでの比率」
        const prev = ratioIn(g);
        const t = join + randInt(30, 50) * MIN;
        act(p.name, t, 'split-drag-start', { before: prev });
        const next = ratioIn(g);
        act(p.name, t + 2000, 'split-drag-end', { before: prev, after: next });
        act(p.name, t + 2100, 'ratio-change', { before: { ratio: prev }, after: { ratio: next } });
      } else if (p.kind === 'mobile') {
        act(p.name, join, 'ratio-state', { after: { ratio: 0, device: 'mobile', panel: 'chat' } });
        const t = join + randInt(20, 40) * MIN;
        act(p.name, t, 'ratio-state', { after: { ratio: 1, device: 'mobile', panel: 'doc' } });
        act(p.name, t + 5 * MIN, 'ratio-state', { after: { ratio: 0, device: 'mobile', panel: 'chat' } });
      }
      // legacy-nodrag / unknown：比率の記録なし

      // 投稿
      const [[cMin, cMax], [dMin, dMax]] = POSTS[g];
      const postTime = () => join + randInt(1, Math.max(2, Math.floor((leave - join) / MIN) - 1)) * MIN;
      for (let i = randInt(cMin, cMax); i > 0; i--) {
        const id = `chat-demo-${dayIndex}-${actions.length}`;
        act(p.name, postTime(), 'chat', { targetId: id, contentPreview: 'デモのチャット', actionDetails: 'チャットメッセージの送信' });
      }
      for (let i = randInt(dMin, dMax); i > 0; i--) {
        const id = `blk-demo-${++blk}`;
        const t = postTime();
        // 空の行の追加 → 本文を書く（数えるのはここで1回）
        act(p.name, t, 'doc-add', { targetId: id, contentPreview: '' });
        act(p.name, t + 20000, 'doc-edit', { targetId: id, before: { text: '' }, after: { text: 'デモの本文' } });
        if (rand() < 0.2) {
          // 一度消して書き直す（二重に数えないことの確認用）
          act(p.name, t + 40000, 'doc-edit', { targetId: id, before: { text: 'デモの本文' }, after: { text: '' } });
          act(p.name, t + 60000, 'doc-edit', { targetId: id, before: { text: '' }, after: { text: '書き直した本文' } });
        }
        if (rand() < 0.1) {
          // 削除された投稿（数には含める）
          act(p.name, t + 90000, 'doc-delete', { targetId: id, before: { blockId: id, text: 'デモの本文', type: 'doc' } });
        }
      }
      sys(leave, 'disconnect', p.name);
    }
  }

  await UserActionLog.insertMany(actions);
  await SystemLog.insertMany(systems);

  // スナップショットの見本（2日目：手動1件、自動1件）
  const day2 = jstDayStart(1) + 10 * 60 * MIN;
  await SummarySnapshot.insertMany([
    { docId: DEMO_DOC_ID, roomId, createdAt: new Date(day2 + 20 * MIN), source: 'manual', note: 'グループ作業の開始', bands: [4, 3, 2, 1, 1, 1, 1, 2, 2, 1, 1, 2, 1, 1, 1, 1, 1, 1, 2, 3], groups: [7, 6, 9, 5, 5], total: 32 },
    { docId: DEMO_DOC_ID, roomId, createdAt: new Date(day2 + 55 * MIN), source: 'auto', reason: '分布が大きく変わりました（変化量 34%）', change: 0.34, bands: [1, 1, 1, 1, 0, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 1, 2, 1, 3, 3], groups: [2, 4, 12, 8, 6], total: 32 },
  ]);
  console.log(`デモ用ルームを作りました：「${room.title}」（docId: ${DEMO_DOC_ID}）`);
  console.log(`  参加者 ${PEOPLE.length}人、操作ログ ${actions.length}件、システムログ ${systems.length}件`);
  console.log('  サマリー（管理者として）: http://localhost:5173/?view=summary&admin=true#demo-summary');
  console.log('  サマリー（参加者として）: http://localhost:5173/?view=summary#demo-summary');
  console.log('  ※ 5173 は開発用サーバーの番号です。違う番号で動かしている場合は置き換えてください。');
}

main()
  .catch((err) => {
    console.error('エラー:', err.message);
    console.error('→ MongoDB が起動しているか、server/.env の MONGODB_URI が正しいかを確認してください。');
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
