import React, { createContext, useContext, useState, useRef, useCallback } from 'react';
import { emitUserAction } from '../loro/user-action';

export interface BlockStatePreview {
  content: string;
  indent?: number;
  heading?: string | null;
  emphasis?: number;
  isDeleted?: boolean;
}

export interface CautiousConfirmOptions {
  actionLabel: string;
  authorName?: string;
  ownerName?: string; // 後方互換性のため維持
  beforeBlock?: BlockStatePreview;
  afterBlock?: BlockStatePreview;
  contentPreview?: string;
  /** 操作ログ（cautious-confirm）に付ける、対象の行の情報 */
  logTarget?: {
    targetId: string;
    targetAuthor: string | null;
    targetSource: 'chat' | 'doc' | null;
  };
}

/** 確認ダイアログをどう閉じたか */
type ResponseVia = 'confirm-button' | 'cancel-button' | 'overlay';

type ConfirmResolver = (value: boolean) => void;

/** 編集前後のテキストを「共通の先頭 / 消えた部分 / 増えた部分 / 共通の末尾」に分けたもの */
interface TextDiff {
  prefix: string;
  removed: string;
  added: string;
  suffix: string;
}

/**
 * 先頭と末尾で一致する部分を除き、残った真ん中を「変わった部分」とみなす。
 * 1か所だけ書き換える普段の編集なら、これで十分に変更箇所を示せる。
 * Array.from で1文字ずつ（絵文字などのサロゲートペアも1文字として）比べる。
 */
