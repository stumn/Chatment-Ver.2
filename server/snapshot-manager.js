const { LoroDoc, LoroMap, LoroText } = require('loro-crdt');
const { DocumentSnapshot } = require('./db');

// データベースへの保存は「最後の更新から最大でこの時間後」にまとめて行う
const SAVE_INTERVAL_MS = 1000;
// 誰も使っていない文書を、この時間が過ぎたらメモリから外す
const IDLE_UNLOAD_MS = 10 * 60 * 1000;
const IDLE_SWEEP_INTERVAL_MS = 60 * 1000;
// 保存に失敗したときは、間隔を倍々に空けながら（最大でこの時間）やり直す
const SAVE_RETRY_MAX_MS = 60 * 1000;

// docId -> LoroDoc（読み込み済みの文書）
const docCache = new Map();
// docId -> Promise<LoroDoc>（データベースから読み込み中の文書）
const loadingDocs = new Map();
// docId -> 最後に使われた時刻
const lastAccess = new Map();
// docId -> { timer, chain }（保存の予約と、保存処理の順番待ちの列）
const saveStates = new Map();
// 初期ブロックを作ったが、まだ保存を予約していない文書（persistNew なしで読み込まれたもの）
const unsavedNewDocs = new Set();

function seedEmptyBlocks(doc) {
  // Initialize the movable list container
  const stream = doc.getMovableList('stream');

  // シードとして5つの空のdocブロックを追加
  const INITIAL_EMPTY_BLOCKS = 5;
  for (let i = 0; i < INITIAL_EMPTY_BLOCKS; i++) {
    const nodeMap = stream.insertContainer(i, new LoroMap());
    nodeMap.set('type', 'doc');
    nodeMap.setContainer('content', new LoroText());
    const blockId = `blk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    nodeMap.set('blockId', blockId);

    // AuthorInfo (EMPTY_AUTHOR)
    nodeMap.set('author', '');
    nodeMap.set('authorRealName', '');
    nodeMap.set('authorUserId', '');

    // subAuthors
    nodeMap.set('subAuthors', JSON.stringify([]));

    nodeMap.set('timestamp', Date.now());
    nodeMap.setContainer('reactions', new LoroMap());
    nodeMap.setContainer('emojiReactions', new LoroMap());
  }

  doc.commit({ message: 'system:init-empty-blocks' });
}

async function loadDoc(docId, { persistNew }) {
  const doc = new LoroDoc();
  const record = await DocumentSnapshot.findOne({ docId });

  if (record && record.snapshot) {
    try {
      doc.import(new Uint8Array(record.snapshot));
      console.log(`[Snapshot] Loaded existing snapshot for "${docId}"`);
    } catch (err) {
      // 読み込めなかった文書を空のまま使い続けると、次の書き込みで
      // データベースの元データを空に近い内容で上書きしてしまう。
      // そのため、ここで失敗として扱い、キャッシュにも入れない（次回また読み込みを試す）。
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error(`[Snapshot] Failed to import snapshot for "${docId}": ${errMsg}`);
      throw new Error(`Failed to load snapshot for "${docId}": ${errMsg}`);
    }
  } else {
    seedEmptyBlocks(doc);
    console.log(`[Snapshot] Created new doc and initialized empty blocks for "${docId}"`);
    if (persistNew) {
      // 初期ブロックもすぐ保存しておく。保存しないままサーバーが再起動すると、
      // 別の初期ブロックが作り直され、参加者の手元の初期ブロックと合わさって倍に増えてしまう。
      scheduleSave(docId, doc);
    } else {
      // あとから persistNew つきで呼ばれたとき（入室時など）に保存できるよう覚えておく
      unsavedNewDocs.add(docId);
    }
  }

  return doc;
}

/**
 * Get or create a LoroDoc for the given docId.
 * Loads from MongoDB on first access.
 *
 * 同じ文書を同時に読み込もうとした場合は、最初の読み込みの完了を全員で待つ。
 * （以前は同時に来た人の数だけ別々の文書が作られ、内容が食い違う恐れがあった）
 */
async function getOrCreateDoc(docId, { persistNew = false } = {}) {
  lastAccess.set(docId, Date.now());

  const cached = docCache.get(docId);
  if (cached) return persistIfNew(docId, cached, persistNew);

  let loading = loadingDocs.get(docId);
  if (!loading) {
    loading = loadDoc(docId, { persistNew })
      .then((doc) => {
        docCache.set(docId, doc);
        return doc;
      })
      .finally(() => {
        loadingDocs.delete(docId);
      });
    loadingDocs.set(docId, loading);
  }
  // 読み込み中の文書を待つ場合も、persistNew の指定は守る
  return persistIfNew(docId, await loading, persistNew);
}

/**
 * persistNew の指定があり、まだ保存していない新しい文書なら保存を予約する。
 * （以前は、先に persistNew なしで読み込まれてキャッシュに入った文書は、入室時にも保存されなかった）
 */
function persistIfNew(docId, doc, persistNew) {
  if (persistNew && unsavedNewDocs.has(docId)) scheduleSave(docId, doc);
  return doc;
}

/**
 * Get the latest snapshot binary for a docId.
 */
async function getSnapshot(docId, options) {
  const doc = await getOrCreateDoc(docId, options);
  return doc.export({ mode: 'snapshot' });
}

function getSaveState(docId) {
  let state = saveStates.get(docId);
  if (!state) {
    state = { timer: null, chain: Promise.resolve(), dirty: false, doc: null, failures: 0 };
    saveStates.set(docId, state);
  }
  return state;
}

async function writeSnapshot(docId, doc) {
  const snapshot = Buffer.from(doc.export({ mode: 'snapshot' }));
  await DocumentSnapshot.findOneAndUpdate(
    { docId },
    { docId, snapshot, updatedAt: new Date() },
    { upsert: true, new: true }
  );
}

/**
 * 保存を今すぐ行う（予約があれば取り消して前倒しする）。
 * 保存は1つの列に並べて順番に行うので、古い内容が新しい内容を上書きすることはない。
 *
 * 保存に失敗したときは「未保存」の印を戻し、少し待ってからやり直す。
 * （以前は失敗しても印を消したままにしていたため、その後に編集がなければ二度と保存されず、
 *   サーバーの再起動やメモリからの取り外しで、その分の内容が失われていた）
 */
function flushSave(docId) {
  const state = saveStates.get(docId);
  if (!state) return Promise.resolve();
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  const doc = docCache.get(docId) || state.doc;
  if (!doc || !state.dirty) return state.chain;
  state.dirty = false;

  state.chain = state.chain
    .then(() => writeSnapshot(docId, doc))
    .then(() => {
      state.failures = 0;
    })
    .catch((err) => {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error(`[Snapshot] Failed to save snapshot for "${docId}":`, errMsg);
      state.failures += 1;
      state.dirty = true;
      scheduleRetry(docId, state);
    });
  return state.chain;
}

/** 保存に失敗した文書のやり直しを予約する（すでに次の保存が予約されていればそれに任せる） */
function scheduleRetry(docId, state) {
  if (state.timer) return;
  const delay = Math.min(SAVE_INTERVAL_MS * 2 ** (state.failures - 1), SAVE_RETRY_MAX_MS);
  console.warn(`[Snapshot] Retrying save for "${docId}" in ${delay}ms (attempt ${state.failures + 1})`);
  state.timer = setTimeout(() => {
    state.timer = null;
    flushSave(docId);
  }, delay);
}

/**
 * 保存を予約する。予約済みなら何もしない（1秒に1回までにまとめる）。
 */
function scheduleSave(docId, doc) {
  unsavedNewDocs.delete(docId);
  const state = getSaveState(docId);
  state.doc = doc;
  state.dirty = true;
  if (state.timer) return;
  state.timer = setTimeout(() => {
    state.timer = null;
    flushSave(docId);
  }, SAVE_INTERVAL_MS);
}

/**
 * 予約中・保存中のものをすべて保存し終えるまで待つ（サーバー終了時に使う）。
 * 保存できなかった文書の docId の一覧を返す（すべて保存できたら空の配列）。
 */
async function flushAllSaves() {
  const docIds = [...saveStates.keys()];
  await Promise.all(docIds.map((docId) => flushSave(docId)));
  return docIds.filter((docId) => saveStates.get(docId)?.dirty);
}

/**
 * Apply a binary update from a client, merge into the server doc, and schedule persistence.
 *
 * 以前は更新のたびに文書全体を書き出してデータベースへ保存していたため、
 * 文書が大きくなるとサーバー全体が固まる原因になっていた。
 */
async function applyUpdate(docId, updateBinary) {
  // バイナリ以外を new Uint8Array() に渡すと、{ length: 1e8 } のような小さなデータでも
  // 巨大な配列が作られ、その間サーバー全体が止まってしまう。ここでは必ずバイナリだけを受け付ける。
  const bytes = toUpdateBytes(updateBinary);
  if (!bytes) throw new TypeError('update must be non-empty binary data');

  const doc = await getOrCreateDoc(docId);

  try {
    doc.import(bytes);
  } catch (err) {
    // Loro WASM が投げるエラーは標準の Error オブジェクトではない場合があるため
    // err.message ではなく String(err) で内容を必ず出力する
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error(`[Snapshot] Failed to apply update for "${docId}": ${errMsg}`);
    throw err;
  }

  scheduleSave(docId, doc);
}

/**
 * 届いた更新データを Uint8Array にする。バイナリ（Buffer / Uint8Array / ArrayBuffer）で、
 * 空でないときだけ受け付け、それ以外は null を返す。
 */
function toUpdateBytes(value) {
  if (value instanceof Uint8Array) return value.byteLength > 0 ? value : null; // Buffer も含む
  if (value instanceof ArrayBuffer) return value.byteLength > 0 ? new Uint8Array(value) : null;
  return null;
}

/**
 * 誰も使っていない文書を定期的にメモリから外す。
 * isInUse(docId) が true の文書（接続中の人がいる文書）は外さない。
 */
function startIdleUnload(isInUse) {
  const timer = setInterval(async () => {
    const now = Date.now();
    for (const docId of [...docCache.keys()]) {
      if (isInUse(docId)) continue;
      if (now - (lastAccess.get(docId) || 0) < IDLE_UNLOAD_MS) continue;

      const accessedAt = lastAccess.get(docId);
      await flushSave(docId);
      // 保存を待っている間に誰かが使い始めていたら外さない
      const state = saveStates.get(docId);
      if (isInUse(docId) || lastAccess.get(docId) !== accessedAt || (state && (state.timer || state.dirty))) continue;

      docCache.delete(docId);
      unsavedNewDocs.delete(docId);
      lastAccess.delete(docId);
      saveStates.delete(docId);
      console.log(`[Snapshot] Unloaded idle doc "${docId}"`);
    }
  }, IDLE_SWEEP_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { getSnapshot, applyUpdate, getOrCreateDoc, flushAllSaves, startIdleUnload, toUpdateBytes };
