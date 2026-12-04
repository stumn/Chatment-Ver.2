/**
 * Socket.IO のイベント処理を包み、処理中に起きた思わぬエラーを受け止めて記録する。
 * （処理の途中で投げられたエラーが外に漏れると、サーバー全体が落ちたり、
 *   Node の「処理されなかったエラー」として扱われたりするため）
 *
 * 同期で投げられたエラーも、非同期（Promise）の失敗も受け止める。
 * Socket.IO の返事用の関数（ack）など、引数はそのまま handler に渡す。
 */
function guardHandler(socket, event, handler, saveSystemLog) {
  const report = (err) => {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error(`[WS] Unexpected error in "${event}" handler for ${socket.id}:`, err);
    saveSystemLog(
      'error',
      'error',
      { socketId: socket.id, message: `Unexpected error in ${event}: ${errMsg}` },
      socket.roomId || null,
      socket.docId || null
    );
  };
  return (...args) => {
    try {
      const result = handler(...args);
      if (result && typeof result.then === 'function') result.catch(report);
    } catch (err) {
      report(err);
    }
  };
}

module.exports = { guardHandler };
