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
  // ─── 2026-12 に追加（それより前のログには無い。無いときは「分からない」として扱う） ───
  // 操作した瞬間の本人の状態：{ ratio: ドキュメント側の割合 | null, chatRatio: チャット側の割合 | null, device: 'desktop' | 'mobile' | null }
  // 画面からの操作ログ（user-action）にだけサーバーが付ける。位置が分からないとき（スマホ・接続直後など）は ratio が null
  actorState: { type: mongoose.Schema.Types.Mixed },
  // 相手の投稿の書き手（ログイン名。author と同じ種類の値）と出どころ（'chat' | 'doc'）
  // いいね・絵文字リアクション・編集・並び替え・字下げのログに付く。空の行など書き手がいないときは null
  targetAuthor: { type: String },
  targetSource: { type: String },
});
// 連携API（/api/integration/reactions）が10秒ごとに「ルーム・種類で絞って新しい順」に読むため
userActionLogSchema.index({ docId: 1, type: 1, timestamp: -1 });
const UserActionLog = mongoose.model('UserActionLog', userActionLogSchema);

// サマリーのスナップショット：ある瞬間の仕切りの分布（人数だけ。名前は持たない）
const summarySnapshotSchema = new mongoose.Schema({
  docId: { type: String, required: true, index: true },
  roomId: { type: String },
  createdAt: { type: Date, default: Date.now, index: true },
  // manual：管理者が保存、auto：分布が大きく変わったとき、interval：一定間隔（既定は1分ごと）
  source: { type: String, enum: ['manual', 'auto', 'interval'], required: true },
  note: { type: String, default: '' },          // 手動のときのメモ
  reason: { type: String, default: '' },        // 自動のときの理由
  bands: [{ type: Number }],                    // 帯ごとの人数（上端=チャット100%）。2026-12 以降は20帯、それより前の記録は16帯
  groups: [{ type: Number }],                   // 5グループごとの人数
  total: { type: Number, default: 0 },
  change: { type: Number, default: null },      // 自動のとき：前の分布からの変化量（0〜1）
  // ─── 2026-12 に追加（それより前の記録には無い） ───
  // その瞬間にルームへ接続していた数（タブの数。PC・スマホ・管理者を含む）と、そのうちスマホ表示の数
  connected: { type: Number, default: null },
  mobile: { type: Number, default: null },
  // 自動のとき：何で保存したか（ratio：分布が大きく変わった、posts：投稿が多い、logins：入室が多い）
  // 2026-12 より前の自動の記録には無い（すべて ratio）
  trigger: { type: String, enum: ['ratio', 'posts', 'logins'] },
  // posts / logins のとき：{ count: 直近の件数, baseline: ふだんの窓あたりの平均, threshold: しきい値 }
  metrics: { type: mongoose.Schema.Types.Mixed },
});
// サマリー画面が「ルーム・種類で絞って時刻順」に読むため
summarySnapshotSchema.index({ docId: 1, source: 1, createdAt: 1 });
const SummarySnapshot = mongoose.model('SummarySnapshot', summarySnapshotSchema);


async function connectDB() {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/chatment-v2';
  try {
    await mongoose.connect(uri);
    console.log('[DB] Connected to MongoDB');
  } catch (err) {
    console.error('[DB] MongoDB connection error:', err.message);
    process.exit(1);
  }
}

module.exports = { connectDB, DocumentSnapshot, User, Room, RoomMember, SystemLog, UserActionLog, SummarySnapshot };
