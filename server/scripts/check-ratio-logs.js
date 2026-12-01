/**
 * 確認用スクリプト：仕切りの比率に関するログを新しい順に10件表示する（読むだけ。DBは変更しない）
 *
 * 実行のしかた（プロジェクトのいちばん上のフォルダで）:
 *   node server/scripts/check-ratio-logs.js
 *
 * 接続先はサーバーと同じ：server/.env の MONGODB_URI、なければ mongodb://127.0.0.1:27017/compact-chatment
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');

const TYPES = ['ratio-state', 'telomere-click', 'ratio-change'];
const LIMIT = 10;

/** 接続文字列に含まれるパスワードを伏せて表示する */
function maskUri(uri) {
  return uri.replace(/\/\/([^:/@]+):([^@]+)@/, '//$1:****@');
}

async function main() {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/compact-chatment';
  console.log(`接続先: ${maskUri(uri)}`);

  // 5秒つながらなければ、あきらめてエラーにする
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });

  const rows = await mongoose.connection.db
    .collection('useractionlogs')
    .find({ type: { $in: TYPES } })
    .sort({ timestamp: -1 })
    .limit(LIMIT)
    .toArray();

  if (rows.length === 0) {
    console.log(`該当するログはありませんでした（type: ${TYPES.join(' / ')}）`);
    return;
  }

  console.log(`新しい順に ${rows.length} 件:\n`);
  for (const r of rows) {
    const time = r.timestamp ? new Date(r.timestamp).toLocaleString('ja-JP') : '(時刻なし)';
    console.log(`[${time}] ${r.type}  author=${r.author}  docId=${r.docId}`);
    console.log(`  before: ${JSON.stringify(r.before)}`);
    console.log(`  after : ${JSON.stringify(r.after)}`);
    if (r.actionDetails) console.log(`  説明  : ${r.actionDetails}`);
    console.log('');
  }
}

main()
  .catch((err) => {
    console.error('エラー:', err.message);
    console.error('→ MongoDB が起動しているか、server/.env の MONGODB_URI が正しいかを確認してください。');
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
