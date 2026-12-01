/**
 * デモ用ルーム（docId: demo-summary）と、そのログをすべて消す。
 * ほかのルームのデータには触れない。
 *
 * 実行のしかた（プロジェクトのいちばん上のフォルダで）:
 *   node server/scripts/delete-summary-demo.js
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const { Room, UserActionLog, SystemLog, DocumentSnapshot, User, SummarySnapshot } = require('../db');

const DEMO_DOC_ID = 'demo-summary';

/** デモのデータを消す（接続済みであること）。消した件数を返す */
async function deleteDemo() {
  const filter = { docId: DEMO_DOC_ID }; // ← 消す対象はこのIDだけ
  const [rooms, actions, systems, snaps, users, summarySnaps] = await Promise.all([
    Room.deleteMany(filter),
    UserActionLog.deleteMany(filter),
    SystemLog.deleteMany(filter),
    DocumentSnapshot.deleteMany(filter),
    // デモのルームに実際に入った人がいれば、その人の入室履歴からも外す
    User.updateMany({ 'rooms.docId': DEMO_DOC_ID }, { $pull: { rooms: { docId: DEMO_DOC_ID } } }),
    SummarySnapshot.deleteMany(filter),
  ]);
  return {
    rooms: rooms.deletedCount,
    actionLogs: actions.deletedCount,
    systemLogs: systems.deletedCount,
    snapshots: snaps.deletedCount,
    usersUpdated: users.modifiedCount,
    summarySnapshots: summarySnaps.deletedCount,
  };
}

async function main() {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/compact-chatment';
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  const result = await deleteDemo();
  console.log(`デモ用ルーム（${DEMO_DOC_ID}）を消しました:`, result);
}

if (require.main === module) {
  main()
    .catch((err) => {
      console.error('エラー:', err.message);
      console.error('→ MongoDB が起動しているか、server/.env の MONGODB_URI が正しいかを確認してください。');
      process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
}

module.exports = { DEMO_DOC_ID, deleteDemo };
