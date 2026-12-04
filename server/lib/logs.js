/**
 * システムログ・操作ログの保存。
 * 保存に失敗しても呼び出し元の処理は止めない（ログはサーバーのコンソールに残す）。
 */
function createLoggers({ SystemLog, UserActionLog }) {
  async function saveSystemLog(level, event, details = {}, roomId = null, docId = null) {
    try {
      await new SystemLog({ level, event, details, roomId, docId }).save();
    } catch (err) {
      console.error('[DB] Failed to save system log:', err.message);
    }
  }

  async function saveUserActionLog({
    docId, roomId, type, author, userAttribute = '', userAgeGroup = '',
    targetId, contentPreview, actionDetails, before = null, after = null, timestamp,
    actorState, targetAuthor, targetSource,
  }) {
    try {
      await new UserActionLog({
        // timestamp を渡さなければ、保存した時刻になる
        ...(timestamp ? { timestamp } : {}),
        // 新しい項目は、渡されたときだけ入れる（ratio-state など、関係のないログには付けない）
        ...(actorState !== undefined ? { actorState } : {}),
        ...(targetAuthor !== undefined ? { targetAuthor } : {}),
        ...(targetSource !== undefined ? { targetSource } : {}),
        docId,
        roomId,
        type,
        author,
        userAttribute,
        userAgeGroup,
        targetId,
        contentPreview,
        actionDetails,
        before,
        after,
      }).save();
    } catch (err) {
      console.error('[DB] Failed to save user action log:', err.message);
    }
  }

  return { saveSystemLog, saveUserActionLog };
}

module.exports = { createLoggers };
