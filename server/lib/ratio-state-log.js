/**
 * 比率の記録（ratio-state）。
 * サマリー画面で「1人が どの画面配分で どれだけ過ごしたか」を出すための記録。
 * 共有（ratioChange の配信）とは別に、変化が落ち着いた値だけを UserActionLog に残す。
 * after: { ratio: ドキュメント側の割合, chatRatio: チャット側の割合, device, panel? }
 *
 * 状態はソケットごとに socket.ratioLog に持つ。
 */

/** この時間だけ動かなかったら保存する */
const RATIO_STATE_IDLE_MS = 1000;

function createRatioStateLogger(saveUserActionLog, { idleMs = RATIO_STATE_IDLE_MS } = {}) {
  /** 記録したい状態を受け取る。最初の1件はすぐ、以降は idleMs 動かなかったら保存する */
  function queue(socket, state) {
    if (!socket.ratioLog) {
      socket.ratioLog = { pending: null, timer: null, lastSavedKey: null, hasSaved: false };
    }
    const log = socket.ratioLog;
    // 時刻は「その比率になった瞬間」を使う（保存の遅れを含めない）
    log.pending = { ...state, at: new Date() };
    if (log.timer) clearTimeout(log.timer);
    const delay = log.hasSaved ? idleMs : 0;
    log.timer = setTimeout(() => {
      log.timer = null;
      flush(socket);
    }, delay);
  }

  /** 保留中の状態を保存する。名前か部屋がまだ分からないときは保留のまま（ログイン・入室の完了時に再度呼ぶ） */
  function flush(socket) {
    const log = socket.ratioLog;
    if (!log || !log.pending) return;
    if (!socket.docId || !socket.userName) return;

    const p = log.pending;
    log.pending = null;
    const key = `${p.device}:${p.ratio}:${p.panel || ''}`;
    if (key === log.lastSavedKey) return; // 同じ状態を続けて保存しない
    log.lastSavedKey = key;
    log.hasSaved = true;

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
      after: {
        ratio: p.ratio,
        chatRatio: Number((1 - p.ratio).toFixed(3)),
        device: p.device,
        ...(p.panel ? { panel: p.panel } : {}),
      },
      timestamp: p.at,
    });
  }

  /** 待ち時間の途中でも、すぐに保存する（切断時に使う） */
  function flushNow(socket) {
    if (socket.ratioLog?.timer) {
      clearTimeout(socket.ratioLog.timer);
      socket.ratioLog.timer = null;
    }
    flush(socket);
  }

  return { queue, flush, flushNow };
}

module.exports = { createRatioStateLogger, RATIO_STATE_IDLE_MS };
