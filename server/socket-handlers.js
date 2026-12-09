const { sanitizeUserAction, toUpdateBytes } = require('./lib/sanitize');
const { guardHandler } = require('./lib/socket-guard');
const { RatioTracker } = require('./lib/ratio-tracker');
const { EditLockRegistry, isValidBlockId } = require('./lib/edit-locks');
const { createRatioStateLogger } = require('./lib/ratio-state-log');
const { createPostCounter } = require('./lib/activity');

/**
 * 仕切りの位置の配信は、この間隔に1回まで（毎秒20回）。
 * 以前は 0.5秒だったが、変わった人の分だけ配る（ratioDelta）ようにして通信量が約50分の1に
 * なったので、隣の人の実際の動きを再現できるよう 0.05秒にした（ブラウザの送る間隔と同じ）。
 * ブラウザ側では、届いた位置のあいだを毎秒60コマで補って動かす。
 * 毎秒20回・受け取った側で補間、はオンラインゲームや共同編集のカーソル共有で一般的な組み合わせ。
 */
const EMIT_INTERVAL_MS = 50;
/** 接続が切れてから、この時間は丸の集計に残す（すぐ戻ってくる人のため） */
const DISCONNECT_GRACE_PERIOD_MS = 10000;

/**
 * 仕切りの情報（丸の位置）を受け取るグループの名前。
 * 仕切りを使う画面（PC表示）の人だけがここに入り、スマホ表示の人には配信しない。
 */
function ratioRoomOf(docId) {
  return `${docId}::ratio`;
}

/**
 * Socket.IO の処理を登録する。
 *
 * deps:
 *   models: { User, Room, RoomMember }
 *   docs: { getSnapshot, applyUpdate } — 文書の読み込みと更新（snapshot-manager）
 *   saveSystemLog, saveUserActionLog — ログの保存
 *   onActivity(docId, kind, key) — 投稿（kind: 'posts'）・入室（'logins'）・退室（'leave'）があったとき（自動保存の検知用。省略可）
 *
 * 戻り値は、REST API やスナップショットの自動検知から使う操作の一覧。
 */
