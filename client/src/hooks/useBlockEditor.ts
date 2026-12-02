import { useRef, useCallback } from 'react';
import type { AuthorInfo, StreamNode } from '../types';
import { LoroText, LoroMap, type LoroDoc } from 'loro-crdt';
import type { EditBase } from '../loro/schema';
import { useEditHold } from './useEditHold';
import { useCautiousPermission } from './useCautiousPermission';
import { useBlockLoroSync } from './useBlockLoroSync';
import { useEditorKeystrokes } from './useEditorKeystrokes';

interface UseBlockEditorProps {
  doc: LoroDoc | null;
  index: number;
  node: StreamNode;
  loroText: LoroText | undefined;
  loroMap: LoroMap | undefined;
  currentAuthorInfo: AuthorInfo;
  defaultEmphasis: number | 'h1';
  isFirstInDoc?: boolean;
  isLastInDoc?: boolean;
  isCautiousMode?: boolean;
  onAfterEdit: () => void;
}

export function useBlockEditor({
  doc,
  index,
  node,
  loroText,
  loroMap,
  currentAuthorInfo,
  defaultEmphasis,
  isFirstInDoc,
  isLastInDoc,
  isCautiousMode,
  onAfterEdit,
}: UseBlockEditorProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  // 編集を始めた時点の記録（同時編集で、ほかの人の変更を消さずに合わせて保存するため）
  const editBaseRef = useRef<EditBase | null>(null);

  // 1. 関心の分離: 慎重モードパーミッション管理
  const {
    isCanceledRef,
    requestCautiousEditAsync: rawRequestCautiousEditAsync,
    resetPermission,
  } = useCautiousPermission({
    contentRef,
    isCautiousMode,
    node,
    currentAuthorInfo,
  });

  // 編集中をいつまで押さえておくか（慎重モードの確認中も、ほかの人には「編集中」と伝える）
  const editHold = useEditHold(node.blockId || '');
  const { holdWhileConfirming } = editHold;
  const requestCautiousEditAsync = useCallback(
    (actionLabel: string, afterState?: Parameters<typeof rawRequestCautiousEditAsync>[1]) =>
      holdWhileConfirming(() => rawRequestCautiousEditAsync(actionLabel, afterState)),
    [holdWhileConfirming, rawRequestCautiousEditAsync],
  );

  // 2. 関心の分離: Loro CRDT ドキュメント書き込み・同期
  const {
    saveContentAndHeadingOnBlur,
    moveUp,
    moveDown,
    adjustIndent,
    setBlockStyle: rawSetBlockStyle,
  } = useBlockLoroSync({
    doc,
    index,
    node,
    loroText,
    loroMap,
    currentAuthorInfo,
    defaultEmphasis,
    isFirstInDoc,
    isLastInDoc,
    onAfterEdit,
    requestCautiousEditAsync,
    contentRef,
    editBaseRef,
  });

  // 3. 関心の分離: キーボード入力・イベントハンドリング
  const {
    isDraggable,
    setIsDraggable,
    isFocused,
    setIsFocused,
    handleFocus,
    handleBlur,
    handleInput,
    handleKeyDown,
    getSelectionRange,
    setCaretAt,
    setPendingCaretPos,
  } = useEditorKeystrokes({
    doc,
    index,
    node,
    loroText,
    loroMap,
    currentAuthorInfo,
    defaultEmphasis,
    isFirstInDoc,
    isLastInDoc,
    onAfterEdit,
    requestCautiousEditAsync,
    saveContentAndHeadingOnBlur,
    moveUp,
    moveDown,
    contentRef,
    isCanceledRef,
    resetPermission,
    editBaseRef,
    editHold,
  });

  const setBlockStyle = useCallback(
    (style: 'h1' | 'normal' | 'fade') => {
      return rawSetBlockStyle(style, getSelectionRange, setCaretAt, setPendingCaretPos);
    },
    [rawSetBlockStyle, getSelectionRange, setCaretAt, setPendingCaretPos],
  );

  return {
    contentRef,
    editBaseRef,
    isDraggable,
    setIsDraggable,
    isFocused,
    setIsFocused,
    handleFocus,
    handleBlur,
    handleInput,
    handleKeyDown,
    adjustIndent,
    setBlockStyle,
    requestCautiousEdit: requestCautiousEditAsync,
  };
}
