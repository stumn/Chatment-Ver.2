import { LoroDoc, LoroMovableList, LoroMap, LoroText, type Frontiers } from 'loro-crdt';
import type { StreamNode, StreamNodeWithIndex, EmphasisLevel, AuthorInfo } from '../types';
import { emitUserAction } from './sync-client';
import { isSameAuthor } from '../utils/authorMatch';

/** 空の AuthorInfo（空ブロック用） */
export const EMPTY_AUTHOR: AuthorInfo = { displayName: '', realName: '', userId: '' };

/**
 * Create a new LoroDoc with a 'stream' LoroMovableList as the root container.
 */
export function createDoc(peerId?: bigint): LoroDoc {
  // ピアID（「誰の何番目の変更か」を区別する番号）は、指定がなければ Loro に任せる。
  // Loro は 64bit の乱数を自動で割り当てるので、他の参加者と重なることは事実上ない。
  // 小さい範囲の乱数を自前で付けると、重なった人の変更が黙って捨てられてしまう。
  const doc = new LoroDoc();
  if (peerId !== undefined) {
    doc.setPeerId(peerId);
  }
  doc.getMovableList('stream');
  doc.commit();
  return doc;
}

/**
 * Get the root stream (LoroMovableList).
 */
export function getStream(doc: LoroDoc): LoroMovableList {
  return doc.getMovableList('stream');
}

/** LoroMapにAuthorInfoをフラットフィールドとして保存 */
function writeAuthorInfo(nodeMap: LoroMap, info: AuthorInfo, prefix: string = '') {
  nodeMap.set(`${prefix}author`, info.displayName);
  nodeMap.set(`${prefix}authorRealName`, info.realName);
  nodeMap.set(`${prefix}authorUserId`, info.userId);
}

/** LoroMapからAuthorInfoを読み取る。後方互換のためフィールドがなければ空文字列で補完 */
function readAuthorInfo(nodeMap: LoroMap, prefix: string = ''): AuthorInfo {
  const displayName = (nodeMap.get(`${prefix}author`) as string) || '';
  const realName = (nodeMap.get(`${prefix}authorRealName`) as string) || displayName;
  const userId = (nodeMap.get(`${prefix}authorUserId`) as string) || '';
  return { displayName, realName, userId };
}

/** subAuthorsをJSON文字列として保存 */
function writeSubAuthors(nodeMap: LoroMap, subAuthors: AuthorInfo[]) {
  nodeMap.set('subAuthors', JSON.stringify(subAuthors));
}

/** subAuthorsをJSON文字列から読み取る。旧フォーマット(subAuthor: string)も後方互換で対応 */
function readSubAuthors(nodeMap: LoroMap): AuthorInfo[] {
  const json = nodeMap.get('subAuthors') as string | null;
  if (json) {
    try {
      return JSON.parse(json) as AuthorInfo[];
    } catch {
      return [];
    }
  }
  // 旧フォーマット互換
  const legacy = (nodeMap.get('subAuthor') as string) || '';
  if (legacy) {
    return [{ displayName: legacy, realName: legacy, userId: '' }];
  }
  return [];
}

/**
 * Add a chat node to the stream.
 */
/** LoroMapが空のdocブロックかどうかを判定するヘルパー */
const isEmptyDocBlock = (map: LoroMap | null): boolean => {
  if (!map) return false;
  if ((map.get('type') as string) !== 'doc') return false;
  const text = map.get('content') as LoroText | null;
  return !text || text.length === 0;
};

/**
 * 状況に応じて、最初の空docブロックをチャットノードに上書き変換して再利用を試みる。
 * 上書きが成功した場合は true, そうでなければ false を返す。
 */
