import { LoroDoc, LoroMovableList, LoroMap, LoroText, type Frontiers } from 'loro-crdt';
import type { StreamNodeWithIndex, EmphasisLevel, AuthorInfo } from '../types';
import { emitUserAction } from './user-action';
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

/**
 * 操作ログに付ける「相手の投稿」の情報。
 * - targetAuthor：書き手のログイン名（ログの author と同じ値なので、そのまま突き合わせられる）
 * - targetSource：'chat'（チャットから書いた投稿）か 'doc'（ドキュメントから書いた投稿）
 * 書き手がまだいない空の行は targetAuthor が null。
 */
export function targetInfoOf(nodeMap: LoroMap): { targetAuthor: string | null; targetSource: 'chat' | 'doc' | null } {
  const { realName } = readAuthorInfo(nodeMap);
  const type = nodeMap.get('type');
  return {
    targetAuthor: realName || null,
    targetSource: type === 'chat' ? 'chat' : type === 'doc' ? 'doc' : null,
  };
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

/** LoroMapが空のdocブロックかどうかを判定するヘルパー */
const isEmptyDocBlock = (map: LoroMap | null): boolean => {
  if (!map) return false;
  if ((map.get('type') as string) !== 'doc') return false;
  const text = map.get('content') as LoroText | null;
  return !text || text.length === 0;
};

/** 空の行（docブロック）を pos に差し込む */
function insertEmptyDocAt(stream: LoroMovableList, pos: number): void {
  const emptyDocMap = stream.insertContainer(pos, new LoroMap());
  emptyDocMap.set('type', 'doc');
  emptyDocMap.setContainer('content', new LoroText());
  emptyDocMap.set('blockId', `blk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  writeAuthorInfo(emptyDocMap, EMPTY_AUTHOR);
  emptyDocMap.set('timestamp', Date.now());
  emptyDocMap.setContainer('reactions', new LoroMap());
  emptyDocMap.setContainer('emojiReactions', new LoroMap());
}

/** 文書の末尾に続く空の行の数 */
function countTrailingEmptyDocs(stream: LoroMovableList): number {
  let count = 0;
  for (let i = stream.length - 1; i >= 0; i--) {
    if (!isEmptyDocBlock(stream.get(i) as LoroMap)) break;
    count++;
  }
  return count;
}

/** 文書の末尾にいつも残しておく空の行の数（書きやすいように、下に余白を残す） */
export const MIN_TRAILING_BLANKS = 3;

/**
 * 末尾の空の行を1つ使ったことにする（いちばん最後の空の行を消す）。
 * 消したあとも MIN_TRAILING_BLANKS 行は残るときだけ消す。
 *
 * 消すのは「いちばん最後」の行にしている。最後の行は、ほかの人が書きかけである見込みが
 * いちばん低いため（書き始めると、その下に空の行が補われる）。
 */
export function consumeTrailingEmptyDoc(stream: LoroMovableList): boolean {
  if (countTrailingEmptyDocs(stream) <= MIN_TRAILING_BLANKS) return false;
  stream.delete(stream.length - 1, 1);
  return true;
}

/**
 * index の行より下が、文書の最後まで空の行なら、その空の行が MIN_TRAILING_BLANKS 行になるまで足す。
 * index の行に書き込んだ（書き始めた）ときに呼ぶ。足したら true。commit はしない。
 */
function fillTrailingBlanksBelow(stream: LoroMovableList, index: number): boolean {
  const below = stream.length - 1 - index;
  if (below >= MIN_TRAILING_BLANKS) return false;
  if (countTrailingEmptyDocs(stream) < below) return false; // 下に中身のある行がある
  for (let i = below; i < MIN_TRAILING_BLANKS; i++) {
    insertEmptyDocAt(stream, stream.length);
  }
  return true;
}

/**
 * ドキュメントの行に書き始めたときに呼ぶ。その行より下の空の行が MIN_TRAILING_BLANKS 行に
 * 満たなければ補う（まだ保存していない書きかけの行でも、下に余白が見えるように）。足したら true。
 */
export function ensureTrailingBlanksBelow(doc: LoroDoc, index: number): boolean {
  if (!fillTrailingBlanksBelow(getStream(doc), index)) return false;
  doc.commit({ message: 'system:fill-trailing-blanks' });
  return true;
}

/**
 * 中身のある最後の行の位置（すべて空の行なら -1）。
 * チャットは中身が空でも「中身のある行」として扱う。
 */
function lastContentIndex(stream: LoroMovableList): number {
  for (let i = stream.length - 1; i >= 0; i--) {
    const m = stream.get(i) as LoroMap | null;
    if (m && !isEmptyDocBlock(m)) return i;
  }
  return -1;
}

/**
 * 直前の行に続けて書いた投稿か（＝間を空けずに詰めてよいか）。
 * 直前の行がチャットで、しかもそれが文書の中でいちばん新しいチャットのときだけ「続き」とみなす。
 * 直前がドキュメントから書いた行のときや、ほかの場所にもっと新しいチャットがあるときは、
 * 話の流れが切れているとみなし、空の行を1行だけはさむ。
 */
function isContinuousChat(stream: LoroMovableList, prevIdx: number): boolean {
  if (prevIdx < 0) return true; // 文書の先頭：前に空ける必要はない
  const prevNode = stream.get(prevIdx) as LoroMap;
  if (!prevNode || (prevNode.get('type') as string) !== 'chat') return false;
  const prevTimestamp = (prevNode.get('timestamp') as number) ?? 0;
  for (let i = 0; i < stream.length; i++) {
    if (i === prevIdx) continue;
    const m = stream.get(i) as LoroMap;
    if (!m || (m.get('type') as string) !== 'chat') continue;
    if (((m.get('timestamp') as number) ?? 0) > prevTimestamp) return false;
  }
  return true;
}

/**
 * Add a chat node to the stream.
 *
 * 空の行は上から順に使う。
 * - 中身のある最後の行のすぐ下に入れる（続けての投稿なら間を空けず、流れが切れていれば空の行を1行だけはさむ）。
 * - 入れた分だけ末尾の空の行を1つ減らす（空の行は MIN_TRAILING_BLANKS 行残し、足りなければ補う）。
 *
 * 空の行をチャットに書き換えるのではなく、新しい行を差し込んで末尾の空の行を消している。
 * 空の行はほかの人が書きかけのことがあり、書き換えるとその人の入力が消えてしまうため。
 * 差し込むだけなら、書きかけの行は下にずれるだけで残る。
 */
export function addChatNode(
  doc: LoroDoc,
  content: string,
  authorInfo: AuthorInfo
): void {
  const stream = getStream(doc);

  const prevIdx = lastContentIndex(stream);
  const gap = isContinuousChat(stream, prevIdx) ? 0 : 1;
  const emptiesAfterPrev = stream.length - 1 - prevIdx;

  // はさむ空の行が足りなければ足す
  for (let i = emptiesAfterPrev; i < gap; i++) {
    insertEmptyDocAt(stream, stream.length);
  }

  const insertChatPos = prevIdx + 1 + gap;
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

  // チャットの下には空の行を MIN_TRAILING_BLANKS 行残す。足りなければ補い、多ければ1つ使ったことにする
  if (!fillTrailingBlanksBelow(stream, insertChatPos)) {
    consumeTrailingEmptyDoc(stream);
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
    ...(movedMap ? targetInfoOf(movedMap) : {}),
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
    ...targetInfoOf(nodeMap),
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
    ...targetInfoOf(nodeMap),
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
/**
 * 書きかけの空の行を、書き始めたときの位置に保つための記録。
 * 空の行に書いている途中でチャットが来ると、チャットはその行より上に入るため、行が下へずれてしまう。
 * そこで、書いている人の画面ではその行を元の位置に表示したままにし（DocPanel）、
 * 書いた文を初めて保存するときに、実際にその位置へ動かす（updateDocContent）。
 */
export interface LineHold {
  /** 書いている行 */
  id: string;
  /** 書き始めたとき、その行より上にあった、いちばん近い中身のある行（なければ null＝文書の先頭） */
  anchorId: string | null;
  /** 書き始めたとき、anchor とその行の間にあった空の行（一緒に元の位置に保つ） */
  groupIds: string[];
}

export interface EditBase {
  containerId: string;
  frontiers: Frontiers;
  text: string;
  /** 空の行に書き始めたときだけ付く。初めて保存したら消す */
  hold?: LineHold | null;
}

/**
 * 書きかけの行を元の位置に保ったときの並びを返す（start 番目から held 番目までを並べ替えた位置の一覧）。
 * あとから anchor と書いている行の間に入った行（チャットと、その前後の空の行）を、書いている行の下へ回す。
 * 並べ替える必要がないとき、または間に動かしてはいけない行があるときは null。
 *
 * 画面の表示（DocPanel）と、保存時に実際に動かす処理（updateDocContent）の両方で、同じ決まりを使う。
 */
export function computeHeldOrder(
  count: number,
  idAt: (i: number) => string,
  isEmptyDocAt: (i: number) => boolean,
  isChatAt: (i: number) => boolean,
  hold: LineHold
): { start: number; order: number[] } | null {
  let held = -1;
  let anchor = -1;
  for (let i = 0; i < count; i++) {
    const id = idAt(i);
    if (id === hold.id) held = i;
    else if (hold.anchorId !== null && id === hold.anchorId) anchor = i;
  }
  if (held < 0) return null;
  if (hold.anchorId !== null && (anchor < 0 || anchor > held)) return null;

  const group = new Set(hold.groupIds);
  const keep: number[] = [];
  const later: number[] = [];
  for (let i = anchor + 1; i < held; i++) {
    if (group.has(idAt(i))) keep.push(i);
    else if (isChatAt(i) || isEmptyDocAt(i)) later.push(i);
    else return null; // ドキュメントの行など、あとから入ったものではない行がある：元の位置が分からない
  }
  if (later.length === 0) return null;
  return { start: anchor + 1, order: [...keep, held, ...later] };
}

/** 書き始めたときの行の位置を記録する（空の行のときだけ。中身のある行はずれないので要らない） */
function captureLineHold(stream: LoroMovableList, nodeIndex: number): LineHold | null {
  const nodeMap = stream.get(nodeIndex) as LoroMap | undefined;
  if (!nodeMap || !isEmptyDocBlock(nodeMap)) return null;
  const groupIds: string[] = [];
  let anchorId: string | null = null;
  for (let i = nodeIndex - 1; i >= 0; i--) {
    const m = stream.get(i) as LoroMap;
    const id = (m?.get('blockId') as string) || '';
    if (isEmptyDocBlock(m)) {
      groupIds.unshift(id);
    } else {
      anchorId = id;
      break;
    }
  }
  return { id: (nodeMap.get('blockId') as string) || '', anchorId, groupIds };
}

/** ブロックの編集を始めた時点を記録する */
export function captureEditBase(doc: LoroDoc, nodeIndex: number): EditBase | null {
  const stream = getStream(doc);
  const nodeMap = stream.get(nodeIndex) as LoroMap | undefined;
  const loroText = nodeMap?.get('content');
  if (!loroText || typeof loroText !== 'object' || typeof (loroText as any).toDelta !== 'function') return null;
  return {
    containerId: (loroText as LoroText).id,
    frontiers: doc.frontiers(),
    text: (loroText as LoroText).toString(),
    hold: captureLineHold(stream, nodeIndex),
  };
}

/**
 * 書きかけだった行を、書き始めたときの位置へ実際に動かす（画面で見えていた位置と合わせる）。
 * 動かしたら、その行の新しい位置を返す。動かさなかったら nodeIndex をそのまま返す。commit はしない。
 */
function settleHeldLine(stream: LoroMovableList, nodeIndex: number, hold: LineHold): number {
  const mapAt = (i: number) => stream.get(i) as LoroMap | null;
  const plan = computeHeldOrder(
    stream.length,
    (i) => (mapAt(i)?.get('blockId') as string) || '',
    (i) => isEmptyDocBlock(mapAt(i)),
    (i) => (mapAt(i)?.get('type') as string) === 'chat',
    hold
  );
  if (!plan) return nodeIndex;
  // 元の位置に保つ行（空の行と書いている行）を、順に start から並べ直す。あとから入った行は自然に下へ回る
  const heldId = hold.id;
  const ids = plan.order.map(i => (mapAt(i)?.get('blockId') as string) || '');
  const keepCount = ids.indexOf(heldId) + 1;
  let newIndex = nodeIndex;
  for (let k = 0; k < keepCount; k++) {
    let from = -1;
    for (let i = plan.start; i < stream.length; i++) {
      if ((mapAt(i)?.get('blockId') as string) === ids[k]) { from = i; break; }
    }
    const to = plan.start + k;
    if (from >= 0 && from !== to) stream.move(from, to);
    if (ids[k] === heldId) newIndex = to;
  }
  return newIndex;
}

/**
 * 書きかけの行を、画面で見えていた位置（書き始めたときの位置）へ動かす。中身が空のままでも動かす。
 * 空の行で Enter を押したときなど、続けてその行の位置を使う操作の前に呼ぶ。動かした先の位置を返す。
 */
export function placeHeldLine(doc: LoroDoc, nodeIndex: number, base: EditBase | null | undefined): number {
  if (!base?.hold) return nodeIndex;
  const stream = getStream(doc);
  const newIndex = settleHeldLine(stream, nodeIndex, base.hold);
  base.hold = null;
  if (newIndex !== nodeIndex) doc.commit({ message: 'system:place-held-line' });
  return newIndex;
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
 *
 * 戻り値は、保存した行の位置。書きかけの空の行を元の位置へ動かしたときは、動かした先の位置になる。
 */
export function updateDocContent(
  doc: LoroDoc,
  nodeIndex: number,
  newText: string,
  editorInfo: AuthorInfo,
  base?: EditBase | null
): number {
  const stream = getStream(doc);
  let nodeMap = stream.get(nodeIndex) as LoroMap;
  if (!nodeMap) return nodeIndex;

  // 空の行に書いた文を初めて保存するとき、書いている途中に上へチャットが入っていたら、
  // 画面で見えていた位置（書き始めたときの位置）へ行を動かしてから保存する
  if (base?.hold && isEmptyDocBlock(nodeMap) && newText.length > 0) {
    nodeIndex = settleHeldLine(stream, nodeIndex, base.hold);
    nodeMap = stream.get(nodeIndex) as LoroMap;
    base.hold = null;
  }

  const currentAuthorUserId = (nodeMap.get('authorUserId') as string) || '';
  const currentSubAuthors = readSubAuthors(nodeMap);
  // 相手の投稿の情報は、書き換える前に読んでおく（空の行への初めての書き込みでは、下で書き手が自分に変わるため）
  const target = targetInfoOf(nodeMap);

  const contentVal = nodeMap.get('content');
  let loroText: LoroText;

  if (typeof contentVal === 'string') {
    loroText = nodeMap.setContainer('content', new LoroText());
  } else if (contentVal && typeof contentVal === 'object' && typeof (contentVal as any).toDelta === 'function') {
    loroText = contentVal as LoroText;
  } else {
    return nodeIndex;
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
  // 末尾の空の行に書き込んだら、下に空の行を補う（いつも MIN_TRAILING_BLANKS 行残す）
  // （書きかけの行を元の位置へ動かしたときは、その下にチャットなどがあるので、文書の最後の中身のある行から数える）
  if (currentLength === 0 && newText.length > 0) {
    fillTrailingBlanksBelow(stream, Math.max(nodeIndex, lastContentIndex(stream)));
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

  // 文が変わっていないときは記録しない。
  // 行末で Enter を押したとき（前半＝元の文のまま保存し直す）や、空の行で Enter を押したときに、
  // 「前も後も同じ文」の編集ログが残っていたため。保存の処理（上の commit）は今までどおり行う
  // （呼び出し側が直前に変えた見出しなどの設定を、ここで確定させているため）。
  if (newText === currentText) return nodeIndex;

  emitUserAction({
    type: 'doc-edit',
    targetId: blockId,
    ...target,
    before: { text: currentText },
    after: { text: newText },
    contentPreview: newText.substring(0, 100),
    actionDetails: `ブロックを編集`,
  });
  return nodeIndex;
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
            ...targetInfoOf(nodeMap),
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

/** LoroMap の子マップ（reactions など）を素のオブジェクトにする。読めなければ空 */
function readMapJSON<T>(loroMap: LoroMap, key: string): Record<string, T> {
  try {
    const child = loroMap.get(key) as LoroMap | null;
    if (child && typeof child.toJSON === 'function') {
      return child.toJSON() as Record<string, T>;
    }
  } catch {
    // 読めないときは空として扱う
  }
  return {};
}

/** 本文を読む。LoroText ならその入れ物も返す（古いチャットは文字列のまま保存されている） */
function readContent(loroMap: LoroMap): { content: string; loroText?: LoroText } {
  const value = loroMap.get('content');
  if (value && typeof value === 'object' && typeof (value as LoroText).toDelta === 'function') {
    const loroText = value as LoroText;
    return { content: loroText.toString(), loroText };
  }
  return { content: typeof value === 'string' ? value : '' };
}

/**
 * 1つのブロック（stream の i 番目のマップ）を、画面で使う形に読む。
 * チャット（chat）とドキュメント（doc）以外の種類なら null。
 */
export function readNode(loroMap: LoroMap | null | undefined, i: number): StreamNodeWithIndex | null {
  if (!loroMap) return null;

  const type = loroMap.get('type') as string;
  if (type !== 'chat' && type !== 'doc') return null;

  const timestamp = (loroMap.get('timestamp') as number) || 0;
  // blockId がない古いブロックは、位置から仮の ID を作る
  const blockId = (loroMap.get('blockId') as string | undefined) || `${type}-${timestamp}-${i}`;
  const { content, loroText } = readContent(loroMap);

  return {
    node: {
      type,
      content,
      blockId,
      author: readAuthorInfo(loroMap),
      timestamp,
      reactions: readMapJSON<string>(loroMap, 'reactions'),
      emojiReactions: readMapJSON<boolean>(loroMap, 'emojiReactions'),
      emphasis: ((loroMap.get('emphasis') as number) || 0) as EmphasisLevel,
      heading: loroMap.get('heading') as 'h1' | null | undefined,
      indent: loroMap.get('indent') as number | undefined,
      subAuthors: readSubAuthors(loroMap),
    },
    id: blockId,
    index: i,
    loroMap,
    loroText,
  };
}

/**
 * Get all nodes from the stream as plain data.
 * チャット（chat）とドキュメント（doc）は同じ項目を持つ。それ以外の種類は読み飛ばす。
 * 画面では、変わったブロックだけを読み直す NodeCache（node-cache.ts）を使う。
 */
export function getAllNodes(doc: LoroDoc): StreamNodeWithIndex[] {
  const stream = getStream(doc);
  const length = stream.length;
  const nodes: StreamNodeWithIndex[] = [];
  for (let i = 0; i < length; i++) {
    const entry = readNode(stream.get(i) as LoroMap, i);
    if (entry) nodes.push(entry);
  }
  return nodes;
}
