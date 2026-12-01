const { User, Room } = require('./db');
const { getSnapshot, applyUpdate } = require('./snapshot-manager');
const { groupIndexOfRatio } = require('./summary');

// ─── 仕切り位置の集計・配信設定 ───
const NUM_BANDS = 16;
const EMIT_INTERVAL_MS = 500;
const DISCONNECT_GRACE_PERIOD_MS = 10000;
// 比率の記録（ratio-state）は、この時間だけ動かなかったら保存する
const RATIO_STATE_IDLE_MS = 1000;

// socketId -> { ratio: number, docId: string, disconnectTimer?: NodeJS.Timeout }
const ratioMemory = new Map();
// docId -> { timer: NodeJS.Timeout | null, lastEmitted: string | null }
const roomThrottleMap = new Map();

function getBandCounts(docId) {
  const bands = new Array(NUM_BANDS).fill(0);
  for (const item of ratioMemory.values()) {
    if (item.docId === docId && typeof item.ratio === 'number') {
      const clamped = Math.max(0, Math.min(1, item.ratio));
      const bandIndex = Math.min(NUM_BANDS - 1, Math.floor(clamped * NUM_BANDS));
      bands[bandIndex]++;
    }
  }
  return bands;
}

/**
 * 今の分布（スナップショット用）。丸の共有と同じ人たち（PC表示の人）を数える。
 * bands: 16の帯ごとの人数、groups: 5グループごとの人数
 */
function getLiveDistribution(docId) {
  const groups = [0, 0, 0, 0, 0];
  for (const item of ratioMemory.values()) {
    if (item.docId === docId && typeof item.ratio === 'number') {
      groups[groupIndexOfRatio(Math.max(0, Math.min(1, item.ratio)))]++;
    }
  }
  return { bands: getBandCounts(docId), groups };
}

/** 仕切りの位置の記録があるルームの一覧 */
function listRatioDocIds() {
  const ids = new Set();
  for (const item of ratioMemory.values()) if (item.docId) ids.add(item.docId);
  return [...ids];
}

function getRatios(docId) {
  const ratios = [];
  for (const [id, item] of ratioMemory.entries()) {
    if (item.docId === docId && typeof item.ratio === 'number') {
      ratios.push({ id, ratio: item.ratio, docId });
    }
  }
  return ratios;
}

/**
 * 仕切りの情報（丸の位置）を受け取るグループの名前。
 * 仕切りを使う画面（PC表示）の人だけがここに入り、スマホ表示の人には配信しない。
 */
function ratioRoomOf(docId) {
  return `${docId}::ratio`;
}

function scheduleEmitRatioBands(io, docId) {
  if (!docId) return;
  let throttle = roomThrottleMap.get(docId);
  if (!throttle) {
    throttle = { timer: null, lastEmitted: null };
    roomThrottleMap.set(docId, throttle);
  }

  const broadcastIfChanged = () => {
    const currentBands = getBandCounts(docId);
    const serialized = JSON.stringify(currentBands);
    if (throttle.lastEmitted !== serialized) {
      throttle.lastEmitted = serialized;
      io.in(ratioRoomOf(docId)).emit('ratioBands', currentBands);
    }
    io.in(ratioRoomOf(docId)).emit('ratioChange', getRatios(docId));
  };

  if (!throttle.timer) {
    broadcastIfChanged();
    throttle.timer = setTimeout(() => {
      throttle.timer = null;
      broadcastIfChanged();
    }, EMIT_INTERVAL_MS);
  }
}

