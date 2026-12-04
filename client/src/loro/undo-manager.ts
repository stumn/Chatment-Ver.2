import { LoroDoc, UndoManager, LoroEventBatch } from 'loro-crdt';
import type { StreamNodeWithIndex } from '../types';
import { blockDomId } from '../utils/blockDom';

export interface UndoStackItem {
  counterRange: { start: number; end: number };
  message: string;
  action: 'edit' | 'chat' | 'doc' | 'delete' | 'clear' | 'indent' | 'format-style' | 'emphasis' | 'move' | 'reaction' | 'merge' | 'hashtag' | 'unknown';
  blockId?: string;
  authorName?: string;
  textSnippet?: string;
  details?: string;
  timestamp: number;
  mergeCount: number;
}

/**
 * コミットメッセージから操作内容と対象ブロックIDを解析
 */
export function parseCommitMessage(message: string): {
  action: UndoStackItem['action'];
  authorName?: string;
  blockId?: string;
  textSnippet?: string;
  details?: string;
} {
  if (!message) return { action: 'unknown' };
  const parts = message.split(':');
  const action = parts[0];

  switch (action) {
    case 'edit':
      return {
        action: 'edit',
        authorName: parts[1],
        blockId: parts[2],
        textSnippet: parts.slice(3).join(':'),
      };
    case 'chat':
      return {
        action: 'chat',
        authorName: parts[1],
        blockId: parts[2],
        textSnippet: parts.slice(3).join(':'),
      };
    case 'doc':
      return {
        action: 'doc',
        authorName: parts[1],
        blockId: parts[2],
        textSnippet: parts.slice(3).join(':'),
      };
    case 'delete':
      return {
        action: 'delete',
        authorName: parts[1],
        blockId: parts[2],
        details: parts[3],
      };
    case 'clear':
      return {
        action: 'clear',
        authorName: parts[1],
        blockId: parts[2],
      };
    case 'indent':
      return {
        action: 'indent',
        authorName: parts[1],
        blockId: parts[2],
        details: parts[3],
      };
    case 'format-style':
      return {
        action: 'format-style',
        authorName: parts[1],
        blockId: parts[2],
        details: parts[3],
      };
    case 'moveGroup':
      return {
        action: 'move',
        authorName: parts[1],
        blockId: parts[2],
        details: parts[3],
      };
    case 'reaction':
    case 'emojiReaction':
      return {
        action: 'reaction',
        authorName: parts[1],
        blockId: parts[2],
        details: parts[3],
      };
    case 'merge':
      return {
        action: 'merge',
        authorName: parts[1],
        details: parts[2],
      };
    case 'add-hashtag':
      return {
        action: 'hashtag',
        blockId: parts[1],
      };
    case 'emphasis':
      return {
        action: 'emphasis',
        details: parts[1],
      };
    default:
      return { action: 'unknown', details: message };
  }
}

/**
 * イベントオブジェクトからブロックIDをフォールバック抽出
 */
function extractBlockIdFromEvent(doc: LoroDoc, event?: LoroEventBatch): string | undefined {
  if (!event || !event.events) return undefined;
  for (const ev of event.events) {
    if (ev.path && ev.path.length >= 2 && ev.path[0] === 'stream') {
      const idx = typeof ev.path[1] === 'number' ? ev.path[1] : parseInt(String(ev.path[1]), 10);
      if (!isNaN(idx)) {
        try {
          const list = doc.getMovableList('stream');
          if (idx < list.length) {
            const map = list.get(idx);
            if (map && typeof (map as any).get === 'function') {
              const bId = (map as any).get('blockId');
              if (bId) return String(bId);
            }
          }
        } catch {}
      }
    }
  }
  return undefined;
}

/**
 * 1つの文書の取り消し・やり直しの履歴。
 * Loro の UndoManager に加えて、「次に取り消す・やり直す操作は何か」を表示するための
 * スタック（UndoStackItem）を自前で持つ。リモートからの同期操作は履歴に含めない。
 *
 * 以前はモジュール全体で1つだけの状態として持っていたが、文書ごとに作って破棄できるようにした。
 */
