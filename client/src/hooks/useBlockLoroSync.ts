import { useCallback, type RefObject, type MutableRefObject } from 'react';
import type { AuthorInfo, StreamNode } from '../types';
import { LoroText, LoroMap, type LoroDoc } from 'loro-crdt';
import { updateDocContent, moveNodeByKeyboard, insertDocNodeAfter, deleteDocNode, EMPTY_AUTHOR, type EditBase } from '../loro/schema';
import { emitUserAction } from '../loro/user-action';
import { findDocScroller, keepInComfortZone } from '../utils/scrollFollow';
import { hintKeyboardReorder } from './useFlipReorder';
import { blockDomId } from '../utils/blockDom';

/** el の中の、先頭から offset 文字目にカーソルを置く（文字数が足りなければ末尾） */
function placeCaret(el: HTMLElement, offset: number) {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let remaining = offset;
  let node = walker.nextNode();
  while (node) {
    const len = node.textContent?.length ?? 0;
    if (remaining <= len) {
      range.setStart(node, remaining);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }
    remaining -= len;
    node = walker.nextNode();
  }
  range.selectNodeContents(el);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

interface UseBlockLoroSyncProps {
  doc: LoroDoc | null;
  index: number;
  node: StreamNode;
  loroText: LoroText | undefined;
  loroMap: LoroMap | undefined;
  currentAuthorInfo: AuthorInfo;
  defaultEmphasis: number | 'h1';
  isFirstInDoc?: boolean;
  isLastInDoc?: boolean;
  onAfterEdit: () => void;
  requestCautiousEditAsync: (actionLabel: string, afterState?: { content?: string; indent?: number; heading?: string | null; emphasis?: number; isDeleted?: boolean }) => Promise<boolean>;
  contentRef: RefObject<HTMLDivElement | null>;
  /** 編集を始めた時点の記録（ほかの人の同時編集と合わせて保存するため） */
  editBaseRef: MutableRefObject<EditBase | null>;
}

export function useBlockLoroSync({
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
}: UseBlockLoroSyncProps) {

  const saveContentAndHeadingOnBlur = useCallback(async () => {
    if (!doc || !contentRef.current) return;
    const newText = contentRef.current.textContent || '';
    const currentText = loroMap?.get('content')?.toString() || node.content || '';
    const base = editBaseRef.current;

    const isH1 = /^[#＃]/.test(newText);
    const currentHeading = (loroMap?.get('heading') as string | null) ?? (node.heading || null);
    const nextHeading = isH1 ? 'h1' : null;

    // 編集を始めた時点の記録があれば、それと比べて「自分が書き換えたか」を判断する。
    // 自分は何も変えておらず、ほかの人の変更が届いただけなら、保存しない
    // （以前は、画面に残っていた古い文で、ほかの人の変更を上書きしてしまっていた）。
    const textChanged = base ? newText !== base.text : newText !== currentText;
    const headingChanged = nextHeading !== currentHeading;

    if (textChanged || headingChanged) {
      const currentIndent = (loroMap?.get('indent') as number) || node.indent || 0;
      const nextIndent = nextHeading === 'h1' ? 0 : currentIndent;
      const actionLabel = headingChanged ? 'ブロックスタイルの変更' : 'テキストの編集';

      const ok = await requestCautiousEditAsync(actionLabel, {
        content: newText,
        heading: nextHeading,
        indent: nextIndent,
      });

      if (!ok) {
        if (contentRef.current) {
          contentRef.current.textContent = currentText;
        }
        return;
      }

      if (headingChanged && loroMap) {
        loroMap.set('heading', nextHeading);
        if (nextHeading === 'h1') {
          loroMap.set('indent', 0);
          loroMap.set('emphasis', 0);
        }
      }
      updateDocContent(doc, index, newText, currentAuthorInfo, base);
      onAfterEdit();
    }
  }, [doc, index, node, loroMap, onAfterEdit, currentAuthorInfo, contentRef, requestCautiousEditAsync, editBaseRef]);

  /**
   * Ctrl + ↑ / ↓ で行を動かす。押すたびに、となりの行（またはグループ）を1つ分飛び越える。
   * 動かしたあとは、動かした行の新しい位置にカーソルを戻し、続けて押せるようにする。
   * （以前は「1つ上/下の位置」にカーソルを戻していたため、グループを飛び越えると
   *   別の行にカーソルが移り、次の Ctrl + ↓ でその別の行が動いてしまっていた）
   */
  const moveByKeyboard = useCallback(async (direction: -1 | 1): Promise<void> => {
    if (!doc) return;
    // 行の中のどこにカーソルがあったかを覚えておき、動かしたあとも同じ場所に戻す
    const sel = window.getSelection();
    let caretOffset = 0;
    if (sel && sel.rangeCount > 0 && contentRef.current?.contains(sel.anchorNode)) {
      const r = sel.getRangeAt(0).cloneRange();
      r.selectNodeContents(contentRef.current);
      r.setEnd(sel.anchorNode!, sel.anchorOffset);
      caretOffset = r.toString().length;
    }

    hintKeyboardReorder(); // 行のすべり方を静かにする
    const newIndex = moveNodeByKeyboard(doc, index, direction, currentAuthorInfo);
    if (newIndex === null) return; // 端に着いた
    onAfterEdit();

    // 行の部品は並び替えても同じもの（key が blockId で変わらない）なので、
    // 番号で探し直さず、自分の入力欄にそのままカーソルを戻す。
    // ただし、画面の並び替え（React が部品を付け直す）が終わる前に戻すと、
    // 付け直しでまたカーソルが外れてしまう。並びが新しい位置になったことを確かめてから戻す。
    // （以前は 50ms 待ってから「新しい位置の番号」の行を探していたため、描き直しが遅れると
    //   カーソルが別の行に入ったり、外れたまま止まったりしていた）
    const content = contentRef.current;
    if (!content) return;
    await new Promise<void>((resolve) => {
      let frames = 0;
      const check = () => {
        const block = content.closest('.doc-block');
        if (!content.isConnected || block?.id === blockDomId('doc', newIndex) || ++frames > 30) {
          resolve();
          return;
        }
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    });
    if (!content.isConnected) return;

    // focus のときのブラウザのスクロール（行が少しでも見えていれば動かない）は止め、
    // 代わりに、行が画面の端に近づいたら、なめらかにスクロールして見やすい位置に保つ
    if (document.activeElement !== content) content.focus({ preventScroll: true });
    placeCaret(content, caretOffset);
    const block = content.closest('.doc-block') as HTMLElement | null;
    const scroller = findDocScroller(block);
    if (scroller && block) keepInComfortZone(scroller, block);
  }, [doc, index, onAfterEdit, currentAuthorInfo, contentRef]);

  const moveUp = useCallback(() => moveByKeyboard(-1), [moveByKeyboard]);
  const moveDown = useCallback(() => moveByKeyboard(1), [moveByKeyboard]);

  const adjustIndent = useCallback(async (direction: number) => {
    if (!doc || !loroMap) return;
    const currentIndent = (loroMap.get('indent') as number) || 0;
    const nextIndent = Math.max(0, Math.min(2, currentIndent + direction));
    const currentHeading = loroMap.get('heading') as string | null;
    const rawText = contentRef.current ? (contentRef.current.textContent || '') : (node.content || '');

    // H1ブロックをインデント変更した場合、H1を解除して先頭の # も除去する
    let nextHeading = currentHeading;
    let nextText = rawText;
    if (currentHeading === 'h1') {
      nextHeading = null;
      nextText = rawText.replace(/^[#＃][ 　]*/, '');
    }

    if (!(await requestCautiousEditAsync('インデントの変更', {
      indent: nextIndent,
      heading: nextHeading,
      content: nextText,
    }))) return;

    if (currentHeading === 'h1') {
      loroMap.set('heading', null);
    }

    if (nextText !== rawText) {
      updateDocContent(doc, index, nextText, currentAuthorInfo, editBaseRef.current);
      if (contentRef.current) {
        contentRef.current.textContent = nextText;
      }
    }

    loroMap.set('indent', nextIndent);

    const blockId = (loroMap.get('blockId') as string) || `blk-${index}`;
    doc.commit({ message: `indent:${currentAuthorInfo.displayName}:${blockId}:${nextIndent}` });
    emitUserAction({
      type: 'indent',
      targetId: blockId,
      before: { indent: currentIndent },
      after: { indent: nextIndent },
      actionDetails: `インデント変更: ${currentIndent} → ${nextIndent}`,
    });
    onAfterEdit();
  }, [doc, index, node.content, loroMap, onAfterEdit, requestCautiousEditAsync, currentAuthorInfo, contentRef]);

  const setBlockStyle = useCallback(async (
    style: 'h1' | 'normal' | 'fade',
    getSelectionRange: () => { start: number; end: number } | null,
    setCaretAt: (charPos: number) => void,
    setPendingCaretPos: (pos: number | null) => void,
  ) => {
    if (!doc || !loroMap) return;

    if (contentRef.current && document.activeElement !== contentRef.current) {
      contentRef.current.focus();
    }

    const savedRange = getSelectionRange();
    const rawText = contentRef.current ? (contentRef.current.textContent || '') : (node.content || '');
    const currentHeading = loroMap.get('heading') as string | null;
    const currentEmphasis = (loroMap.get('emphasis') as number) || 0;
    const currentStyle = currentHeading === 'h1' ? 'h1' : (currentEmphasis === -1 ? 'fade' : 'normal');

    if (currentStyle === style) {
      return;
    }

    // 変更後の状態を計算（モーダル許可前の DOM 変更は行わない）
    let nextText = rawText;
    let nextHeading: string | null = null;
    let nextEmphasis = 0;
    let nextIndent = (loroMap.get('indent') as number) || 0;
    let addedLen = 0;
    let removedLen = 0;

    if (style === 'h1') {
      const match = rawText.match(/^[#＃][ 　]*/);
      if (!match) {
        nextText = '# ' + rawText;
        addedLen = 2;
      } else {
        nextText = rawText;
      }
      nextHeading = 'h1';
      nextEmphasis = 0;
      nextIndent = 0;
    } else {
      const match = rawText.match(/^[#＃\s　]+/);
      if (match) {
        removedLen = match[0].length;
      }
      nextText = rawText.replace(/^[#＃\s　]+/g, '');
      nextHeading = null;
      nextEmphasis = style === 'fade' ? -1 : 0;
    }

    // モーダル確認（キャンセルされた場合はここで復元せずそのまま安全に終了）
    if (!(await requestCautiousEditAsync('ブロックスタイルの変更', {
      heading: nextHeading,
      emphasis: nextEmphasis,
      indent: nextIndent,
      content: nextText,
    }))) return;

    // 許可が降りてから DOM 及び Loro Doc を更新
    if (contentRef.current && contentRef.current.textContent !== nextText) {
      contentRef.current.textContent = nextText;
    }

    const currentDocText = loroMap.get('content')?.toString() || '';
    if (nextText !== currentDocText) {
      updateDocContent(doc, index, nextText, currentAuthorInfo, editBaseRef.current);
    }

    const beforeStyle = currentStyle;
    loroMap.set('heading', nextHeading);
    loroMap.set('emphasis', nextEmphasis);
    loroMap.set('indent', nextIndent);

    const blockId = (loroMap.get('blockId') as string) || `blk-${index}`;
    doc.commit({ message: `format-style:${currentAuthorInfo.displayName}:${blockId}:${style}` });

    const afterStyle = style === 'h1' ? 'heading' : (style === 'fade' ? 'fade' : 'normal');
    emitUserAction({
      type: 'format-block',
      targetId: blockId,
      before: { style: beforeStyle },
      after: { style: afterStyle },
      actionDetails: `ブロックスタイル変更: ${beforeStyle} → ${afterStyle}`,
    });

    onAfterEdit();

    let targetPos = savedRange ? savedRange.start : nextText.length;
    if (addedLen > 0) {
      targetPos += addedLen;
    } else if (removedLen > 0) {
      targetPos = Math.max(0, targetPos - removedLen);
    }

    setPendingCaretPos(targetPos);
    setCaretAt(targetPos);
    requestAnimationFrame(() => {
      setCaretAt(targetPos);
    });
    setTimeout(() => {
      setCaretAt(targetPos);
    }, 0);
  }, [doc, loroMap, index, node.content, onAfterEdit, requestCautiousEditAsync, currentAuthorInfo, contentRef]);

  return {
    saveContentAndHeadingOnBlur,
    moveUp,
    moveDown,
    adjustIndent,
    setBlockStyle,
  };
}