function registerSocketHandlers(io, helpers) {
  const { saveSystemLog, saveUserActionLog } = helpers;

  // ─── 比率の記録（ratio-state） ───
  // サマリー画面で「1人が どの画面配分で どれだけ過ごしたか」を出すための記録。
  // 共有（ratioChange の配信）とは別に、変化が落ち着いた値だけを UserActionLog に残す。
  // after: { ratio: ドキュメント側の割合, chatRatio: チャット側の割合, device, panel? }

  /** 記録したい状態を受け取る。最初の1件はすぐ、以降は1秒動かなかったら保存する */
  function queueRatioState(socket, state) {
    if (!socket.ratioLog) {
      socket.ratioLog = { pending: null, timer: null, lastSavedKey: null, hasSaved: false };
    }
    const log = socket.ratioLog;
    // 時刻は「その比率になった瞬間」を使う（保存の遅れを含めない）
    log.pending = { ...state, at: new Date() };
    if (log.timer) clearTimeout(log.timer);
    const delay = log.hasSaved ? RATIO_STATE_IDLE_MS : 0;
    log.timer = setTimeout(() => {
      log.timer = null;
      flushRatioState(socket);
    }, delay);
  }

  /** 保留中の状態を保存する。名前か部屋がまだ分からないときは保留のまま（ログイン・入室の完了時に再度呼ぶ） */
  function flushRatioState(socket) {
    const log = socket.ratioLog;
    if (!log || !log.pending) return;
    if (!socket.docId || !socket.userName) return;

    const p = log.pending;
    log.pending = null;
    const key = `${p.device}:${p.ratio}:${p.panel || ''}`;
    if (key === log.lastSavedKey) return; // 同じ状態を続けて保存しない
    log.lastSavedKey = key;
    log.hasSaved = true;

    const after = {
      ratio: p.ratio,
      chatRatio: Number((1 - p.ratio).toFixed(3)),
      device: p.device,
      ...(p.panel ? { panel: p.panel } : {}),
    };
    saveUserActionLog({
      docId: socket.docId,
      roomId: socket.roomId || null,
      type: 'ratio-state',
      author: socket.userName,
      userAttribute: socket.userAttribute || '',
      userAgeGroup: socket.userAgeGroup || '',
      actionDetails: p.panel
        ? `表示を${p.panel === 'chat' ? 'チャット' : 'ドキュメント'}に切り替え (${p.device})`
        : `画面比率 ドキュメント${Math.round(p.ratio * 100)}% (${p.device})`,
      before: null,
      after,
      timestamp: p.at,
    });
  }

  /** 仕切りの比率を共有用メモリに反映し、配信と記録をする */
  function applyRatio(socket, clamped) {
    const existing = ratioMemory.get(socket.id);
    if (existing) {
      if (existing.disconnectTimer) {
        clearTimeout(existing.disconnectTimer);
        existing.disconnectTimer = null;
      }
      existing.ratio = clamped;
    } else {
      ratioMemory.set(socket.id, {
        ratio: clamped,
        docId: socket.docId,
        disconnectTimer: null
      });
    }
    scheduleEmitRatioBands(io, socket.docId);

    // スマホは仕切りを使わないので、タブ切り替え（mobile-panel）のほうで記録する
    if (socket.device !== 'mobile') {
      queueRatioState(socket, { ratio: Number(clamped.toFixed(3)), device: socket.device || 'unknown' });
    }
  }

  /** スマホのタブ状態を記録する（チャット=比率0、ドキュメント=比率1として扱う） */
  function queueMobilePanel(socket) {
    if (socket.device !== 'mobile' || !socket.mobilePanel) return;
    queueRatioState(socket, {
      ratio: socket.mobilePanel === 'doc' ? 1 : 0,
      device: 'mobile',
      panel: socket.mobilePanel,
    });
  }

  io.on('connection', (socket) => {
    console.log(`[WS] Client connected: ${socket.id}`);
    saveSystemLog('info', 'client-connected', { socketId: socket.id });

    socket.on('login', async ({ userName, colorIndex, attribute = '', ageGroup = '' }) => {
      try {
        let assignedColorIndex = colorIndex;
        const existingForColor = await User.findOne({ userName }).select('colorIndex');
        const isNew = !existingForColor;
        if (existingForColor) {
          assignedColorIndex = existingForColor.colorIndex;
        } else if (assignedColorIndex === undefined || assignedColorIndex === null || assignedColorIndex < 0) {
          // 全ユーザーを読み込まず、色番号が最大の1人だけを取り出す（結果は以前と同じ）
          const maxUser = await User.findOne({}).sort({ colorIndex: -1 }).select('colorIndex');
          const maxIndex = typeof maxUser?.colorIndex === 'number' ? maxUser.colorIndex : -1;
          assignedColorIndex = maxIndex + 1;
        }
        socket.colorIndex = assignedColorIndex;

        const roomEntry = (socket.docId && socket.roomId)
          ? [{ roomId: socket.roomId, docId: socket.docId }]
          : [];

        const result = await User.findOneAndUpdate(
          { userName },
          {
            $set: {
              ...(attribute ? { attribute } : {}),
              ...(ageGroup  ? { ageGroup  } : {}),
            },
            $setOnInsert: {
              colorIndex: assignedColorIndex,
            },
            ...(roomEntry.length > 0 ? {
              $addToSet: { rooms: { $each: roomEntry } },
            } : {}),
          },
          {
            upsert: true,
            new: true,
            setDefaultsOnInsert: true,
          }
        );

        socket.userName = userName;
        socket.userAttribute = attribute;
        socket.userAgeGroup = ageGroup;
        socket.emit('login-ack', { userName, colorIndex: assignedColorIndex });
        // 名前が分かる前に届いていた比率を、ここで記録する
        flushRatioState(socket);

        await saveSystemLog(
          'info',
          isNew ? 'login-new' : 'login-existing',
          { socketId: socket.id, userName, attribute, ageGroup },
          socket.roomId || null,
          socket.docId || null
        );

        if (socket.docId) {
          await Room.findOneAndUpdate(
            { docId: socket.docId },
            { $addToSet: { userIds: userName } }
          );
        }
      } catch (err) {
        console.error('[WS] Login error:', err.message);
        await saveSystemLog('error', 'error', { socketId: socket.id, message: `Login error: ${err.message}` });
      }
    });

    socket.on('join-doc', async (data) => {
      const docId = typeof data === 'string' ? data : data?.docId;
      const isAdmin = typeof data === 'object' ? !!data?.isAdmin : false;

      if (!docId) return;

      try {
        const room = await Room.findOne({ docId });
        if (!room) {
          socket.emit('room-error', '指定されたルームが存在しません。');
          return;
        }
        if (room.status !== 'open' && !isAdmin) {
          socket.emit('room-error', 'このルームは終了しているか、アクセスできません。');
          return;
        }

        socket.join(docId);
        // スマホ表示と分かっている人は、仕切りの配信グループに入れない
        if (socket.device !== 'mobile') socket.join(ratioRoomOf(docId));
        socket.docId = docId;
        socket.roomId = room._id.toString();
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
        const snapshot = await getSnapshot(docId, { persistNew: true });
        socket.emit('sync-snapshot', snapshot);

        if (socket.userName) {
          if (!room.userIds.includes(socket.userName)) {
            room.userIds.push(socket.userName);
            await room.save();
          }
          const user = await User.findOne({ userName: socket.userName });
          if (user) {
            const alreadyInRoom = user.rooms.some(r => r.docId === docId);
            if (!alreadyInRoom) {
              user.rooms.push({ roomId: socket.roomId, docId });
              await user.save();
            }
          }
        }
      } catch (err) {
        console.error(`[WS] Error sending snapshot for "${docId}":`, err.message);
        await saveSystemLog('error', 'error', { socketId: socket.id, message: `Error sending snapshot: ${err.message}` }, socket.roomId, docId);
      }

      const count = io.sockets.adapter.rooms.get(docId)?.size || 0;
      io.in(docId).emit('user-count', count);

      // 初期参加時に帯集計配列を送信（スマホ表示の人には送らない）
      if (socket.device !== 'mobile') {
        socket.emit('ratioBands', getBandCounts(docId));
        socket.emit('ratioChange', getRatios(docId));
      }
    });

    socket.on('send-update', async ({ docId, update }) => {
      try {
        await applyUpdate(docId, update, {
          roomId: socket.roomId,
          userAttribute: socket.userAttribute || '',
          userAgeGroup: socket.userAgeGroup || '',
        });
        socket.to(docId).emit('receive-update', update);
      } catch (err) {
        console.error(`[WS] Error applying update for "${docId}":`, err.message);
        await saveSystemLog('error', 'error', { socketId: socket.id, message: `Error applying update: ${err.message}` }, socket.roomId, docId);
      }
    });

    socket.on('user-action', async (payload) => {
      if (!socket.docId) return;
      try {
        await saveUserActionLog({
          docId: socket.docId,
          roomId: socket.roomId || null,
          type: payload.type || 'unknown',
          author: socket.userName || 'unknown',
          userAttribute: socket.userAttribute || '',
          userAgeGroup: socket.userAgeGroup || '',
          targetId: payload.targetId,
          contentPreview: payload.contentPreview,
          actionDetails: payload.actionDetails,
          before: payload.before ?? null,
          after: payload.after ?? null,
        });
      } catch (err) {
        console.error('[WS] Failed to save user action log:', err.message);
      }
    });

    socket.on('ratioChange', (ratio) => {
      if (typeof ratio !== 'number' || isNaN(ratio)) return;
      if (socket.device === 'mobile') return; // スマホ表示では仕切りを使わない
      const clamped = Math.max(0, Math.min(1, ratio));
      if (!socket.docId) {
        // 接続直後は join-doc の処理（DB確認）が終わる前に届くことがある。
        // 以前はここで捨てていたが、入室完了時に反映するため覚えておく。
        socket.ratioBeforeJoin = clamped;
        return;
      }
      applyRatio(socket, clamped);
    });

    // 端末の種類（'desktop' | 'mobile'）。比率の記録に付ける
    socket.on('client-device', (device) => {
      if (device !== 'desktop' && device !== 'mobile') return;
      const prev = socket.device;
      socket.device = device;
      if (device === 'mobile') {
        // 仕切りを使わない画面になった：配信グループから外し、自分の丸も集計から消す
        socket.ratioBeforeJoin = null;
        if (socket.docId) socket.leave(ratioRoomOf(socket.docId));
        if (ratioMemory.delete(socket.id) && socket.docId) {
          scheduleEmitRatioBands(io, socket.docId);
        }
      } else if (prev === 'mobile' && socket.docId) {
        // スマホ表示からPC表示に戻った：配信グループに入り、今の丸の位置を受け取る
        socket.join(ratioRoomOf(socket.docId));
        socket.emit('ratioBands', getBandCounts(socket.docId));
        socket.emit('ratioChange', getRatios(socket.docId));
      }
    });

    // スマホ版のタブ切り替え（'chat' | 'doc'）
    socket.on('mobile-panel', (panel) => {
      if (panel !== 'chat' && panel !== 'doc') return;
      socket.mobilePanel = panel;
      if (socket.docId) queueMobilePanel(socket);
    });

    socket.on('disconnect', async (reason) => {
      console.log(`[WS] Client disconnected: ${socket.id}, reason: ${reason}`);
      // 1秒待ちの途中で切れた場合も、最後の比率を取りこぼさないよう保存する
      if (socket.ratioLog?.timer) {
        clearTimeout(socket.ratioLog.timer);
        socket.ratioLog.timer = null;
      }
      flushRatioState(socket);
      await saveSystemLog('info', 'disconnect', { socketId: socket.id, userName: socket.userName, reason }, socket.roomId, socket.docId);

      const entry = ratioMemory.get(socket.id);
      if (entry) {
        // 接続切断後、10秒間の猶予を経て集計から除外
        entry.disconnectTimer = setTimeout(() => {
          ratioMemory.delete(socket.id);
          if (entry.docId) {
            scheduleEmitRatioBands(io, entry.docId);
          }
        }, DISCONNECT_GRACE_PERIOD_MS);
      }

      if (socket.docId) {
        const count = io.sockets.adapter.rooms.get(socket.docId)?.size || 0;
        io.in(socket.docId).emit('user-count', count);
      }
    });
  });
}

module.exports = { registerSocketHandlers, getLiveDistribution, listRatioDocIds };