export class UndoHistory {
  private readonly manager: UndoManager;
  private readonly undoStack: UndoStackItem[] = [];
  private readonly redoStack: UndoStackItem[] = [];
  private lastPopped: { source: 'undo' | 'redo'; item: UndoStackItem } | null = null;

  constructor(doc: LoroDoc) {
    this.manager = new UndoManager(doc, {
      mergeInterval: 1000,
      maxUndoSteps: 100,
      excludeOriginPrefixes: ['sync-'],
      onPush: (isUndo, counterRange, event) => {
        const item = isUndo
          ? this.pushUndo(doc, counterRange, event)
          : this.pushRedo(counterRange);
        this.lastPopped = null;
        return { value: item as any, cursors: [] };
      },
      onPop: (isUndo, value) => {
        const stack = isUndo ? this.undoStack : this.redoStack;
        const popped = stack.pop();
        this.lastPopped = {
          source: isUndo ? 'undo' : 'redo',
          item: popped || (value?.value as unknown as UndoStackItem),
        };
      },
    });
  }

  /** Undoスタックへのpush */
  private pushUndo(doc: LoroDoc, counterRange: UndoStackItem['counterRange'], event?: LoroEventBatch): UndoStackItem {
    const now = Date.now();
    if (this.lastPopped && this.lastPopped.source === 'redo') {
      // redo操作によってUndoスタックに戻されたもの
      const item = { ...this.lastPopped.item, counterRange, timestamp: now };
      this.undoStack.push(item);
      return item;
    }

    // ユーザーによる新規ローカル操作（これによりredoスタックはクリアされる）
    this.redoStack.length = 0;

    const change = doc.getChangeAt({ peer: doc.peerIdStr, counter: counterRange.start });
    const commitMsg = change?.message || '';
    const parsed = parseCommitMessage(commitMsg);
    const blockId = parsed.blockId || extractBlockIdFromEvent(doc, event);

    const last = this.undoStack[this.undoStack.length - 1];
    const isMerge =
      last &&
      now - last.timestamp < 1000 &&
      last.counterRange.end === counterRange.start &&
      last.action === parsed.action &&
      last.blockId === blockId;

    if (isMerge) {
      last.counterRange.end = counterRange.end;
      last.timestamp = now;
      if (parsed.textSnippet) {
        last.textSnippet = parsed.textSnippet;
      }
      last.mergeCount++;
      return last;
    }

    const item: UndoStackItem = {
      counterRange,
      message: commitMsg,
      action: parsed.action,
      blockId,
      authorName: parsed.authorName,
      textSnippet: parsed.textSnippet,
      details: parsed.details,
      timestamp: now,
      mergeCount: 1,
    };
    this.undoStack.push(item);
    return item;
  }

  /** Redoスタックへのpush（undo操作によって積まれたもの） */
  private pushRedo(counterRange: UndoStackItem['counterRange']): UndoStackItem {
    const now = Date.now();
    const item: UndoStackItem = this.lastPopped && this.lastPopped.source === 'undo'
      ? { ...this.lastPopped.item, counterRange, timestamp: now }
      : { counterRange, message: '', action: 'unknown', timestamp: now, mergeCount: 1 };
    this.redoStack.push(item);
    return item;
  }

  canUndo(): boolean {
    return this.manager.canUndo();
  }

  canRedo(): boolean {
    return this.manager.canRedo();
  }

  /** 次に実行されるUndoの対象アイテム */
  nextUndoItem(): UndoStackItem | null {
    if (!this.manager.canUndo()) return null;
    return this.undoStack[this.undoStack.length - 1] || null;
  }

  /** 次に実行されるRedoの対象アイテム */
  nextRedoItem(): UndoStackItem | null {
    if (!this.manager.canRedo()) {
      this.redoStack.length = 0;
      return null;
    }
    return this.redoStack[this.redoStack.length - 1] || null;
  }

  undo(): { success: boolean; item: UndoStackItem | null } {
    const targetItem = this.nextUndoItem();
    const success = this.manager.undo();
    return { success, item: success ? targetItem : null };
  }

