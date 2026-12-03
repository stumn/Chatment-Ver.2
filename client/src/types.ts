import type { LoroMap, LoroText } from 'loro-crdt';

export type EmphasisLevel = -1 | 0 | 1;

/**
 * 著者情報。表示名・本名・ユーザーIDをセットで保持する。
 * displayName: ハンドルネーム（表示に使う名前。変更可能）
 * realName: ログイン時に登録した本名
 * userId: セッションID（変わらない識別子）
 */
export interface AuthorInfo {
  displayName: string;
  realName: string;
  userId: string;
}

export interface ChatNodeData {
  type: 'chat';
  content: string;
  blockId: string;
  author: AuthorInfo;
  timestamp: number;
  reactions: Record<string, string>;
  emojiReactions?: Record<string, boolean>;
  emphasis?: EmphasisLevel;
  heading?: 'h1' | null;
  indent?: number;
  subAuthors?: AuthorInfo[];
}

export interface DocNodeData {
  type: 'doc';
  content: string;
  blockId: string;
  author: AuthorInfo;
  timestamp: number;
  reactions: Record<string, string>;
  emojiReactions?: Record<string, boolean>;
  emphasis?: EmphasisLevel;
  heading?: 'h1' | null;
  indent?: number;
  /** 共同編集者の一覧。編集順に追記される */
  subAuthors?: AuthorInfo[];
}

export interface EmojiReactionSummary {
  emoji: string;
  count: number;
  hasReacted: boolean;
}

export type StreamNode = ChatNodeData | DocNodeData;

export interface StreamNodeWithIndex {
  node: StreamNode;
  id: string;
  index: number;
  loroMap: LoroMap;
  loroText?: LoroText;
}

export interface UserInfo {
  name: string;
  id: string;
}

export interface SplitViewState {
  ratio: number; // 0-1, fraction of height for doc panel
}

export const PRESET_REACTIONS = ['👍', '❤️', '😂', '🎉', '👀'] as const;
export type PresetReaction = typeof PRESET_REACTIONS[number];

/**
 * 参加者1人の仕切りの位置（サーバーから ratioChange で届く）。
 * ratio はドキュメント側の割合（0〜1）。
 */
export interface RatioEntry {
  id: string;
  ratio: number;
  docId: string;
  userName?: string;
}
