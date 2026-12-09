/**
 * 修復スクリプト：分割・マージで「元の投稿者・時刻」が失われたブロックを、元の投稿の値に戻す
 *
 * 2026-12 の不具合（マージ後にカーソルが行の先頭に飛び、他人のチャットが上の行にくっついて消え、
 * 分け直したときに操作した人の新しい行として作り直された）で壊れたブロック用。
 *
 * 何をするか：
 *   1. useractionlogs から、元のチャットの記録（type: chat）を探し、その blockId（chat-...）を知る
 *   2. 文書の変更履歴から、そのチャットを送った直後の状態を取り出し、元の投稿者・時刻・種類を読む
 *   3. 今の文書から、元のチャットの文で始まるブロック（作り直されたもの）を探す
 *   4. そのブロックの投稿者・時刻・種類を元の値に戻す。今の投稿者は「最後に編集した人」と共同編集者として残す
 *
 * いつもは「お試しモード」：何を書き換えるかを表示するだけで、データベースは変更しない。
 * 実際に書き換えるのは --apply を付けたときだけ。
 *
 * 実行のしかた（プロジェクトのいちばん上のフォルダで）:
 *   node server/scripts/restore-block-author.js --doc <docId> --text "<元のチャットの書き出し>"
 *   node server/scripts/restore-block-author.js --doc <docId> --chat-id <chat-...>
 *   （候補が複数あるときは --target-block <今のブロックの blockId> で選ぶ）
 *
 * ★ --apply で書き換えるときは、先にサーバーを止めること。
 *   サーバーは文書を手元（メモリ）に持っていて、数秒ごとに丸ごと保存し直す。
 *   動いたまま書き換えると、サーバーの次の保存でこの修復が上書きされて消える。
 *   止める → このスクリプトを --apply で実行 → サーバーを起動、の順に行う。
 *
 * 接続先はサーバーと同じ：server/.env の MONGODB_URI、なければ mongodb://127.0.0.1:27017/chatment-v2
 */
const path = require('path');
const { LoroDoc } = require('loro-crdt');

/** 投稿者・時刻として戻す項目 */
const AUTHOR_KEYS = ['author', 'authorRealName', 'authorUserId'];

function parseArgs(argv) {
  const args = { apply: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') args.apply = true;
    else if (a === '--doc') args.docId = argv[++i];
    else if (a === '--text') args.text = argv[++i];
    else if (a === '--chat-id') args.chatId = argv[++i];
    else if (a === '--target-block') args.targetBlock = argv[++i];
    else throw new Error(`知らない指定です: ${a}`);
  }
  if (!args.docId) throw new Error('--doc <docId> を指定してください');
  if (!args.text && !args.chatId) throw new Error('--text か --chat-id のどちらかを指定してください');
  return args;
}

/** ブロック（LoroMap）の中身を、比べやすい素のオブジェクトにする */
function readBlock(nodeMap) {
  if (!nodeMap || typeof nodeMap.get !== 'function') return null;
  const content = nodeMap.get('content');
  return {
    blockId: nodeMap.get('blockId') || '',
    type: nodeMap.get('type') || '',
    content: content && typeof content.toString === 'function' ? content.toString() : String(content || ''),
    author: nodeMap.get('author') || '',
    authorRealName: nodeMap.get('authorRealName') || '',
    authorUserId: nodeMap.get('authorUserId') || '',
    timestamp: nodeMap.get('timestamp') || 0,
    subAuthors: nodeMap.get('subAuthors') || '[]',
  };
}

function findBlockIndex(doc, blockId) {
  const stream = doc.getMovableList('stream');
  for (let i = 0; i < stream.length; i++) {
    const m = stream.get(i);
    if (m && typeof m.get === 'function' && m.get('blockId') === blockId) return i;
  }
  return -1;
}

/**
 * 文書の変更履歴から、チャットを送った変更（コミットのメッセージが chat:名前:chatId:本文）を探し、
 * その直後の文書の写しで、元のブロックを読む。
 */