function tryOverwriteEmptyDocBlock(
  doc: LoroDoc,
  stream: LoroMovableList,
  content: string,
  authorInfo: AuthorInfo
): boolean {
  const length = stream.length;
  if (length === 0) return false;

  let firstEmptyDocIdx = -1;
  let nonEmptyCount = 0;

  for (let i = 0; i < length; i++) {
    const m = stream.get(i) as LoroMap;
    if (!m) continue;
    if (isEmptyDocBlock(m)) {
      if (firstEmptyDocIdx === -1) firstEmptyDocIdx = i;
    } else {
      // chat型 or 内容のあるdoc型 = 非空ブロック
      const t = m.get('content') as LoroText | null;
      if (t && t.length > 0) nonEmptyCount++;
      else if ((m.get('type') as string) === 'chat') nonEmptyCount++;
    }
  }

  // 「内容のあるブロックが0件」かつ「空docが1件以上ある」場合、上書き処理を行う
  if (nonEmptyCount === 0 && firstEmptyDocIdx !== -1) {
    const targetMap = stream.get(firstEmptyDocIdx) as LoroMap;
    const chatId = `chat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    targetMap.set('blockId', chatId);
    targetMap.set('type', 'chat');
    targetMap.set('indent', 0);
    targetMap.set('emphasis', 0);
    writeSubAuthors(targetMap, []);
    writeAuthorInfo(targetMap, authorInfo);
    targetMap.set('timestamp', Date.now());

    let loroText = targetMap.get('content') as LoroText | null;
    if (!loroText) {
      loroText = targetMap.setContainer('content', new LoroText());
    }
    loroText.insert(0, content);

    try {
      targetMap.getOrCreateContainer('reactions', new LoroMap());
    } catch {
      targetMap.setContainer('reactions', new LoroMap());
    }
    try {
      targetMap.getOrCreateContainer('emojiReactions', new LoroMap());
    } catch {
      targetMap.setContainer('emojiReactions', new LoroMap());
    }

    if (/^[#＃]/.test(content)) {
      targetMap.set('heading', 'h1');
    }

    // 変換後に空docが残っているか確認。なければ末尾に追加する。
    let hasEmptyDocAfter = false;
    for (let i = firstEmptyDocIdx + 1; i < stream.length; i++) {
      if (isEmptyDocBlock(stream.get(i) as LoroMap)) {
        hasEmptyDocAfter = true;
        break;
      }
    }
    if (!hasEmptyDocAfter) {
      const emptyDocMap = stream.insertContainer(stream.length, new LoroMap());
      emptyDocMap.set('type', 'doc');
      emptyDocMap.setContainer('content', new LoroText());
      emptyDocMap.set('blockId', `blk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
      writeAuthorInfo(emptyDocMap, EMPTY_AUTHOR);
      emptyDocMap.set('timestamp', Date.now());
      emptyDocMap.setContainer('reactions', new LoroMap());
      emptyDocMap.setContainer('emojiReactions', new LoroMap());
    }

    doc.commit({ message: `chat:${authorInfo.displayName}:${chatId}:${content}` });
    emitUserAction({
      type: 'chat',
      targetId: chatId,
      contentPreview: content.substring(0, 100),
      actionDetails: `チャットメッセージの送信: "${content}"`,
      before: null,
      after: null,
    });
    return true;
  }

  return false;
}

/**
 * 前後の空行（パディング）を制御した上で、チャットを新規挿入する。
 */