const computeTextDiff = (before: string, after: string): TextDiff | null => {
  if (before === after) return null;
  const a = Array.from(before);
  const b = Array.from(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  return {
    prefix: a.slice(0, start).join(''),
    removed: a.slice(start, endA).join(''),
    added: b.slice(start, endB).join(''),
    suffix: a.slice(endA).join(''),
  };
};

interface CautiousConfirmContextType {
  confirmCautiousEdit: (options: CautiousConfirmOptions) => Promise<boolean>;
  isModalOpen: boolean;
}

const CautiousConfirmContext = createContext<CautiousConfirmContextType>({
  confirmCautiousEdit: () => Promise.resolve(true),
  isModalOpen: false,
});

export const useCautiousConfirm = () => useContext(CautiousConfirmContext);

interface CautiousConfirmProviderProps {
  children: React.ReactNode;
}

export const CautiousConfirmProvider: React.FC<CautiousConfirmProviderProps> = ({ children }) => {
  const [modalState, setModalState] = useState<{
    isOpen: boolean;
    options: CautiousConfirmOptions | null;
  }>({
    isOpen: false,
    options: null,
  });

  const resolverRef = useRef<ConfirmResolver | null>(null);
  const isPendingRef = useRef<boolean>(false);
  /** ダイアログを開いた時刻（答えるまでの時間をログに残すため） */
  const openedAtRef = useRef<number>(0);

  const confirmCautiousEdit = useCallback((options: CautiousConfirmOptions): Promise<boolean> => {
    // 多重呼び出し防止: 既にモーダルが開いている場合は、新しいリクエストを即座にキャンセル(false)とする
    if (isPendingRef.current) {
      return Promise.resolve(false);
    }

    isPendingRef.current = true;
    openedAtRef.current = Date.now();
    setModalState({ isOpen: true, options });

    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve;
    });
  }, []);

  const handleResponse = (value: boolean, via: ResponseVia) => {
    // 参加者が答えた結果を記録する（続行＝変更を反映する／やめる＝キャンセル・外側のクリック）
    const options = modalState.options;
    if (options) {
      emitUserAction({
        type: 'cautious-confirm',
        ...(options.logTarget ?? {}),
        before: {
          actionLabel: options.actionLabel,
          content: options.beforeBlock?.content ?? null,
        },
        after: {
          result: value ? 'continue' : 'cancel',
          via,
          durationMs: Math.max(0, Date.now() - openedAtRef.current),
        },
        contentPreview: (options.beforeBlock?.content ?? options.contentPreview ?? '').substring(0, 100),
        actionDetails: `慎重モードの確認：${value ? '変更を反映する' : 'キャンセル'}（${options.actionLabel}）`,
      });
    }
    setModalState({ isOpen: false, options: null });
    isPendingRef.current = false;

    if (resolverRef.current) {
      const resolve = resolverRef.current;
      resolverRef.current = null;

      // フォーカス復帰などのレンダリング待ちを確実にするため、マイクロタスク後に resolve
      requestAnimationFrame(() => {
        setTimeout(() => {
          resolve(value);
        }, 0);
      });
    }
  };

  const renderBlockCard = (
    block: BlockStatePreview,
    type: 'before' | 'after',
    diff?: TextDiff | null
  ) => {
    const indent = block.indent || 0;
    const isH1 = block.heading === 'h1';
    const isFade = block.emphasis === -1;
    const displayText: React.ReactNode = !block.content
      ? '(空のブロック)'
      : diff
        ? (
          <>
            {diff.prefix}
            <span className={`cautious-diff-mark cautious-diff-mark--${type === 'before' ? 'removed' : 'added'}`}>
              {type === 'before' ? diff.removed : diff.added}
            </span>
            {diff.suffix}
          </>
        )
        : block.content;

    return (
      <div className={`cautious-block-preview-box cautious-block-preview-box--${type}`}>
        <div
          className={`cautious-block-preview-row ${block.isDeleted ? 'cautious-block-preview-row--deleted' : ''}`}
          style={{ marginLeft: `${indent * 24}px` }}
        >
          <div className="cautious-block-preview-mark">
            {indent === 1 ? (
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 1.5l4 3.5-4 3.5" />
              </svg>
            ) : indent >= 2 ? (
              <svg width="16" height="10" viewBox="0 0 16 10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 1.5l4 3.5-4 3.5 M9 1.5l4 3.5-4 3.5" />
              </svg>
            ) : (
              <span className="cautious-block-preview-circle" />
            )}
          </div>
          <div
            className={`cautious-block-preview-text ${isH1 ? 'cautious-block-preview-text--h1' : isFade ? 'cautious-block-preview-text--fade' : ''}`}
          >
            {displayText}
          </div>
        </div>
      </div>
    );
  };

  const authorDisplayName = modalState.options?.authorName || modalState.options?.ownerName || '';

  // テキストが変わったときだけ、変更部分に印を付ける（削除・字下げだけの変更では付けない）
  const before = modalState.options?.beforeBlock;
  const after = modalState.options?.afterBlock;
  const textDiff =
    before && after && !after.isDeleted && before.content && after.content
      ? computeTextDiff(before.content, after.content)
      : null;

  return (
    <CautiousConfirmContext.Provider
      value={{
        confirmCautiousEdit,
        isModalOpen: modalState.isOpen,
      }}
    >
      {children}
      {modalState.isOpen && modalState.options && (
        <div className="cautious-confirm-overlay" onClick={() => handleResponse(false, 'overlay')}>
          <div
            className="cautious-confirm-modal"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
          >
            <div className="cautious-confirm-header">
              <h3 className="cautious-confirm-header__title">
                {/* ツールバーの「慎重モード」スイッチと同じ若葉アイコン */}
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" className="cautious-confirm-header__icon">
                  <defs>
                    <linearGradient id="cautiousModalLeaf" x1="0%" y1="0%" x2="100%" y2="100%">
                      <stop offset="0%" stopColor="#b8f05a" />
                      <stop offset="100%" stopColor="#7ccf3d" />
                    </linearGradient>
                  </defs>
                  <path d="M12 11 C11 6.5 7 5.2 3.5 6.2 C4.2 10.8 7.8 13 12 11Z" fill="url(#cautiousModalLeaf)" />
                  <path d="M12 11 C13 7.5 16.8 7.2 20.5 8.6 C19.8 12.2 16.5 13.4 12 11Z" fill="url(#cautiousModalLeaf)" />
                  <path d="M12 11V20" stroke="#78c63a" strokeWidth="2.2" strokeLinecap="round" />
                </svg>
                慎重モードの確認
              </h3>
            </div>
            <div className="cautious-confirm-body">
              <p className="cautious-confirm-description">
                慎重モードがオンなので、他の人が書いた行を変更する前に確認しています。この変更内容は、<strong>全てのユーザーの画面に反映されます</strong>。
              </p>

              <div className="cautious-confirm-fields">
                <div className="cautious-confirm-field-row">
                  <span className="cautious-confirm-label">共有メンバー：</span>
                  <span className="cautious-confirm-value">{authorDisplayName}</span>
                </div>
                <div className="cautious-confirm-field-row">
                  <span className="cautious-confirm-label">変更の種類：</span>
                  <span className="cautious-confirm-value">{modalState.options.actionLabel}</span>
                </div>
              </div>

              {/* 対象のブロックの編集前後 */}
              {modalState.options.beforeBlock ? (
                <div className="cautious-confirm-diff-section">
                  <div className="cautious-confirm-diff-container">
                    {renderBlockCard(modalState.options.beforeBlock, 'before', textDiff)}
                    {modalState.options.afterBlock && (
                      <>
                        <div className="cautious-confirm-diff-arrow">↓</div>
                        {renderBlockCard(modalState.options.afterBlock, 'after', textDiff)}
                      </>
                    )}
                  </div>
                </div>
              ) : modalState.options.contentPreview ? (
                <div className="cautious-confirm-preview">
                  {modalState.options.contentPreview}
                </div>
              ) : null}
            </div>
            <div className="cautious-confirm-actions">
              <button
                type="button"
                className="cautious-confirm-btn cautious-confirm-btn--cancel"
                onClick={() => handleResponse(false, 'cancel-button')}
              >
                キャンセル
              </button>
              <button
                type="button"
                className="cautious-confirm-btn cautious-confirm-btn--confirm"
                onClick={() => handleResponse(true, 'confirm-button')}
                autoFocus
              >
                変更を反映する
              </button>
            </div>
          </div>
        </div>
      )}
    </CautiousConfirmContext.Provider>
  );
};