  redo(): { success: boolean; item: UndoStackItem | null } {
    const targetItem = this.nextRedoItem();
    const success = this.manager.redo();
    return { success, item: success ? targetItem : null };
  }

  /**
   * Ctrl+Z / Ctrl+Y（Ctrl+Shift+Z）で取り消し・やり直しをする。
   * isEnabled が false のとき（閲覧のみのルームなど）は文書を変えない。
   * 戻り値は解除する関数。
   */
  bindKeys(isEnabled: () => boolean = () => true): () => void {
    const handler = (e: KeyboardEvent) => {
      const isCtrlOrMeta = e.ctrlKey || e.metaKey;
      if (!isCtrlOrMeta) return;
      if (!isEnabled()) return;

      if (e.key === 'z' && !e.shiftKey) {
        e.preventDefault();
        this.undo();
      } else if (e.key === 'y' || (e.key === 'z' && e.shiftKey)) {
        e.preventDefault();
        this.redo();
      }
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }
}

export interface UndoRedoTargetInfo {
  action: UndoStackItem['action'];
  blockId?: string;
  nodeIndex?: number;
  domId?: string;
  panel: 'doc' | 'chat';
  locationLabel: string;
  actionLabel: string;
  snippet: string;
  fullDescription: string;
}

export function getActionLabel(action: UndoStackItem['action']): string {
  switch (action) {
    case 'edit': return 'テキスト編集';
    case 'chat': return 'チャット投稿';
    case 'doc': return '新しい行の追加';
    case 'delete': return '行の削除';
    case 'clear': return '行のクリア';
    case 'indent': return 'インデント変更';
    case 'format-style': return 'スタイル変更';
    case 'move': return '行の移動';
    case 'reaction': return 'リアクション変更';
    case 'merge': return '行の結合';
    case 'hashtag': return 'タグの追加';
    case 'emphasis': return '強調設定の変更';
    default: return '変更操作';
  }
}

/**
 * UndoStackItem と現在の nodes 一覧から、UI 表示およびハイライト用のターゲット情報を解決
 */
export function resolveTargetInfo(
  item: UndoStackItem | null,
  nodes: StreamNodeWithIndex[]
): UndoRedoTargetInfo | null {
  if (!item) return null;

  const found = item.blockId ? nodes.find(n => n.node.blockId === item.blockId || n.id === item.blockId) : undefined;

  let panel: 'doc' | 'chat' = 'doc';
  let nodeIndex: number | undefined = undefined;
  let domId: string | undefined = undefined;
  let locationLabel = 'ドキュメント';

  if (found) {
    nodeIndex = found.index;
    panel = found.node.type === 'chat' ? 'chat' : 'doc';
    domId = blockDomId(panel, found.index);
    locationLabel = panel === 'chat' ? 'チャット' : `行 ${found.index + 1}`;
  } else {
    if (item.action === 'chat') {
      panel = 'chat';
      locationLabel = 'チャット';
    } else {
      panel = 'doc';
      if (item.details && /^\d+$/.test(item.details)) {
        const idx = parseInt(item.details, 10);
        nodeIndex = idx;
        locationLabel = `行 ${idx + 1}`;
        domId = blockDomId('doc', idx);
      } else {
        locationLabel = 'ドキュメント';
      }
    }
  }

  const rawSnippet = (item.textSnippet || (found ? found.node.content : '') || '').replace(/\s+/g, ' ').trim();
  const shortSnippet = rawSnippet.length > 25 ? `${rawSnippet.slice(0, 25)}…` : rawSnippet;
  const actionLabel = getActionLabel(item.action);

  const fullDescription = shortSnippet
    ? `${locationLabel}「${shortSnippet}」の${actionLabel}`
    : `${locationLabel}の${actionLabel}`;

  return {
    action: item.action,
    blockId: item.blockId,
    nodeIndex,
    domId,
    panel,
    locationLabel,
    actionLabel,
    snippet: shortSnippet,
    fullDescription,
  };
}