function insertChatWithPadding(
  doc: LoroDoc,
  stream: LoroMovableList,
  content: string,
  authorInfo: AuthorInfo
): void {
  const length = stream.length;
  let insertChatPos = length;
  let appendEmptyDoc = true;
  let prependEmptyDoc = true;

  if (length > 0) {
    const lastNode = stream.get(length - 1) as LoroMap;
    if (isEmptyDocBlock(lastNode)) {
      // 最後のブロックが空docブロックの場合、その前にchatを挿入
      insertChatPos = length - 1;
      appendEmptyDoc = false;
    }

    // insertChatPos の直前が空docブロックまたは連続chatかを判定
    if (insertChatPos > 0) {
      const prevNode = stream.get(insertChatPos - 1) as LoroMap;
      if (isEmptyDocBlock(prevNode)) {
        // 直前が空docブロック → 前に空行不要
        prependEmptyDoc = false;
      } else if (prevNode && (prevNode.get('type') as string) === 'chat') {
        // 直前がchat型のとき、gap検出を行う
        const prevTimestamp = (prevNode.get('timestamp') as number) ?? 0;
        let hasNewerChatElsewhere = false;
        for (let i = 0; i < stream.length; i++) {
          const m = stream.get(i) as LoroMap;
          if (!m || m === prevNode) continue;
          if ((m.get('type') as string) !== 'chat') continue;
          const t = (m.get('timestamp') as number) ?? 0;
          if (t > prevTimestamp) {
            hasNewerChatElsewhere = true;
            break;
          }
        }
        if (!hasNewerChatElsewhere) {
          // ストリーム上の直前chatが最新のchat → 連続投稿
          prependEmptyDoc = false;
        }
      }
    } else {
      // 先頭に挿入する場合は前に空行不要
      prependEmptyDoc = false;
    }
  } else {
    // ストリームが空の場合は前に空行不要
    prependEmptyDoc = false;
  }

  // チャットの直前に空docブロックを追加
  if (prependEmptyDoc) {
    const emptyBeforeMap = stream.insertContainer(insertChatPos, new LoroMap());
    emptyBeforeMap.set('type', 'doc');
    emptyBeforeMap.setContainer('content', new LoroText());
    emptyBeforeMap.set('blockId', `blk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
    writeAuthorInfo(emptyBeforeMap, EMPTY_AUTHOR);
    emptyBeforeMap.set('timestamp', Date.now());
    insertChatPos += 1;
  }

  const chatId = `chat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const nodeMap = stream.insertContainer(insertChatPos, new LoroMap());
  nodeMap.set('blockId', chatId);
  nodeMap.set('type', 'chat');
  nodeMap.set('indent', 0);
  nodeMap.set('emphasis', 0);
  writeSubAuthors(nodeMap, []);
  const chatText = nodeMap.setContainer('content', new LoroText());
  chatText.insert(0, content);
  writeAuthorInfo(nodeMap, authorInfo);
  nodeMap.set('timestamp', Date.now());
  nodeMap.setContainer('reactions', new LoroMap());
  nodeMap.setContainer('emojiReactions', new LoroMap());
  if (/^[#＃]/.test(content)) {
    nodeMap.set('heading', 'h1');
  }

  // チャットの直後に空docブロックを追加（既になければ）
  if (appendEmptyDoc) {
    const emptyPos = insertChatPos + 1;
    const nextNode = emptyPos < stream.length + 1 ? (stream.get(emptyPos) as LoroMap | null) : null;
    if (!isEmptyDocBlock(nextNode)) {
      const emptyDocMap = stream.insertContainer(emptyPos, new LoroMap());
      emptyDocMap.set('type', 'doc');
      emptyDocMap.setContainer('content', new LoroText());
      emptyDocMap.set('blockId', `blk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
      writeAuthorInfo(emptyDocMap, EMPTY_AUTHOR);
      emptyDocMap.set('timestamp', Date.now());
      emptyDocMap.setContainer('reactions', new LoroMap());
      emptyDocMap.setContainer('emojiReactions', new LoroMap());
    }
  }

  doc.commit({ message: `chat:${authorInfo.displayName}:${chatId}:${content}` });
  emitUserAction({
    type: 'chat',
    targetId: chatId,
    contentPreview: content.substring(0, 100),
    actionDetails: `チャットメッセージの送信: "${content}"`,
    before: null,
    after: null,
  });
}

/**
 * Add a chat node to the stream.
 */
export function addChatNode(
  doc: LoroDoc,
  content: string,
  authorInfo: AuthorInfo
): void {
  const stream = getStream(doc);

  // 1. 上書き可能な空docがあれば、上書き再利用を試みる
  if (tryOverwriteEmptyDocBlock(doc, stream, content, authorInfo)) {
    return;
  }

  // 2. 通常の新規チャット挿入
  insertChatWithPadding(doc, stream, content, authorInfo);
}

/**
 * Add a document node to the stream.
 */
export function addDocNode(
  doc: LoroDoc,
  text: string,
  authorInfo: AuthorInfo,
  emphasis?: number,
  indent?: number,
  heading?: 'h1' | null,
  subAuthorInfo?: AuthorInfo | null
): void {
  insertDocNodeAfter(doc, getStream(doc).length - 1, text, authorInfo, emphasis, indent, heading, subAuthorInfo);
}

/**
 * Insert a document node to the stream after a specific index.
 */
export function insertDocNodeAfter(
  doc: LoroDoc,
  targetIndex: number,
  text: string,
  authorInfo: AuthorInfo,
  emphasis?: number,
  indent?: number,
  heading?: 'h1' | null,
  subAuthorInfo?: AuthorInfo | null
): void {
  const stream = getStream(doc);
  const insertPos = targetIndex >= 0 ? targetIndex + 1 : stream.length;
  const nodeMap = stream.insertContainer(insertPos, new LoroMap());
  nodeMap.set('type', 'doc');
  if (emphasis !== undefined) {
    nodeMap.set('emphasis', emphasis);
  }
  if (indent !== undefined) {
    nodeMap.set('indent', indent);
  }
  if (heading !== undefined) {
    nodeMap.set('heading', heading);
  }
  const loroText = nodeMap.setContainer('content', new LoroText());
  loroText.insert(0, text);
  const blockId = `blk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  nodeMap.set('blockId', blockId);

  // Blank/whitespace-only check
  const hasTextContent = text.replace(/[\s　]+/g, '').length > 0;
  const initialAuthorInfo = hasTextContent ? authorInfo : EMPTY_AUTHOR;
  writeAuthorInfo(nodeMap, initialAuthorInfo);

  if (subAuthorInfo) {
    writeSubAuthors(nodeMap, [subAuthorInfo]);
  }

  nodeMap.set('timestamp', Date.now());
  nodeMap.setContainer('reactions', new LoroMap());
  nodeMap.setContainer('emojiReactions', new LoroMap());
  doc.commit({ message: `doc:${initialAuthorInfo.displayName || 'unknown'}:${blockId}:${text}` });
  emitUserAction({
    type: 'doc-add',
    targetId: blockId,
    contentPreview: text.substring(0, 100),
    actionDetails: `新規ブロックの追加: "${text}"`,
    before: null,
    after: null,
  });
}

/**
 * Apply 3-level emphasis mark to a LoroText range.
 * level: -1 (fade), 0 (default/clear), +1 (highlight)
 */
export function applyEmphasis(
  doc: LoroDoc,
  loroText: LoroText,
  start: number,
  end: number,
  level: EmphasisLevel
): void {
  // Make sure we configure the style before marking OR unmarking!
  doc.configTextStyle({ emphasis: { expand: 'none' } });

  if (level === 0) {
    loroText.unmark({ start, end }, 'emphasis');
  } else {
    loroText.mark({ start, end }, 'emphasis', level);
  }
  doc.commit({ message: `emphasis:${level}` });
}

/** 行を並び替えるときの計画（どの範囲を、どこへ動かすか） */
export interface MovePlan {
  /** 一緒に動く行の数（動かす行＋その下にぶら下がる、より深く字下げした行） */
  groupSize: number;
  /** 動かしたあと、先頭の行が来る位置 */
  finalToIndex: number;
  /** 画面で挿入位置の線を引く行と、その行の上下どちらに引くか */
  indicatorIndex: number;
  indicatorSide: 'before' | 'after';
}

/** start の行の下に続く「start より深く字下げした行」の数（＝その行にぶら下がる行の数） */
function countDescendants(indents: number[], start: number): number {
  const base = indents[start] || 0;
  let count = 0;
  for (let i = start + 1; i < indents.length; i++) {
    if ((indents[i] || 0) > base) count++;
    else break;
  }
  return count;
}

/**
 * fromIndex の行を、toIndex の行の上に落としたときの動き方を計算する。
 * データを動かす moveNode と、ドラッグ中に挿入位置の線を出す画面の両方がこれを使うので、
 * 「線が出た場所」と「実際に動く場所」が必ず一致する。
 *
 * - 動かす行にぶら下がる、より深く字下げした行も一緒に動く
 *   （以前は字下げ行を動かすと、後ろの同じ深さの兄弟まで一緒に動いていた）
 * - 落とした先は「動かす行と同じか浅い字下げの、いちばん近い上の行」を基準にする
 *   （以前は字下げ行の上に落とすと、必ず親の行の位置まで飛んでしまい、同じグループの中で並び替えられなかった）
 * - 下へ動かすときは基準行のグループの後ろ、上へ動かすときは基準行の前に入る
 */
export function computeMovePlan(indents: number[], fromIndex: number, toIndex: number): MovePlan | null {
  const length = indents.length;
  if (fromIndex < 0 || fromIndex >= length) return null;
  if (toIndex < 0 || toIndex >= length) return null;
  if (fromIndex === toIndex) return null;

  const groupSize = countDescendants(indents, fromIndex) + 1;
  // 自分のグループの中に落としても動かない
  if (toIndex >= fromIndex && toIndex < fromIndex + groupSize) return null;

  const movingIndent = indents[fromIndex] || 0;
  let anchor = toIndex;
  while (anchor > 0 && (indents[anchor] || 0) > movingIndent) anchor--;
  if (anchor >= fromIndex && anchor < fromIndex + groupSize) return null;

  if (fromIndex < anchor) {
    // 下へ：基準行のグループの最後の行の位置へ（Loro の move は「動かしたあとの位置」を指定する）
    const lastOfAnchorGroup = anchor + countDescendants(indents, anchor);
    return {
      groupSize,
      finalToIndex: lastOfAnchorGroup,
      indicatorIndex: lastOfAnchorGroup,
      indicatorSide: 'after',
    };
  }
  // 上へ：基準行の前へ
  return {
    groupSize,
    finalToIndex: anchor,
    indicatorIndex: anchor,
    indicatorSide: 'before',
  };
}

/**
 * キーボード（Ctrl + ↑ / ↓）で1回動かすとき、どの行の上に落としたことにするかを決める。
 * ドラッグと同じ computeMovePlan に渡すので、動き方の決まりはドラッグと共通。
 * - 上へ：1つ上の行
 * - 下へ：自分のグループ（ぶら下がる行を含む）のすぐ下の行
 *   （以前は「1つ下の行」＝自分の子の行を指していたため、子を持つ親の行は下へ動けなかった）
 * 押すたびに、となりの行かグループを1つ分飛び越えるので、端まで続けて動かせる。
 */
export function keyboardMoveTarget(indents: number[], fromIndex: number, direction: -1 | 1): number | null {
  if (direction < 0) return fromIndex > 0 ? fromIndex - 1 : null;
  const next = fromIndex + countDescendants(indents, fromIndex) + 1;
  return next < indents.length ? next : null;
}

/** 動かしたあと、動かした行（グループの先頭）が来る位置 */
export function indexAfterMove(plan: MovePlan, fromIndex: number): number {
  return plan.finalToIndex < fromIndex
    ? plan.finalToIndex
    : plan.finalToIndex - plan.groupSize + 1;
}

function getIndents(doc: LoroDoc): number[] {
  const stream = getStream(doc);
  const indents: number[] = [];
  for (let i = 0; i < stream.length; i++) {
    const m = stream.get(i) as LoroMap | undefined;
    indents.push(m ? ((m.get('indent') as number) || 0) : 0);
  }
  return indents;
}

/**
 * キーボードで1回動かす。動かせたら、動かした行の新しい位置を返す（カーソルを戻すのに使う）。
 */
export function moveNodeByKeyboard(
  doc: LoroDoc,
  fromIndex: number,
  direction: -1 | 1,
  authorInfo: AuthorInfo
): number | null {
  const indents = getIndents(doc);
  const toIndex = keyboardMoveTarget(indents, fromIndex, direction);
  if (toIndex === null) return null;
  const plan = moveNode(doc, fromIndex, toIndex, authorInfo);
  return plan ? indexAfterMove(plan, fromIndex) : null;
}

/** 行を並び替える。動かせたら、使った計画を返す */
export function moveNode(
  doc: LoroDoc,
  fromIndex: number,
  toIndex: number,
  authorInfo: AuthorInfo
): MovePlan | null {
  const stream = getStream(doc);
  const plan = computeMovePlan(getIndents(doc), fromIndex, toIndex);
  if (!plan) return null;
  const { groupSize: fromGroupSize, finalToIndex } = plan;

  for (let i = 0; i < fromGroupSize; i++) {
    if (fromIndex < finalToIndex) {
      stream.move(fromIndex, finalToIndex);
    } else {
      stream.move(fromIndex + i, finalToIndex + i);
    }
  }

  // 動かした行（グループの先頭）の新しい位置。
  // （以前は finalToIndex をそのまま使っており、下へグループを動かしたときに、グループの最後の行を記録していた）
  const newIndex = indexAfterMove(plan, fromIndex);
  const movedMap = stream.get(newIndex) as LoroMap;
  const blockId = movedMap ? (movedMap.get('blockId') as string || '') : '';
  doc.commit({ message: `moveGroup:${authorInfo.displayName}:${blockId}:${fromIndex}->${newIndex}` });

  emitUserAction({
    type: 'doc-move',
    targetId: blockId,
    before: { fromIndex, blockId },
    after: { toIndex: newIndex },
    actionDetails: `ブロックを並び替え: ${fromIndex} → ${newIndex}`,
  });
  return plan;
}

/**
 * Add a reaction to a chat node.
 */
export function addReaction(
  doc: LoroDoc,
  nodeIndex: number,
  userId: string,
  emoji: string
): void {
  const stream = getStream(doc);
  const nodeMap = stream.get(nodeIndex) as LoroMap;
  if (!nodeMap) return;

  let reactions: LoroMap;
  try {
    reactions = nodeMap.getOrCreateContainer('reactions', new LoroMap()) as LoroMap;
  } catch {
    reactions = nodeMap.setContainer('reactions', new LoroMap());
  }

  // ビフォア: 現在のemoji
  const prevEmoji = (reactions.get(userId) as string) || null;

  if (emoji === '') {
    reactions.delete(userId);
  } else {
    reactions.set(userId, emoji);
  }
  const blockId = nodeMap ? (nodeMap.get('blockId') as string || '') : '';
  doc.commit({ message: `reaction:${userId}:${blockId}:${emoji}` });

  emitUserAction({
    type: 'reaction',
    targetId: blockId,
    before: prevEmoji ? { emoji: prevEmoji } : null,
    after: emoji ? { emoji } : null,
    contentPreview: emoji || '',
    actionDetails: emoji ? `リアクション追加: ${emoji}` : 'リアクション削除',
  });
}

/**
 * Toggle an emoji reaction on a node.
 * Uses a flat LoroMap `emojiReactions` with key `${userId}|${emoji}` and value `true`.
 */
export function toggleEmojiReaction(
  doc: LoroDoc,
  nodeIndex: number,
  userId: string,
  emoji: string
): void {
  const stream = getStream(doc);
  const nodeMap = stream.get(nodeIndex) as LoroMap;
  if (!nodeMap) return;

  let emojiReactions: LoroMap;
  try {
    emojiReactions = nodeMap.getOrCreateContainer('emojiReactions', new LoroMap()) as LoroMap;
  } catch {
    emojiReactions = nodeMap.setContainer('emojiReactions', new LoroMap());
  }

  const key = `${userId}|${emoji}`;
  const exists = emojiReactions.get(key) === true;
  const isAdding = !exists;

  if (exists) {
    emojiReactions.delete(key);
  } else {
    emojiReactions.set(key, true);
  }

  const blockId = nodeMap ? ((nodeMap.get('blockId') as string) || '') : '';
  doc.commit({ message: `emojiReaction:${userId}:${blockId}:${emoji}:${isAdding ? 'add' : 'remove'}` });

  emitUserAction({
    type: 'emojiReaction',
    targetId: blockId,
    before: exists ? { emoji, active: true } : null,
    after: isAdding ? { emoji, active: true } : null,
    contentPreview: emoji,
    actionDetails: isAdding ? `絵文字リアクション追加: ${emoji}` : `絵文字リアクション削除: ${emoji}`,
  });
}


/**
 * 編集を始めた時点の記録。
 * 保存するときに「その後ほかの人がこのブロックを変えたか」を判断し、
 * 変えていたら、ほかの人の変更を消さずに自分の変更と合わせるために使う。
 */
export interface EditBase {
  containerId: string;
  frontiers: Frontiers;
  text: string;
}

/** ブロックの編集を始めた時点を記録する */
export function captureEditBase(doc: LoroDoc, nodeIndex: number): EditBase | null {
  const nodeMap = getStream(doc).get(nodeIndex) as LoroMap | undefined;
  const loroText = nodeMap?.get('content');
  if (!loroText || typeof loroText !== 'object' || typeof (loroText as any).toDelta !== 'function') return null;
  return {
    containerId: (loroText as LoroText).id,
    frontiers: doc.frontiers(),
    text: (loroText as LoroText).toString(),
  };
}

/**
 * 編集を始めた時点（base）を基準に、自分の変更をほかの人の変更と合わせた文を返す。
 * - その後ほかの人が変えていなければ、自分の文をそのまま返す
 * - 自分が何も変えていなければ、今の文（ほかの人の変更）をそのまま返す
 * - 両方が変えていれば、編集を始めた時点の文書の写しの上で自分の変更を作り、
 *   今の文書の写しに合流させた結果を返す（文字単位で両方の変更が残る）
 */
function mergeWithConcurrentEdits(doc: LoroDoc, loroText: LoroText, base: EditBase, myText: string): string {
  const current = loroText.toString();
  if (current === base.text) return myText;
  if (myText === base.text) return current;
  if (loroText.id !== base.containerId) return myText;
  try {
    const fork = doc.forkAt(base.frontiers);
    const forkText = fork.getContainerById(loroText.id) as LoroText | undefined;
    if (!forkText) return myText;
    forkText.update(myText);
    fork.commit();
    const probe = doc.fork();
    probe.import(fork.export({ mode: 'update', from: doc.oplogVersion() }));
    const merged = probe.getContainerById(loroText.id) as LoroText | undefined;
    return merged ? merged.toString() : myText;
  } catch (err) {
    console.warn('[Schema] Failed to merge concurrent edits:', err);
    return myText;
  }
}

/**
 * Update a document node's text content.
 *
 * base（編集を始めた時点の記録）を渡すと、その後ほかの人が同じブロックを変えていても、
 * ほかの人の変更を消さずに自分の変更と合わせて保存する。保存後、base は今の状態に更新する
 * （同じ編集の途中で何度か保存しても、毎回正しく合わせられるように）。
 */
export function updateDocContent(
  doc: LoroDoc,
  nodeIndex: number,
  newText: string,
  editorInfo: AuthorInfo,
  base?: EditBase | null
): void {
  const stream = getStream(doc);
  const nodeMap = stream.get(nodeIndex) as LoroMap;
  if (!nodeMap) return;

  const currentAuthorUserId = (nodeMap.get('authorUserId') as string) || '';
  const currentSubAuthors = readSubAuthors(nodeMap);

  let contentVal = nodeMap.get('content');
  let loroText: LoroText;

  if (typeof contentVal === 'string') {
    loroText = nodeMap.setContainer('content', new LoroText());
  } else if (contentVal && typeof contentVal === 'object' && typeof (contentVal as any).toDelta === 'function') {
    loroText = contentVal as LoroText;
  } else {
    return;
  }

  const currentText = loroText.toString();
  if (base) {
    newText = mergeWithConcurrentEdits(doc, loroText, base, newText);
  }
  const cleanOld = currentText.replace(/[\s　]+/g, '');
  const cleanNew = newText.replace(/[\s　]+/g, '');
  const hasSubstantialChange = cleanOld !== cleanNew;

  const isAlreadyAuthor = isSameAuthor(
    {
      userId: currentAuthorUserId,
      realName: (nodeMap.get('authorRealName') as string) || (nodeMap.get('author') as string) || '',
    },
    editorInfo
  );
  const isAlreadySubAuthor = currentSubAuthors.some(sa => isSameAuthor(sa, editorInfo));

  // First Author resolution
  if (hasSubstantialChange && !currentAuthorUserId) {
    // 空ブロックへの初回書き込み：主著者として記録
    writeAuthorInfo(nodeMap, editorInfo);
  } else if (hasSubstantialChange && !isAlreadyAuthor && !isAlreadySubAuthor && editorInfo.userId) {
    // 他者の編集：共同編集者配列に追加
    const newSubAuthors = [...currentSubAuthors, editorInfo];
    writeSubAuthors(nodeMap, newSubAuthors);
  }

  const currentLength = loroText.length;

  // If the block is transitioning from empty to non-empty, update timestamp
  if (currentLength === 0 && newText.trim().length > 0) {
    nodeMap.set('timestamp', Date.now());
  }

  // 全部消して入れ直すのではなく、変わった部分だけを書き換える。
  // 同時に編集した人の変更が残り、履歴も膨らみにくい。
  loroText.update(newText);
  const blockId = nodeMap ? (nodeMap.get('blockId') as string || '') : '';
  doc.commit({ message: `edit:${editorInfo.displayName}:${blockId}:${newText}` });
  if (base) {
    base.containerId = loroText.id;
    base.frontiers = doc.frontiers();
    base.text = loroText.toString();
  }

  emitUserAction({
    type: 'doc-edit',
    targetId: blockId,
    before: { text: currentText },
    after: { text: newText },
    contentPreview: newText.substring(0, 100),
    actionDetails: `ブロックを編集`,
  });
}

/**
 * Delete a document node from the stream.
 */
export function deleteDocNode(
  doc: LoroDoc,
  nodeIndex: number,
  authorInfo: AuthorInfo
): void {
  const stream = getStream(doc);
  if (nodeIndex >= 0 && nodeIndex < stream.length) {
    const nodeMap = stream.get(nodeIndex) as LoroMap;
    if (!nodeMap) return;

    const blockId = nodeMap.get('blockId') as string || '';
    const blockType = nodeMap.get('type') as string || '';
    const loroTextContent = nodeMap.get('content') as LoroText | null;
    const blockText = loroTextContent ? loroTextContent.toString() : '';

    // 安全装置: 削除しようとしているのが最後のdocブロック（入力欄）であるかチェック
    if (blockType === 'doc') {
      let docCount = 0;
      for (let i = 0; i < stream.length; i++) {
        const m = stream.get(i) as LoroMap;
        if (m && m.get('type') === 'doc') {
          docCount++;
        }
      }

      if (docCount === 1) {
        // 最後の1ブロックの場合は削除せず、内容をクリアするだけにする
        if (loroTextContent && loroTextContent.length > 0) {
          loroTextContent.delete(0, loroTextContent.length);
          doc.commit({ message: `clear:${authorInfo.displayName}:${blockId}` });
          emitUserAction({
            type: 'doc-edit',
            targetId: blockId,
            before: { text: blockText },
            after: { text: '' },
            contentPreview: '',
            actionDetails: `ブロックをクリア（最後のdocブロックのため削除せずクリア）`,
          });
        }
        return;
      }
    }

    stream.delete(nodeIndex, 1);
    doc.commit({ message: `delete:${authorInfo.displayName}:${blockId}:${nodeIndex}` });

    emitUserAction({
      type: 'doc-delete',
      targetId: blockId,
      before: { blockId, text: blockText, type: blockType },
      after: null,
      contentPreview: blockText.substring(0, 100),
      actionDetails: `ブロックを削除`,
    });
  }
}

/**
 * Get all nodes from the stream as plain data.
 */
export function getAllNodes(doc: LoroDoc): StreamNodeWithIndex[] {
  const stream = getStream(doc);
  const length = stream.length;
  const nodes: StreamNodeWithIndex[] = [];

  for (let i = 0; i < length; i++) {
    const loroMap = stream.get(i) as LoroMap;
    if (!loroMap) continue;

    const type = loroMap.get('type') as string;
    const author = readAuthorInfo(loroMap);
    const timestamp = (loroMap.get('timestamp') as number) || 0;

    if (type === 'chat') {
      let contentVal = loroMap.get('content');
      let contentStr = '';
      let loroTextContainer: LoroText | undefined;

      if (contentVal && typeof contentVal === 'object' && typeof (contentVal as any).toDelta === 'function') {
        loroTextContainer = contentVal as LoroText;
        contentStr = loroTextContainer.toString();
      } else {
        contentStr = (contentVal as string) || '';
      }

      let reactions: Record<string, string> = {};
      try {
        const reactionsMap = loroMap.get('reactions') as LoroMap | null;
        if (reactionsMap && typeof reactionsMap.toJSON === 'function') {
          reactions = reactionsMap.toJSON() as Record<string, string>;
        }
      } catch {
        reactions = {};
      }

      let emojiReactions: Record<string, boolean> = {};
      try {
        const emojiMap = loroMap.get('emojiReactions') as LoroMap | null;
        if (emojiMap && typeof emojiMap.toJSON === 'function') {
          emojiReactions = emojiMap.toJSON() as Record<string, boolean>;
        }
      } catch {
        emojiReactions = {};
      }

      let id = loroMap.get('blockId') as string | undefined;
      if (!id) {
        id = `chat-${timestamp}-${i}`;
      }
      const heading = loroMap.get('heading') as 'h1' | null | undefined;
      const emphasis = (loroMap.get('emphasis') as number) || 0;
      const indent = loroMap.get('indent') as number | undefined;
      const subAuthors = readSubAuthors(loroMap);

      nodes.push({
        node: { type: 'chat', content: contentStr, blockId: id, author, timestamp, reactions, emojiReactions, emphasis: emphasis as any, heading, indent, subAuthors },
        id,
        index: i,
        loroMap,
        loroText: loroTextContainer,
      });
    } else if (type === 'doc') {
      const loroText = loroMap.get('content') as LoroText;
      let blockId = (loroMap.get('blockId') as string) || '';
      if (!blockId) {
        blockId = `doc-${timestamp}-${i}`;
      }
      const content = loroText ? loroText.toString() : '';
      const emphasis = (loroMap.get('emphasis') as number) || 0;
      const heading = loroMap.get('heading') as 'h1' | null | undefined;
      const indent = loroMap.get('indent') as number | undefined;
      const subAuthors = readSubAuthors(loroMap);

      let reactions: Record<string, string> = {};
      try {
        const reactionsMap = loroMap.get('reactions') as LoroMap | null;
        if (reactionsMap && typeof reactionsMap.toJSON === 'function') {
          reactions = reactionsMap.toJSON() as Record<string, string>;
        }
      } catch {
        // no reactions
      }

      let emojiReactions: Record<string, boolean> = {};
      try {
        const emojiMap = loroMap.get('emojiReactions') as LoroMap | null;
        if (emojiMap && typeof emojiMap.toJSON === 'function') {
          emojiReactions = emojiMap.toJSON() as Record<string, boolean>;
        }
      } catch {
        // no emojiReactions
      }

      nodes.push({
        node: { type: 'doc', content, blockId, author, timestamp, reactions, emojiReactions, emphasis: emphasis as any, heading, indent, subAuthors },
        id: blockId,
        index: i,
        loroMap,
        loroText,
      });
    }
  }

  return nodes;
}
