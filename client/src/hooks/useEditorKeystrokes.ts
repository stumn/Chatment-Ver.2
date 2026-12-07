import { useState, useRef, useCallback, useEffect, type RefObject, type MutableRefObject } from 'react';
import type { AuthorInfo, StreamNode } from '../types';
import { LoroText, LoroMap, type LoroDoc } from 'loro-crdt';
import { updateDocContent, insertDocNodeAfter, ensureTrailingBlanksBelow, deleteDocNode, EMPTY_AUTHOR, captureEditBase, targetInfoOf, getStream, type EditBase } from '../loro/schema';
import { requestEditBegin, notifyEditActive } from '../loro/sync-client';
import { emitUserAction } from '../loro/user-action';
import { showEditNotice } from '../utils/editNotice';
import { freezeAbove, unfreeze } from '../utils/editingFreeze';
import type { useEditHold } from './useEditHold';
import { isSameAuthor } from '../utils/authorMatch';
import { blockDomId } from '../utils/blockDom';

interface UseEditorKeystrokesProps {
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
  saveContentAndHeadingOnBlur: () => Promise<void> | void;
  /** Ctrl + ↑ / ↓。カーソルを戻し終えたら完了する */
  moveUp: () => Promise<void> | void;
  moveDown: () => Promise<void> | void;
  contentRef: RefObject<HTMLDivElement | null>;
  isCanceledRef: React.MutableRefObject<boolean>;
  resetPermission: () => void;
  /** 編集を始めた時点の記録（ほかの人の同時編集と合わせて保存するため） */
  editBaseRef: MutableRefObject<EditBase | null>;
  /** 編集中をいつまで押さえておくか（入力中・保存中・慎重モードの確認中） */
  editHold: ReturnType<typeof useEditHold>;
}

