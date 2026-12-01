const mongoose = require('mongoose');

const documentSnapshotSchema = new mongoose.Schema({
  docId: { type: String, required: true, unique: true, index: true },
  snapshot: { type: Buffer, required: true },
  updatedAt: { type: Date, default: Date.now },
});

documentSnapshotSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});
const DocumentSnapshot = mongoose.model('DocumentSnapshot', documentSnapshotSchema);

// ニックネームの一覧と、そのニックネームで入ったルームの履歴。
// 属性・年代はルームごとに RoomMember へ保存する（同じ名前の別人で上書きされないように）。
// attribute / ageGroup / colorIndex は旧データとの互換のために残しているだけで、新しくは書き込まない。
const userSchema = new mongoose.Schema({
  userName: { type: String, required: true, unique: true, index: true },
  colorIndex: { type: Number },                 // 旧データ（色アイコン廃止により未使用）
  attribute: { type: String, default: '' },    // 旧データ（RoomMember に移行）
  ageGroup: { type: String, default: '' },      // 旧データ（RoomMember に移行）
  rooms: [{                                     // ログインしたルームの履歴
    roomId: { type: String },                   // Room._id
    docId: { type: String },                    // Room.docId
    joinedAt: { type: Date, default: Date.now },
  }],
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

userSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});
const User = mongoose.model('User', userSchema);

const roomSchema = new mongoose.Schema({
  docId: { type: String, required: true, unique: true, index: true },
  title: { type: String, default: '' },        // ルームのタイトル
  status: { type: String, enum: ['open', 'closed', 'hidden'], default: 'open', index: true },
  expectedParticipants: { type: Number, default: 50 }, // 想定参加者数 (目安: 既存ルーム既定値50)
  summaryPublic: { type: Boolean, default: false }, // 参加者にサマリー画面を見せるか（初期値: 見せない）
  userIds: [{ type: String }],
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

roomSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});
const Room = mongoose.model('Room', roomSchema);

// ルームの参加者（ルーム × ニックネームごとに1件）
const roomMemberSchema = new mongoose.Schema({
  roomId: { type: String },                     // Room._id
  docId: { type: String, required: true },      // Room.docId
  userName: { type: String, required: true },
  attribute: { type: String, default: '' },     // そのルームで名乗った属性（学部生, 院生, 教員, その他）
  ageGroup: { type: String, default: '' },      // そのルームで名乗った年代（10s, 20s, ...）
  joinedAt: { type: Date, default: Date.now },  // 初めて入った日時
  lastSeenAt: { type: Date, default: Date.now },// 最後に入った日時
});
roomMemberSchema.index({ docId: 1, userName: 1 }, { unique: true });
const RoomMember = mongoose.model('RoomMember', roomMemberSchema);

const systemLogSchema = new mongoose.Schema({
  timestamp: { type: Date, default: Date.now },
  level: { type: String, required: true },
  event: { type: String, required: true },
  roomId: { type: String, index: true },       // Room._id
  docId: { type: String, index: true },        // Room.docId
  details: { type: mongoose.Schema.Types.Mixed },
});
const SystemLog = mongoose.model('SystemLog', systemLogSchema);

const userActionLogSchema = new mongoose.Schema({
  timestamp: { type: Date, default: Date.now },
  roomId: { type: String, index: true },       // Room._id
  docId: { type: String, required: true, index: true },
  type: { type: String, required: true },
  author: { type: String, required: true },
  userAttribute: { type: String, default: '' }, // ユーザー属性
  userAgeGroup: { type: String, default: '' },  // ユーザー年代
  targetId: { type: String },
  contentPreview: { type: String },
  actionDetails: { type: String },
  before: { type: mongoose.Schema.Types.Mixed, default: null }, // 操作前の状態
  after: { type: mongoose.Schema.Types.Mixed, default: null },  // 操作後の状態
});
const UserActionLog = mongoose.model('UserActionLog', userActionLogSchema);

// サマリーのスナップショット：ある瞬間の仕切りの分布（人数だけ。名前は持たない）
const summarySnapshotSchema = new mongoose.Schema({
  docId: { type: String, required: true, index: true },
  roomId: { type: String },
  createdAt: { type: Date, default: Date.now, index: true },
  source: { type: String, enum: ['manual', 'auto'], required: true },
  note: { type: String, default: '' },          // 手動のときのメモ
  reason: { type: String, default: '' },        // 自動のときの理由
  bands: [{ type: Number }],                    // 16の帯ごとの人数（上端=チャット100%）
  groups: [{ type: Number }],                   // 5グループごとの人数
  total: { type: Number, default: 0 },
  change: { type: Number, default: null },      // 自動のとき：前の分布からの変化量（0〜1）
});
const SummarySnapshot = mongoose.model('SummarySnapshot', summarySnapshotSchema);


async function connectDB() {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/compact-chatment';
  try {
    await mongoose.connect(uri);
    console.log('[DB] Connected to MongoDB');
  } catch (err) {
    console.error('[DB] MongoDB connection error:', err.message);
    process.exit(1);
  }
}

<<<<<<< Updated upstream
module.exports = { connectDB, DocumentSnapshot, User, Room, SystemLog, UserActionLog, SummarySnapshot };
=======
module.exports = { connectDB, DocumentSnapshot, User, Room, RoomMember, SystemLog, UserActionLog };
>>>>>>> Stashed changes