function findOriginalBlock(doc, chatId) {
  for (const [peer, changes] of doc.getAllChanges()) {
    for (const change of changes) {
      const message = change.message || '';
      if (!message.startsWith('chat:') || !message.includes(`:${chatId}:`)) continue;
      const fork = doc.forkAt([{ peer: String(peer), counter: change.counter + change.length - 1 }]);
      const index = findBlockIndex(fork, chatId);
      if (index < 0) continue;
      return readBlock(fork.getMovableList('stream').get(index));
    }
  }
  return null;
}

/**
 * 何をどう書き換えるかの計画を立てる（文書は変えない）。
 * 戻り値の status：
 *   'ok'            … 書き換える対象が1つ見つかった（plan に before / after）
 *   'still-exists'  … 元のブロックが今も残っている（直す必要なし）
 *   'no-original'   … 履歴に元のチャットが見つからない
 *   'no-target' / 'ambiguous' … 作り直されたブロックが見つからない／複数ある
 */
function planRepair(doc, { chatId, targetBlock }) {
  const original = findOriginalBlock(doc, chatId);
  if (!original) return { status: 'no-original' };
  if (findBlockIndex(doc, chatId) >= 0) return { status: 'still-exists', original };

  const stream = doc.getMovableList('stream');
  const candidates = [];
  for (let i = 0; i < stream.length; i++) {
    const block = readBlock(stream.get(i));
    if (!block) continue;
    if (targetBlock ? block.blockId === targetBlock : block.content.startsWith(original.content)) {
      candidates.push({ index: i, block });
    }
  }
  if (candidates.length === 0) return { status: 'no-target', original };
  if (candidates.length > 1) return { status: 'ambiguous', original, candidates };

  const { index, block } = candidates[0];
  // 今の投稿者（作り直した人）は、共同編集者として残す（元の投稿者と同じ人なら足さない）
  const subAuthors = safeParse(block.subAuthors);
  const current = { displayName: block.author, realName: block.authorRealName || block.author, userId: block.authorUserId };
  const isOriginalAuthor = current.userId
    ? current.userId === original.authorUserId
    : current.realName === (original.authorRealName || original.author);
  const alreadySub = subAuthors.some(sa => (sa.userId && sa.userId === current.userId) || sa.realName === current.realName);
  const nextSubAuthors = !current.realName || isOriginalAuthor || alreadySub ? subAuthors : [...subAuthors, current];

  const after = {
    ...block,
    type: original.type,
    author: original.author,
    authorRealName: original.authorRealName,
    authorUserId: original.authorUserId,
    timestamp: original.timestamp,
    subAuthors: JSON.stringify(nextSubAuthors),
  };
  return {
    status: 'ok',
    original,
    plan: {
      index,
      before: block,
      after,
      // 今の投稿者と時刻は「最後に編集した人・時刻」として残す
      lastEdited: current.realName ? { ...current, at: block.timestamp } : null,
    },
  };
}