export function useEditorKeystrokes({
  doc,
  index,
  node,
  loroText,
  loroMap,
  currentAuthorInfo,
  defaultEmphasis,
  isFirstInDoc,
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
}: UseEditorKeystrokesProps) {
  const { acquire: acquireEditHold, release: releaseEditHold, confirmingRef } = editHold;
  // 入力欄に入っている分の「編集中」を押さえているか
  const focusHoldRef = useRef(false);
  const [isDraggable, setIsDraggable] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  // 確認画面から戻ってこなかったかを後で確かめるときに使う（最新の値を読むため ref にも持つ）
  const isFocusedRef = useRef(false);
  isFocusedRef.current = isFocused;
  const isApplyingHashtagRef = useRef(false);
  const pendingCaretPosRef = useRef<number | null>(null);
  // 入力欄に入るたびに増やす番号。サーバーの返事が届いたときに、まだ同じ編集の途中かを確かめる
  const focusSessionRef = useRef(0);
  // Ctrl + ↑ / ↓ で行を動かしている最中か。
  // 動かすと画面の部品が付け直されてカーソルが一瞬外れるが、編集はまだ続いている
  const movingRef = useRef(false);
  const blockId = node.blockId || '';

  const isChat = node.type === 'chat';
  const blockIndent = node.indent || 0;
  const blockHeading = node.heading ?? (/^[#＃]/.test(node.content) ? 'h1' : null);

  const setPendingCaretPos = useCallback((pos: number | null) => {
    pendingCaretPosRef.current = pos;
  }, []);

  /**
   * 正確なキャレット位置を取得する（URLリンクなどの子ノードがある場合でも正確）
   */
  const getSelectionRange = useCallback(() => {
    try {
      if (!contentRef.current) return null;
      const docObj = contentRef.current.ownerDocument;
      const win = docObj.defaultView;
      if (!win) return null;
      const sel = win.getSelection();
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);

        if (!contentRef.current.contains(range.commonAncestorContainer)) {
          return null;
        }

        const preCaretRange = range.cloneRange();
        preCaretRange.selectNodeContents(contentRef.current);
        preCaretRange.setEnd(range.startContainer, range.startOffset);
        const start = preCaretRange.toString().length;
        const end = start + range.toString().length;
        return { start, end };
      }
    } catch (e) {
      console.error('Failed to get selection range:', e);
    }
    return null;
  }, [contentRef]);

  /**
   * キャレットを指定文字位置に設定する
   */
  const setCaretAt = useCallback((charPos: number) => {
    if (!contentRef.current) return;
    const el = contentRef.current;
    const sel = window.getSelection();
    if (!sel) return;

    let currentPos = 0;
    let found = false;

    const traverse = (n: Node): boolean => {
      if (n.nodeType === Node.TEXT_NODE) {
        const len = n.textContent?.length || 0;
        if (currentPos + len >= charPos) {
          const range = document.createRange();
          range.setStart(n, charPos - currentPos);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
          found = true;
          return true;
        }
        currentPos += len;
      } else {
        for (const child of Array.from(n.childNodes)) {
          if (traverse(child)) return true;
        }
      }
      return false;
    };

    traverse(el);

    if (!found) {
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }, [contentRef]);

  /**
   * 画面で offset 行先（上はマイナス）の行へカーソルを移す。
   * 行の番号ではなく画面の並びで探す。書いている間は上の並びを止めているので（DocPanel）、
   * 画面の並びと行の番号の並びが違うことがあるため。
   */
  const focusNextBlock = useCallback((offset: number) => {
    let nextBlock: Element | null = contentRef.current?.closest('[data-block-id]') ?? null;
    for (let step = 0; nextBlock && step < Math.abs(offset); step++) {
      do {
        nextBlock = offset < 0 ? nextBlock.previousElementSibling : nextBlock.nextElementSibling;
      } while (nextBlock && !(nextBlock as HTMLElement).dataset.blockId);
    }
    if (!nextBlock) nextBlock = document.getElementById(blockDomId('doc', index + offset));
    const nextContent = nextBlock?.querySelector('.doc-block__content') as HTMLElement;
    if (nextContent) {
      nextContent.focus();
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(nextContent);
      if (offset < 0) {
        range.collapse(false); // end of line
      } else {
        range.collapse(true); // start of line
      }
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
  }, [index, contentRef]);

  /**
   * ケース1：空の行をほかの人が編集中だった。
   * すぐ下に新しい行を作って、そちらに書き込んでもらう（書きかけの文字があれば一緒に移す）。
   */
  const redirectToNewBlockBelow = useCallback(() => {
    if (!doc) return;
    const typed = contentRef.current?.textContent || '';
    if (contentRef.current) contentRef.current.textContent = '';
    // この行には何も書かなかったことにする（入力欄から離れたときに保存されないように）
    editBaseRef.current = captureEditBase(doc, index);

    const nextEmphasis = defaultEmphasis === 'h1' ? 0 : (defaultEmphasis as number);
    const hasTyped = typed.replace(/[\s　]+/g, '').length > 0;
    insertDocNodeAfter(doc, index, typed, hasTyped ? currentAuthorInfo : EMPTY_AUTHOR, nextEmphasis, node.indent || 0);
    onAfterEdit();

    setTimeout(() => {
      const nextContent = document
        .getElementById(blockDomId('doc', index + 1))
        ?.querySelector('.doc-block__content') as HTMLElement | null;
      // 通知は、これから書き込む新しい行のすぐ上に出す
      showEditNotice(
        '上の行はほかの人が書き込み中です。代わりに、この新しい行に書き込めます。',
        nextContent,
      );
      if (!nextContent) return;
      nextContent.focus();
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(nextContent);
      range.collapse(false); // 移した文字の後ろにカーソルを置く
      sel?.removeAllRanges();
      sel?.addRange(range);
    }, 50);
  }, [doc, index, defaultEmphasis, currentAuthorInfo, node.indent, onAfterEdit, contentRef, editBaseRef]);

  const handleFocus = useCallback(() => {
    const wasFocused = isFocused;
    setIsFocused(true);
    // 入力欄に戻ってきたら、前回のキャンセルの記録は消す。
    // （以前は一度キャンセルすると記録が残り続け、その行では離れても保存されなくなっていた）
    isCanceledRef.current = false;

    if (!wasFocused && !focusHoldRef.current) {
      focusHoldRef.current = true;
      acquireEditHold();
    }

    if (!wasFocused && doc) {
      // 編集を始めた時点を記録する（保存のときに、ほかの人の変更と合わせるため）。
      // 慎重モードの確認画面から戻ってきただけのときは、編集が続いている扱い（wasFocused が true）
      // なので、ここには来ない。
      editBaseRef.current = captureEditBase(doc, index);

      // 書いている間は、この行より上の並びを画面上で止める（上に行が入っても消えても、この行が動かないように）。
      // 確定（入力欄から離れる・Enter で次の行へ移る）したら、本当の並びに戻る
      if (blockId) {
        const stream = getStream(doc);
        const aboveIds: string[] = [];
        for (let i = 0; i < index && i < stream.length; i++) {
          const m = stream.get(i) as LoroMap | undefined;
          aboveIds.push((m?.get('blockId') as string) || '');
        }
        freezeAbove({ id: blockId, aboveIds });
      }

      // ほかの人がこの行を編集中か、本人だけがサーバーに問い合わせる（周りには伝わらない）
      if (blockId) {
        const session = ++focusSessionRef.current;
        const wasEmpty = (loroText?.toString() ?? node.content ?? '').replace(/[\s　]+/g, '').length === 0;
        requestEditBegin(blockId).then((occupied) => {
          if (!occupied) return;
          // 返事が届く前にこの行から離れていたら、何もしない
          if (session !== focusSessionRef.current || document.activeElement !== contentRef.current) return;
          if (wasEmpty) {
            redirectToNewBlockBelow();
          } else {
            // ケース2：すでに文章がある行をほかの人が編集中。本人にだけ知らせ、そのまま編集できる
            showEditNotice(
              'ほかの人がこの行を編集中です。そのまま書き換えられますが、ほかの人の変更と混ざることがあります。',
              contentRef.current,
            );
          }
        });
      }
    }

    if (!wasFocused && blockHeading === 'h1') {
      const range = getSelectionRange();
      if (range !== null) {
        const match = (node.content || '').match(/^[#＃][ 　]*/);
        const prefixLen = match ? match[0].length : 2;
        requestAnimationFrame(() => {
          setCaretAt(range.start + prefixLen);
        });
      }
    }
  }, [isFocused, blockHeading, node.content, getSelectionRange, setCaretAt, doc, index, blockId, loroText, contentRef, editBaseRef, redirectToNewBlockBelow, acquireEditHold, isCanceledRef]);

  /** 入力欄から本当に離れたときの処理（保存し、終わったら「編集を終えた」と伝える） */
  const finishEditing = useCallback(() => {
    setIsFocused(false);
    focusSessionRef.current++;

    // 「編集を終えた」とサーバーに伝えるのは、保存（慎重モードの確認を含む）が終わってから。
    // 確認中にほかの人がこの行を開いても、「ほかの人が編集中です」と伝わるようにするため。
    acquireEditHold();
    if (focusHoldRef.current) {
      focusHoldRef.current = false;
      releaseEditHold();
    }
    resetPermission();
    // 止めていた上の並びは、保存が終わってから本当の並びに戻す
    const releaseFreeze = () => { if (blockId) unfreeze(blockId); };
    if (isCanceledRef.current) {
      releaseEditHold();
      releaseFreeze();
      return;
    }
    Promise.resolve(saveContentAndHeadingOnBlur()).finally(() => {
      releaseEditHold();
      releaseFreeze();
    });
  }, [resetPermission, saveContentAndHeadingOnBlur, isCanceledRef, acquireEditHold, releaseEditHold, blockId]);

  /**
   * 確認画面が閉じたあと、入力欄にカーソルが戻ってきたかを確かめる。
   * 戻ってこなかったとき（行が別の理由で使えなくなった等）だけ、離れたときの処理をする。
   */
  const checkReturnFromConfirm = useCallback(() => {
    if (confirmingRef.current > 0) {
      setTimeout(checkReturnFromConfirm, 200);
      return;
    }
    setTimeout(() => {
      if (isFocusedRef.current && document.activeElement !== contentRef.current) {
        finishEditing();
      }
    }, 500);
  }, [confirmingRef, contentRef, finishEditing]);

  /**
   * Ctrl + ↑ / ↓ で行を動かす。動かしている間はカーソルが外れても「離れた」扱いにしない。
   * 動かし終えてもカーソルが戻っていなければ（行が消えた等）、ふつうに離れたときの処理をする。
   */
  const runMove = useCallback((move: () => Promise<void> | void) => {
    if (movingRef.current) return; // 前の移動がまだ終わっていない（カーソルを戻す前）
    movingRef.current = true;
    Promise.resolve()
      .then(move)
      .catch((err) => console.error('[move] 行の移動に失敗しました', err))
      .finally(() => {
        movingRef.current = false;
        if (isFocusedRef.current && document.activeElement !== contentRef.current) {
          finishEditing();
        }
      });
  }, [contentRef, finishEditing]);

  const handleBlur = useCallback(() => {
    // Ctrl + ↑ / ↓ で行を動かしたために、カーソルが一瞬外れただけなら、編集はまだ続いている。
    // ここで保存すると、並び替えの途中の「行の番号」で保存先を決めてしまい、別の行に書き込むおそれがある。
    // 動かし終えたらカーソルが戻ってくるので、何もしない（戻らなかったときは runMove が後始末する）
    if (movingRef.current) return;
    // Tab・Enter などのキー操作で慎重モードの確認画面が開き、そちらにカーソルを取られただけなら、
    // 編集はまだ続いている。保存も「編集を終えた」の連絡もせず、画面もそのままにする。
    // （以前はここで保存しようとして2つ目の確認画面がキャンセル扱いになり、
    //   保存前の入力が画面から消えていた。確認後はカーソルが入力欄に戻ってくる）
    if (confirmingRef.current > 0) {
      setTimeout(checkReturnFromConfirm, 200);
      return;
    }
    finishEditing();
  }, [confirmingRef, checkReturnFromConfirm, finishEditing]);

  const handleInput = useCallback(() => {
    if (!doc) return;
    // 編集を続けていることを伝える（15秒に1回まで）。1分間操作がなければ編集中は解除される
    if (blockId) notifyEditActive(blockId);

    // 末尾の空の行に書き始めたら、その下に空の行を補う（いつも決まった行数の余白を残す）
    const currentText = contentRef.current?.textContent || '';
    if (currentText.length > 0 && ensureTrailingBlanksBelow(doc, index)) {
      onAfterEdit();
    }
  }, [doc, index, onAfterEdit, contentRef, blockId]);

  const handleKeyDown = useCallback(async (e: React.KeyboardEvent) => {
    if (blockId) notifyEditActive(blockId);
    const textContent = contentRef.current?.textContent || '';
    const srCheck = getSelectionRange();
    const isAtStart = srCheck
      ? (srCheck.start === 0 && srCheck.end === 0) || textContent.replace(/[\s　]+/g, '').length === 0
      : textContent.replace(/[\s　]+/g, '').length === 0;

    // Tab キーの処理
    if (e.key === 'Tab') {
      if (isAtStart) {
        e.preventDefault();
        if (blockHeading === 'h1' || (loroMap && loroMap.get('heading') === 'h1')) return;
        if (!(await requestCautiousEditAsync('インデントの変更'))) return;
        if (doc && loroMap) {
          const currentIndent = (loroMap.get('indent') as number) || 0;
          const nextIndent = e.shiftKey ? Math.max(0, currentIndent - 1) : Math.min(2, currentIndent + 1);
          loroMap.set('indent', nextIndent);

          const currentHeading = loroMap.get('heading') as string | null;
          if (currentHeading === 'h1') {
            loroMap.set('heading', null);
          }

          const blockId = (loroMap.get('blockId') as string) || `blk-${index}`;
          doc.commit({ message: `indent:${currentAuthorInfo.displayName}:${blockId}:${nextIndent}` });
          emitUserAction({
            type: 'indent',
            targetId: blockId,
            ...targetInfoOf(loroMap),
            before: { indent: currentIndent },
            after: { indent: nextIndent },
            actionDetails: `インデント変更: ${currentIndent} → ${nextIndent}`,
          });
          onAfterEdit();

          setTimeout(() => {
            if (contentRef.current && doc) {
              const text = contentRef.current.textContent || '';
              const cleanedText = text.replace(/^[\s　\t]+/g, '');
              if (text !== cleanedText) {
                contentRef.current.textContent = cleanedText;
                updateDocContent(doc, index, cleanedText, currentAuthorInfo, editBaseRef.current);
              }
            }
          }, 20);
        }
        return;
      }
    }

    // Space キーの処理
    if ((e.key === ' ' || e.key === '　' || e.code === 'Space') && !e.shiftKey) {
      if (isAtStart) {
        e.preventDefault();
        if (blockHeading === 'h1' || (loroMap && loroMap.get('heading') === 'h1')) return;
        if (!(await requestCautiousEditAsync('インデントの変更'))) return;
        if (doc && loroMap) {
          const currentIndent = (loroMap.get('indent') as number) || 0;
          const nextIndent = Math.min(2, currentIndent + 1);
          loroMap.set('indent', nextIndent);

          const currentHeading = loroMap.get('heading') as string | null;
          if (currentHeading === 'h1') {
            loroMap.set('heading', null);
          }

          const blockId = (loroMap.get('blockId') as string) || `blk-${index}`;
          doc.commit({ message: `indent:${currentAuthorInfo.displayName}:${blockId}:${nextIndent}` });
          emitUserAction({
            type: 'indent',
            targetId: blockId,
            ...targetInfoOf(loroMap),
            before: { indent: currentIndent },
            after: { indent: nextIndent },
            actionDetails: `インデント変更: ${currentIndent} → ${nextIndent}`,
          });
          onAfterEdit();

          setTimeout(() => {
            if (contentRef.current && doc) {
              const text = contentRef.current.textContent || '';
              const cleanedText = text.replace(/^[\s　\t]+/g, '');
              if (text !== cleanedText) {
                contentRef.current.textContent = cleanedText;
                updateDocContent(doc, index, cleanedText, currentAuthorInfo, editBaseRef.current);
              }
            }
          }, 20);
        }
        return;
      }
    }

    // Backspace キーの処理
    if (e.key === 'Backspace' && !e.shiftKey) {
      const currentIndent = (loroMap?.get('indent') as number) || 0;
      const currentHeading = loroMap?.get('heading') as string | null;

      if (doc && loroMap && currentHeading === 'h1') {
        const srCheck2 = getSelectionRange();
        if (srCheck2 && srCheck2.start <= 2) {
          e.preventDefault();
          if (!(await requestCautiousEditAsync('スタイルの変更'))) return;

          loroMap.set('heading', null);

          const cleanedText = textContent.replace(/^[#＃]\s*/, '');
          updateDocContent(doc, index, cleanedText, currentAuthorInfo, editBaseRef.current);
          if (contentRef.current) {
            contentRef.current.textContent = cleanedText;
          }

          const blockId = (loroMap.get('blockId') as string) || `blk-${index}`;
          doc.commit({ message: `format-style:${currentAuthorInfo.displayName}:${blockId}:normal` });
          onAfterEdit();

          setTimeout(() => {
            setCaretAt(0);
          }, 10);
          return;
        }
      }

      if (isAtStart) {
        if (currentIndent > 0) {
          e.preventDefault();
          if (!(await requestCautiousEditAsync('インデントの変更'))) return;
          if (doc && loroMap) {
            loroMap.set('indent', currentIndent - 1);

            const currentHeading2 = loroMap.get('heading') as string | null;
            if (currentHeading2 === 'h1') {
              loroMap.set('heading', null);
            }

            const blockId = (loroMap.get('blockId') as string) || `blk-${index}`;
            doc.commit({ message: `indent:${currentAuthorInfo.displayName}:${blockId}:${currentIndent - 1}` });
            emitUserAction({
              type: 'indent',
              targetId: blockId,
              ...targetInfoOf(loroMap),
              before: { indent: currentIndent },
              after: { indent: currentIndent - 1 },
              actionDetails: `インデント変更: ${currentIndent} → ${currentIndent - 1}`,
            });
            onAfterEdit();
          }
          return;
        }

        if (textContent === '') {
          e.preventDefault();
          if (!(await requestCautiousEditAsync('ブロックの削除'))) return;
          focusNextBlock(-1);
          if (doc) {
            deleteDocNode(doc, index, currentAuthorInfo);
            onAfterEdit();
          }
          return;
        }

        if (!isFirstInDoc && doc) {
          e.preventDefault();
          if (!(await requestCautiousEditAsync('ブロックのマージ'))) return;

          const stream = doc.getMovableList('stream');
          const prevMap = stream.get(index - 1) as LoroMap;
          if (!prevMap) return;

          const prevLoroText = prevMap.get('content') as LoroText;
          const prevTextLen = prevLoroText ? prevLoroText.length : 0;
          const prevText = prevLoroText ? prevLoroText.toString() : '';

          if (textContent.length > 0 && prevLoroText) {
            prevLoroText.insert(prevTextLen, textContent);
          }

          stream.delete(index, 1);
          doc.commit({ message: `merge:${currentAuthorInfo.displayName}:${index}` });
          emitUserAction({
            type: 'merge',
            before: { prevText, currentText: textContent },
            after: { mergedText: prevText + textContent },
            actionDetails: `ブロックをマージ`,
          });
          onAfterEdit();

          setTimeout(() => {
            const prevBlock = document.getElementById(blockDomId('doc', index - 1));
            const prevContent = prevBlock?.querySelector('.doc-block__content') as HTMLElement;
            if (prevContent) {
              prevContent.focus();
              setCaretAt(prevTextLen);
            }
          }, 50);
          return;
        }
      }
    }

    // Ctrl + Enter での手動確定処理
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      await saveContentAndHeadingOnBlur();
      return;
    }

    // Enter キーの処理（ブロックの分割 or 行追加）
    if (e.key === 'Enter' && !e.shiftKey) {
      if ((e.nativeEvent as any).isComposing) {
        return;
      }
      e.preventDefault();

      const selRange = getSelectionRange();
      const newText = contentRef.current?.textContent || '';
      const sCaretPos = selRange ? selRange.start : newText.length;
      const isAtEnd = sCaretPos >= newText.length;

      // ブロック途中の場合のみ「ブロックの分割」の確認ダイアログを表示（文末の場合は対象外としてそのまま行追加）
      if (!isAtEnd) {
        const textBefore = newText.substring(0, sCaretPos);
        const textAfter = newText.substring(sCaretPos);
        const isH1 = /^[#＃]/.test(textBefore);
        if (!(await requestCautiousEditAsync('ブロックの分割', {
          content: `${textBefore}\n↓\n${textAfter}`,
          heading: isH1 ? 'h1' : null,
        }))) {
          return;
        }
      } else {
        // 行末での Enter でも、文を書き換えていれば保存前に確認する。
        // （以前は行末だと確認なしで保存され、慎重モードが働いていなかった）
        const baseText = editBaseRef.current?.text ?? loroText?.toString() ?? node.content ?? '';
        if (newText !== baseText) {
          if (!(await requestCautiousEditAsync('テキストの編集', {
            content: newText,
            heading: /^[#＃]/.test(newText) ? 'h1' : null,
          }))) {
            // キャンセル：保存せず、行も増やさない。書いた文は画面に残し、続けて編集できる
            return;
          }
        }
      }

      let isH1 = false;
      if (/^[#＃]/.test(newText)) {
        isH1 = true;
      }
      let currentIndent = (loroMap?.get('indent') as number) || 0;
      if (loroMap) {
        loroMap.set('heading', isH1 ? 'h1' : null);
        if (isH1) {
          loroMap.set('indent', 0);
          currentIndent = 0;
        }
      }

      const textAfterCursor = newText.substring(sCaretPos);
      const textBeforeCursor = newText.substring(0, sCaretPos);

      if (doc) {
        updateDocContent(doc, index, textBeforeCursor, currentAuthorInfo, editBaseRef.current);
        // 入力中の行は画面を自動で描き直さないので、分割後の文をここで画面に反映する
        // （反映しないと、入力欄から離れたときに分割前の文で保存し直してしまう）
        if (contentRef.current) {
          contentRef.current.textContent = textBeforeCursor;
        }

        const nextIndent = currentIndent;
        const nextEmphasis = defaultEmphasis === 'h1' ? 0 : (defaultEmphasis as number);
        const hasSubstantialAfter = textAfterCursor.replace(/[\s　]+/g, '').length > 0;

        // 行を分けたとき、後ろ半分（新しい行）の所有者は「元の行の所有者」のままにする。
        // 後ろ半分の文を書いたのは元の行の所有者なので、分けた人の行にはしない。
        // 分けた人がほかの人なら、共同編集者として記録する（自分の行を分けた場合は付けない）。
        // 行末での Enter は後ろ半分が空なので、新しい行の所有者は空のまま（insertDocNodeAfter が判断）。
        const originalAuthor: AuthorInfo = {
          displayName: (loroMap?.get('author') as string) || '',
          realName: (loroMap?.get('authorRealName') as string) || (loroMap?.get('author') as string) || '',
          userId: (loroMap?.get('authorUserId') as string) || '',
        };
        const hasOriginalAuthor = !!(originalAuthor.realName || originalAuthor.userId);
        const isSplitByOwner = !hasOriginalAuthor || isSameAuthor(originalAuthor, currentAuthorInfo);
        const nextMainAuthor = isSplitByOwner ? currentAuthorInfo : originalAuthor;
        const nextSubAuthor = hasSubstantialAfter && !isSplitByOwner ? currentAuthorInfo : null;

        insertDocNodeAfter(doc, index, textAfterCursor, nextMainAuthor, nextEmphasis, nextIndent, null, nextSubAuthor);
        onAfterEdit();
        setTimeout(() => focusNextBlock(1), 50);
      }
      return;
    }

    // Delete キーの処理
    if (e.key === 'Delete' && !e.shiftKey) {
      if (contentRef.current?.textContent === '') {
        e.preventDefault();
        if (!(await requestCautiousEditAsync('ブロックの削除'))) return;
        focusNextBlock(-1);
        if (doc) {
          deleteDocNode(doc, index, currentAuthorInfo);
          onAfterEdit();
        }
        return;
      }
    }

    // Arrow Keys の処理
    if (e.key === 'ArrowUp' && !e.shiftKey) {
      if (e.ctrlKey) {
        e.preventDefault();
        // 字下げした行も動かせる（ぶら下がる行ごと動く。動き方はドラッグと同じ決まり）
        runMove(moveUp);
      } else {
        focusNextBlock(-1);
      }
    } else if (e.key === 'ArrowDown' && !e.shiftKey) {
      if (e.ctrlKey) {
        e.preventDefault();
        runMove(moveDown);
      } else {
        focusNextBlock(1);
      }
    } else if (e.key === 'ArrowLeft' && !e.shiftKey) {
      const sel2 = window.getSelection();
      if (sel2 && sel2.rangeCount > 0 && sel2.isCollapsed) {
        const sr = getSelectionRange();
        if (sr && sr.start === 0 && sr.end === 0) {
          e.preventDefault();
          focusNextBlock(-1);
        }
      }
    } else if (e.key === 'ArrowRight' && !e.shiftKey) {
      const textLen = contentRef.current?.textContent?.length || 0;
      const sel2 = window.getSelection();
      if (sel2 && sel2.rangeCount > 0 && sel2.isCollapsed) {
        const sr = getSelectionRange();
        if (sr && sr.start === textLen && sr.end === textLen) {
          e.preventDefault();
          focusNextBlock(1);
        }
      }
    }
  }, [doc, index, currentAuthorInfo, defaultEmphasis, onAfterEdit, runMove, moveUp, moveDown, focusNextBlock, getSelectionRange, setCaretAt, loroMap, blockIndent, requestCautiousEditAsync, isFirstInDoc, blockHeading, contentRef, blockId, editBaseRef]);

  // DOM再描画やReactレンダリング直後にキャレット位置を復元するパトロール用Effect
  useEffect(() => {
    if (pendingCaretPosRef.current !== null && contentRef.current) {
      const pos = pendingCaretPosRef.current;
      pendingCaretPosRef.current = null;
      setCaretAt(pos);
      requestAnimationFrame(() => setCaretAt(pos));
    }
  }, [node.content, blockHeading, setCaretAt, contentRef]);

  // H1ボタンなどで見出し状態が変化した際にテキストの先頭の「# 」を同期する処理
  useEffect(() => {
    if (!doc || !loroText || !loroMap) return;
    if (isChat) return;
    if (isApplyingHashtagRef.current) return;

    const currentHeading = loroMap.get('heading') as string | null;
    const currentText = loroText.toString();
    const match = currentText.match(/^[#＃][ 　]*/);

    if (currentHeading === 'h1') {
      if (!match) {
        const savedRange = getSelectionRange();
        isApplyingHashtagRef.current = true;
        loroText.insert(0, '# ');
        doc.commit({ message: `add-hashtag:${loroMap.get('blockId')}` });
        onAfterEdit();
        isApplyingHashtagRef.current = false;

        if (savedRange !== null) {
          const targetPos = savedRange.start + 2;
          pendingCaretPosRef.current = targetPos;
          setCaretAt(targetPos);
          requestAnimationFrame(() => {
            setCaretAt(targetPos);
          });
        }
      }
    }
  }, [blockHeading, doc, loroText, loroMap, onAfterEdit, isChat, getSelectionRange, setCaretAt]);

  return {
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
  };
}