function registerSocketHandlers(io, { models, docs, saveSystemLog, saveUserActionLog, onActivity = () => {} }) {
  const { User, Room, RoomMember } = models;
  const ratios = new RatioTracker();
  const editLocks = new EditLockRegistry();
  const ratioStateLog = createRatioStateLogger(saveUserActionLog);
  const isNewPost = createPostCounter();

  /**
   * 操作ログに付ける「操作した瞬間の本人の状態」。
   * - ratio：今の仕切りの位置（ドキュメント側の割合。ratio-state の after.ratio と同じ向き）
   * - スマホ表示の人や、まだ位置が届いていない人は ratio が null
   * - device：'desktop' | 'mobile'。まだ届いていなければ null
   */
  function actorStateOf(socket) {
    const device = socket.device === 'desktop' || socket.device === 'mobile' ? socket.device : null;
    const raw = device === 'mobile' ? null : ratios.ratioOf(socket.id);
    const ratio = raw === null ? null : Number(raw.toFixed(3));
    return {
      ratio,
      chatRatio: ratio === null ? null : Number((1 - ratio).toFixed(3)),
      device,
    };
  }

  // ─── ルームの状態のキャッシュ ───
  // docId -> 'open' | 'closed' | 'hidden'
  // 書き込みのたびにデータベースへ問い合わせないよう、メモリに覚えておく。
  // 状態を変えるのは管理画面の API だけなので、そこで setRoomStatus を呼んで更新する。
  const roomStatusCache = new Map();

  async function getRoomStatus(docId) {
    const cached = roomStatusCache.get(docId);
    if (cached) return cached;
    const room = await Room.findOne({ docId }).select('status');
    const status = room ? room.status : null;
    if (status) roomStatusCache.set(docId, status);
    return status;
  }

  // ─── 仕切りの位置の配信（0.1秒に1回まで） ───
  // docId -> タイマー（配信の間引き中）
  const emitTimers = new Map();

  /**
   * 仕切りの位置の変化を、ルームの全員に配る。
   * 帯ごとの人数への集計はブラウザ側（Telomere）でするので、ここでは位置だけを送る。
   *
   * 以前は変化のたびに全員分の一覧（ratioChange）を全員に送っていたため、200人では
   * 1人あたり 約66KB/秒・全体で 約13MB/秒 になっていた。いまは前回から変わった人の分だけ
   * （ratioDelta）を送る。全員分の一覧は、入室したときなどに本人にだけ送る。
   */
  function scheduleEmitRatios(docId) {
    if (!docId || emitTimers.has(docId)) return;
    /** 変化があれば配る。配ったら true */
    const broadcast = () => {
      const delta = ratios.takeChanges(docId);
      if (delta) io.in(ratioRoomOf(docId)).emit('ratioDelta', delta);
      return Boolean(delta);
    };
    // 間隔を空けてもう一度見る。そのあいだに変化があって配ったなら、さらに間隔を空ける
    // （動き続けている間は、きっちり EMIT_INTERVAL_MS に1回になる）
    const arm = () => {
      emitTimers.set(docId, setTimeout(() => {
        emitTimers.delete(docId);
        if (broadcast()) arm();
      }, EMIT_INTERVAL_MS));
    };
    broadcast();
    arm();
  }

  function emitUserCount(docId) {
    const count = io.sockets.adapter.rooms.get(docId)?.size || 0;
    io.in(docId).emit('user-count', count);
  }

  /** 仕切りの比率を共有用メモリに反映し、配信と記録をする */
  function applyRatio(socket, clamped) {
    const movedFrom = ratios.set(socket.id, socket.docId, clamped);
    // 配信で使う番号を本人に伝える（ブラウザは自分の丸を、届いた一覧から外すのに使う）
    const key = ratios.keyOf(socket.id);
    if (socket.ratioKey !== key) {
      socket.ratioKey = key;
      socket.emit('ratioKey', key);
    }
    if (movedFrom) scheduleEmitRatios(movedFrom);
    scheduleEmitRatios(socket.docId);
    // スマホは仕切りを使わないので、タブ切り替え（mobile-panel）のほうで記録する
    if (socket.device !== 'mobile') {
      ratioStateLog.queue(socket, { ratio: Number(clamped.toFixed(3)), device: socket.device || 'unknown' });
    }
  }

  /** スマホのタブ状態を記録する（チャット=比率0、ドキュメント=比率1として扱う） */
  function queueMobilePanel(socket) {
    if (socket.device !== 'mobile' || !socket.mobilePanel) return;
    ratioStateLog.queue(socket, {
      ratio: socket.mobilePanel === 'doc' ? 1 : 0,
      device: 'mobile',
      panel: socket.mobilePanel,
    });
  }

  /**
   * ルームの参加者情報を記録する（ログインと入室の両方がそろった時点で呼ぶ）。
   * 属性・年代はルームごとに保存するので、別のルームの同じ名前の人に上書きされない。
   */
  async function recordRoomMember(socket) {
    const { docId, roomId, userName } = socket;
    if (!docId || !userName) return;
    const now = new Date();
    // 入室の数（同じ名前は検知の側で1人と数える）。管理者は数えない
    if (!socket.isAdmin) onActivity(docId, 'logins', userName);

    const set = { roomId, lastSeenAt: now };
    if (socket.userAttribute) set.attribute = socket.userAttribute;
    if (socket.userAgeGroup) set.ageGroup = socket.userAgeGroup;
    const upsertMember = () => RoomMember.updateOne(
      { docId, userName },
      { $set: set, $setOnInsert: { joinedAt: now } },
      { upsert: true }
    );
    try {
      await upsertMember();
    } catch (err) {
      // 同時に2回登録しようとした場合は一意制約で片方が失敗するので、もう一度だけ試す
      if (err && err.code === 11000) await upsertMember();
      else throw err;
    }

    // 入室確認（同じ名前の人がいるか）で使うルームの参加者名一覧
    await Room.updateOne({ docId }, { $addToSet: { userIds: userName } });
    // ニックネームごとの入室履歴（同じルームは1回だけ記録する）
    await User.updateOne(
      { userName, 'rooms.docId': { $ne: docId } },
      { $push: { rooms: { roomId, docId, joinedAt: now } } }
    );
  }

  io.on('connection', (socket) => {
    // このソケットのイベントは、すべて guardHandler を通して受け取る
    const on = (event, handler) => socket.on(event, guardHandler(socket, event, handler, saveSystemLog));

    console.log(`[WS] Client connected: ${socket.id}`);
    saveSystemLog('info', 'client-connected', { socketId: socket.id });

    on('login', async (payload) => {
      const { userName, attribute = '', ageGroup = '' } = payload || {};
      if (typeof userName !== 'string' || !userName.trim()) return;
      // 入室処理（join-doc）と並行して進むので、名前は最初に覚えておく
      socket.userName = userName;
      socket.userAttribute = attribute;
      socket.userAgeGroup = ageGroup;
      try {
        const result = await User.updateOne(
          { userName },
          { $setOnInsert: { userName } },
          { upsert: true }
        );
        const isNew = result.upsertedCount > 0;
        socket.emit('login-ack', { userName });
        // 名前が分かる前に届いていた比率を、ここで記録する
        ratioStateLog.flush(socket);

        await saveSystemLog(
          'info',
          isNew ? 'login-new' : 'login-existing',
          { socketId: socket.id, userName, attribute, ageGroup },
          socket.roomId || null,
          socket.docId || null
        );

        await recordRoomMember(socket);
      } catch (err) {
        console.error('[WS] Login error:', err.message);
        await saveSystemLog('error', 'error', { socketId: socket.id, message: `Login error: ${err.message}` });
      }
    });

    on('join-doc', async (data) => {
      const docId = typeof data === 'string' ? data : data?.docId;
      const isAdmin = typeof data === 'object' ? !!data?.isAdmin : false;

      if (!docId) return;

      let snapshotSent = false;
      try {
        const room = await Room.findOne({ docId });
        if (!room) {
          socket.emit('room-error', { code: 'not-found', message: '指定されたルームが存在しません。' });
          return;
        }
        // 終了（closed）したルームは、閲覧のみで入れる。非公開（hidden）は管理者だけ。
        if (room.status === 'hidden' && !isAdmin) {
          socket.emit('room-error', { code: 'hidden', message: 'このルームにはアクセスできません。' });
          return;
        }
        roomStatusCache.set(docId, room.status);

        socket.join(docId);
        // スマホ表示と分かっている人は、仕切りの配信グループに入れない
        if (socket.device !== 'mobile') socket.join(ratioRoomOf(docId));
        socket.docId = docId;
        socket.roomId = room._id.toString();
        socket.isAdmin = isAdmin;
        socket.emit('room-status', room.status);
        // 入室の処理中（docId が決まる前）に届いた比率を、ここで共有・記録する
        if (typeof socket.ratioBeforeJoin === 'number') {
          const pendingRatio = socket.ratioBeforeJoin;
          socket.ratioBeforeJoin = null;
          applyRatio(socket, pendingRatio);
        }
        queueMobilePanel(socket);
        console.log(`[WS] ${socket.id} joined doc "${docId}" (admin: ${isAdmin})`);
        await saveSystemLog(
          'info',
          'join-doc',
          { socketId: socket.id, userName: socket.userName, isAdmin },
          socket.roomId,
          docId
        );

        // ルームの存在を確認済みなので、新しい文書なら初期ブロックもすぐ保存する
        const snapshot = await docs.getSnapshot(docId, { persistNew: true });
        socket.emit('sync-snapshot', snapshot);
        snapshotSent = true;
      } catch (err) {
        console.error(`[WS] Error sending snapshot for "${docId}":`, err.message);
        // 文書を読み込めなかったこと（データベースに一時的につながらない等）を本人に知らせる。
        // クライアントは「保存されていない可能性があります」と表示し、少し待ってから入り直す。
        socket.emit('sync-error', { code: 'load-failed' });
        await saveSystemLog('error', 'error', { socketId: socket.id, message: `Error sending snapshot: ${err.message}` }, socket.roomId, docId);
      }

      // 参加者の記録は、文書を送り終えてから別に行う。
      // （以前は同じ try の中にあったため、ここだけが失敗しても「文書を読み込めなかった」と伝わり、
      //   文書は届いているのにクライアントが入り直しを繰り返していた）
      if (snapshotSent) {
        try {
          await recordRoomMember(socket);
        } catch (err) {
          console.error(`[WS] Failed to record room member for "${docId}":`, err.message);
          await saveSystemLog('error', 'error', { socketId: socket.id, message: `Error recording room member: ${err.message}` }, socket.roomId, docId);
        }
      }

      emitUserCount(docId);

      // 入室時に、今の仕切りの位置の一覧を送る（スマホ表示の人には送らない）
      if (socket.device !== 'mobile') {
        socket.emit('ratioChange', ratios.ratios(docId));
      }
    });

    on('send-update', async (payload) => {
      const { docId, update: rawUpdate } = payload || {};
      // 入室しているルームの文書にだけ書き込める
      if (!docId || docId !== socket.docId) return;
      // 更新はバイナリだけを受け付ける。正しいクライアントは必ずバイナリを送るので、
      // それ以外（{ length: 1e8 } のようなもの）は黙って捨てる。
      // （以前はそのまま変換していたため、小さなデータ1つでサーバー全体が数秒止まった）
      const update = toUpdateBytes(rawUpdate);
      if (!update) {
        console.warn(`[WS] Ignored non-binary update from ${socket.id} for "${docId}"`);
        return;
      }
      try {
        // 終了・非公開のルームには、管理者も含めて書き込めない。
        // 届いた変更は捨て、送ってきた本人に最新の状態を伝えて閲覧のみに切り替えてもらう。
        const status = await getRoomStatus(docId);
        if (status !== 'open') {
          socket.emit('room-status', status || 'hidden');
          return;
        }
        await docs.applyUpdate(docId, update);
        socket.to(docId).emit('receive-update', update);
      } catch (err) {
        console.error(`[WS] Error applying update for "${docId}":`, err.message);
        socket.emit('sync-error', { code: 'save-failed' });
        await saveSystemLog('error', 'error', { socketId: socket.id, message: `Error applying update: ${err.message}` }, socket.roomId, docId);
      }
    });

    on('user-action', async (payload) => {
      if (!socket.docId) return;
      // 形や大きさがおかしいものは保存しない（ログが際限なく膨らまないように）
      const action = sanitizeUserAction(payload);
      if (!action) return;
      await saveUserActionLog({
        docId: socket.docId,
        roomId: socket.roomId || null,
        author: socket.userName || 'unknown',
        userAttribute: socket.userAttribute || '',
        userAgeGroup: socket.userAgeGroup || '',
        ...action,
        actorState: actorStateOf(socket),
      });
      if (isNewPost(socket.docId, socket.userName, action)) onActivity(socket.docId, 'posts', socket.userName);
    });

    on('ratioChange', (ratio) => {
      if (typeof ratio !== 'number' || isNaN(ratio)) return;
      if (socket.device === 'mobile') return; // スマホ表示では仕切りを使わない
      const clamped = Math.max(0, Math.min(1, ratio));
      if (!socket.docId) {
        // 接続直後は join-doc の処理（DB確認）が終わる前に届くことがある。
        // 入室完了時に反映するため覚えておく。
        socket.ratioBeforeJoin = clamped;
        return;
      }
      applyRatio(socket, clamped);
    });

    // 端末の種類（'desktop' | 'mobile'）。比率の記録に付ける
    on('client-device', (device) => {
      if (device !== 'desktop' && device !== 'mobile') return;
      const prev = socket.device;
      socket.device = device;
      if (device === 'mobile') {
        // 仕切りを使わない画面になった：配信グループから外し、自分の丸も集計から消す
        socket.ratioBeforeJoin = null;
        if (socket.docId) socket.leave(ratioRoomOf(socket.docId));
        const removedFrom = ratios.delete(socket.id);
        if (removedFrom) scheduleEmitRatios(removedFrom);
      } else if (prev === 'mobile' && socket.docId) {
        // スマホ表示からPC表示に戻った：配信グループに入り、今の丸の位置を受け取る
        socket.join(ratioRoomOf(socket.docId));
        socket.emit('ratioChange', ratios.ratios(socket.docId));
      }
    });

    // スマホ版のタブ切り替え（'chat' | 'doc'）
    on('mobile-panel', (panel) => {
      if (panel !== 'chat' && panel !== 'doc') return;
      socket.mobilePanel = panel;
      if (socket.docId) queueMobilePanel(socket);
    });

    // ─── 編集中のブロック ───
    // 周りに編集中であることを見せないための設計。カーソル表示などはしない。

    // ブロックの編集を始めた（入力欄に入った）。返事は本人にだけ返す。
    // occupied: true なら、ほかの人がそのブロックを編集中（誰かは伝えない）。
    on('edit-begin', (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const blockId = payload?.blockId;
      if (!socket.docId || !isValidBlockId(blockId)) return reply({ occupied: false });
      reply({ occupied: !editLocks.claim(socket.id, socket.docId, blockId) });
    });

    // 編集を続けている（入力やキー操作のたびに、間引いて届く）。
    // 先に編集していた人が離れたあとなら、ここで編集中を引き継ぐ。
    on('edit-active', (payload) => {
      const blockId = payload?.blockId;
      if (!socket.docId || !isValidBlockId(blockId)) return;
      editLocks.claim(socket.id, socket.docId, blockId);
    });

    // 編集を終えた（入力欄から離れた）
    on('edit-end', (payload) => {
      const blockId = payload?.blockId;
      if (!isValidBlockId(blockId)) return;
      editLocks.release(socket.id, blockId);
    });

    on('disconnect', async (reason) => {
      console.log(`[WS] Client disconnected: ${socket.id}, reason: ${reason}`);
      // 接続が切れたら、編集中の記録はすぐ解除する
      editLocks.releaseAll(socket.id);
      // 1秒待ちの途中で切れた場合も、最後の比率を取りこぼさないよう保存する
      ratioStateLog.flushNow(socket);
      await saveSystemLog('info', 'disconnect', { socketId: socket.id, userName: socket.userName, reason }, socket.roomId, socket.docId);
      // 出ていった時刻（すぐ戻ってきた人を、入室が多いの検知で数えないため）
      if (socket.docId && socket.userName && !socket.isAdmin) onActivity(socket.docId, 'leave', socket.userName);

      // 接続切断後、猶予を経て丸の集計から除外する
      ratios.scheduleRemoval(socket.id, DISCONNECT_GRACE_PERIOD_MS, scheduleEmitRatios);

      if (socket.docId) emitUserCount(socket.docId);
    });
  });

  return {
    /** 管理画面でルームの状態が変わったときに呼ぶ。入室中の全員にすぐ知らせる。 */
    setRoomStatus(docId, status) {
      roomStatusCache.set(docId, status);
      io.in(docId).emit('room-status', status);
    },
    /** 今の仕切りの分布（スナップショット用） */
    getLiveDistribution: (docId) => ratios.distribution(docId),
    /** 仕切りの位置の記録があるルームの一覧 */
    listRatioDocIds: () => ratios.docIds(),
    /** 今の接続数（タブの数）と、そのうちスマホ表示の数（一定間隔のスナップショット用） */
    getPresence(docId) {
      const ids = io.sockets.adapter.rooms.get(docId);
      let connected = 0;
      let mobile = 0;
      for (const id of ids || []) {
        connected++;
        if (io.sockets.sockets.get(id)?.device === 'mobile') mobile++;
      }
      return { connected, mobile };
    },
    /** 接続中の人か、仕切りの位置の記録があるルームの一覧（一定間隔のスナップショット用） */
    listActiveDocIds() {
      const ids = new Set(ratios.docIds());
      for (const s of io.sockets.sockets.values()) {
        if (s.docId) ids.add(s.docId);
      }
      return [...ids];
    },
    /** 接続中の人がいるか（使われていない文書をメモリから外す判定に使う） */
    isDocInUse: (docId) => (io.sockets.adapter.rooms.get(docId)?.size || 0) > 0,
  };
}

module.exports = { registerSocketHandlers, ratioRoomOf };