function safeParse(json) {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** 計画どおりに文書を書き換える（--apply のときだけ呼ぶ） */
function applyRepair(doc, plan, chatId) {
  const nodeMap = doc.getMovableList('stream').get(plan.index);
  if (!nodeMap || nodeMap.get('blockId') !== plan.before.blockId) {
    throw new Error('書き換える前に文書が変わりました。もう一度お試しモードから実行してください');
  }
  nodeMap.set('type', plan.after.type);
  for (const key of AUTHOR_KEYS) nodeMap.set(key, plan.after[key]);
  nodeMap.set('timestamp', plan.after.timestamp);
  nodeMap.set('subAuthors', plan.after.subAuthors);
  if (plan.lastEdited) {
    nodeMap.set('lastEditedBy', plan.lastEdited.displayName);
    nodeMap.set('lastEditedByRealName', plan.lastEdited.realName);
    nodeMap.set('lastEditedByUserId', plan.lastEdited.userId);
    nodeMap.set('lastEditedAt', plan.lastEdited.at);
  }
  doc.commit({ message: `repair:restore-author:${chatId}:${plan.before.blockId}` });
}

const fmtTime = ms => (ms ? new Date(ms).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' }) : '（なし）');

function printPlan(result) {
  const { original, plan } = result;
  console.log('\n元のチャット（変更履歴から読み出したもの）');
  console.log(`  blockId: ${original.blockId} / 種類: ${original.type}`);
  console.log(`  投稿者: ${original.author}（${original.authorRealName}） / 時刻: ${fmtTime(original.timestamp)}`);
  console.log(`  本文: ${original.content}`);
  console.log(`\n書き換える対象（今の文書の ${plan.index} 番目、blockId: ${plan.before.blockId}）`);
  console.log(`  本文: ${plan.before.content}`);
  const rows = [
    ['種類', plan.before.type, plan.after.type],
    ['投稿者', plan.before.author, plan.after.author],
    ['投稿者（ログイン名）', plan.before.authorRealName, plan.after.authorRealName],
    ['投稿者ID', plan.before.authorUserId, plan.after.authorUserId],
    ['時刻', fmtTime(plan.before.timestamp), fmtTime(plan.after.timestamp)],
    ['共同編集者', plan.before.subAuthors, plan.after.subAuthors],
  ];
  for (const [label, from, to] of rows) {
    console.log(`  ${label}: ${from} → ${to}${from === to ? '（変わらない）' : ''}`);
  }
  if (plan.lastEdited) {
    console.log(`  最後に編集した人として記録: ${plan.lastEdited.displayName} / ${fmtTime(plan.lastEdited.at)}`);
  }
}

function maskUri(uri) {
  return uri.replace(/\/\/([^:/@]+):([^@]+)@/, '//$1:****@');
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function main() {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
  const mongoose = require('mongoose');
  const args = parseArgs(process.argv.slice(2));
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/chatment-v2';
  console.log(`接続先: ${maskUri(uri)}`);
  console.log(args.apply ? '★ 書き換えモード（--apply）' : 'お試しモード：表示するだけで、データベースは変更しません');
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  const db = mongoose.connection.db;

  try {
    let chatId = args.chatId;
    if (!chatId) {
      const logs = await db.collection('useractionlogs')
        .find({ docId: args.docId, type: 'chat', contentPreview: { $regex: `^${escapeRegExp(args.text)}` } })
        .sort({ timestamp: 1 })
        .toArray();
      if (logs.length !== 1) {
        console.log(`\nチャットの記録が ${logs.length} 件見つかりました。--chat-id で1つ選んでください:`);
        logs.forEach(l => console.log(`  ${l.targetId}  ${fmtTime(new Date(l.timestamp).getTime())}  ${l.author}  ${l.contentPreview}`));
        return;
      }
      chatId = logs[0].targetId;
      console.log(`\nチャットの記録: ${chatId}（${logs[0].author}、${fmtTime(new Date(logs[0].timestamp).getTime())}）`);
    }

    const record = await db.collection('documentsnapshots').findOne({ docId: args.docId });
    if (!record || !record.snapshot) {
      console.log('この docId の文書が見つかりません');
      return;
    }
    const doc = new LoroDoc();
    doc.import(new Uint8Array(record.snapshot.buffer ?? record.snapshot));

    const result = planRepair(doc, { chatId, targetBlock: args.targetBlock });
    if (result.status === 'no-original') {
      console.log(`変更履歴に ${chatId} のチャットが見つかりません`);
      return;
    }
    if (result.status === 'still-exists') {
      console.log(`元のブロック ${chatId} は今も残っています。直す必要はありません`);
      return;
    }
    if (result.status === 'no-target') {
      console.log(`「${result.original.content}」で始まるブロックが今の文書にありません。--target-block で指定してください`);
      return;
    }
    if (result.status === 'ambiguous') {
      console.log('対象の候補が複数あります。--target-block で1つ選んでください:');
      result.candidates.forEach(c => console.log(`  ${c.block.blockId}  ${c.block.author}  ${c.block.content}`));
      return;
    }

    printPlan(result);
    if (!args.apply) {
      console.log('\nお試しモードなので、ここまでです。書き換えるには、サーバーを止めてから --apply を付けて実行してください');
      return;
    }

    applyRepair(doc, result.plan, chatId);
    const snapshot = Buffer.from(doc.export({ mode: 'snapshot' }));
    await db.collection('documentsnapshots').updateOne(
      { docId: args.docId },
      { $set: { snapshot, updatedAt: new Date() } }
    );
    console.log('\n書き換えました。サーバーを起動してください');
  } finally {
    await mongoose.disconnect();
  }
}

module.exports = { findOriginalBlock, planRepair, applyRepair };

if (require.main === module) {
  main().catch(err => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
