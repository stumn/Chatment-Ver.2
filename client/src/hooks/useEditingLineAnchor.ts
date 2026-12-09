import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { findDocScroller } from '../utils/scrollFollow';
import { isRecentKeyboardReorder, currentTranslateY } from './useFlipReorder';

/**
 * 書いている行を、画面上の同じ場所に保つ（スクロールアンカリング）。
 *
 * 書いている途中に、ほかの人のチャットやドキュメントの行が上に入ったり、上の行が消えたりすると、
 * 書いている行がガクッと下がったり上がったりして、見失いそうになる。
 * そこで、描画のたびに書いている行の位置（紙の上端からの距離）を前回と比べ、
 * ずれた分だけドキュメント欄をスクロールして打ち消す。上の行は普通に表示され、上へ流れて見える。
 *
 * - 位置は「紙の上端からの距離」で測る（アニメーションのずらし transform は差し引く）。スクロールの影響を
 *   受けないので、自分でスクロールしたときや、自分の行の高さが変わっただけのとき（文字を打った）には、ずれと数えない。
 *   offsetTop は整数に丸められていて、1回ごとに1pxずつずれていくので使わない。
 * - 自分で行を動かしたとき（Ctrl + ↑ / ↓、ドラッグ）は打ち消さない（自分の操作で動かしたいので）。
 * - 書いていない（ドキュメントの行にカーソルがない）ときは何もしない。そのときは、ブラウザ標準の
 *   スクロールアンカリング（overflow-anchor）に任せる。書いている間だけ標準のほうを止めるのは、
 *   両方が働くと、2回分スクロールしてしまうため。
 * - 一番上までスクロールしているときに上の行が消えると、それ以上は上へスクロールできないので、
 *   打ち消せる分だけ打ち消す（行は少し上がる）。上に行が入るほうは、紙の下に余白を付けているので
 *   （DocPanel の doc-paper__overscroll）、文書が短くても打ち消せる。
 *
 * 返す ref には、この描画で同じ場所に保った行の ID が入る（useFlipReorder がその行をすべらせないように）。
 * useFlipReorder より先に呼ぶこと（同じ描画のあとの処理は、呼んだ順に動くため）。
 *
 * @param paperRef   行が並んでいる紙（.doc-paper）
 * @param isDragging 自分がドラッグで行を動かしている最中か
 */
/** 行の、紙の上端からの距離（小数まで。スクロールとアニメーションのずらしの影響を受けない） */
function topInPaper(block: HTMLElement, paper: HTMLElement): number {
  return block.getBoundingClientRect().top - paper.getBoundingClientRect().top - currentTranslateY(block);
}

export function useEditingLineAnchor(paperRef: RefObject<HTMLElement | null>, isDragging: boolean) {
  /** 前回の描画のあとの、書いている行とその位置 */
  const lastRef = useRef<{ id: string; top: number } | null>(null);
  const anchoredIdRef = useRef<string | null>(null);
  const wasDraggingRef = useRef(false);
  /** スクロール位置は整数に丸められるので、打ち消しきれなかった端数を次に持ち越す（1pxずつずれていかないように） */
  const carryRef = useRef(0);

  // 依存配列なし：描画のたびに確かめる（読むのは書いている行1行の位置だけ）
  useLayoutEffect(() => {
    anchoredIdRef.current = null;
    // ドラッグで落とした直後の描画も、自分の操作なので打ち消さない
    const draggingNow = isDragging || wasDraggingRef.current;
    wasDraggingRef.current = isDragging;

    const paper = paperRef.current;
    const scroller = findDocScroller(paper);
    const active = document.activeElement as HTMLElement | null;
    const block = paper && active && paper.contains(active)
      ? active.closest<HTMLElement>('[data-block-id]')
      : null;
    if (!paper || !scroller || !block) {
      lastRef.current = null;
      return;
    }

    const id = block.dataset.blockId!;
    const top = topInPaper(block, paper);
    const last = lastRef.current;
    if (last && last.id === id && !draggingNow && !isRecentKeyboardReorder()) {
      const delta = top - last.top;
      if (Math.abs(delta) >= 0.25) {
        const want = scroller.scrollTop + delta + carryRef.current;
        scroller.scrollTop = want;
        const rest = want - scroller.scrollTop;
        // 端の行き止まりで打ち消せなかった分（1px以上）は持ち越さない
        carryRef.current = Math.abs(rest) < 1 ? rest : 0;
        anchoredIdRef.current = id;
      }
    }
    lastRef.current = { id, top };
  });

  // 行にカーソルが入ったときに、その行の位置を覚える（このあと最初に届いた変更から打ち消せるように）。
  // また、書いている間だけブラウザ標準のスクロールアンカリングを止める（上のしくみと二重に働かないように）。
  // 紙は文書が空のあいだは画面にないので、document で受けて、その時点の紙を見る
  useEffect(() => {
    let touched: HTMLElement | null = null;
    const onFocusIn = (e: FocusEvent) => {
      const paper = paperRef.current;
      const target = e.target as HTMLElement | null;
      if (!paper || !target || !paper.contains(target)) return;
      const scroller = findDocScroller(paper);
      if (scroller) {
        scroller.style.overflowAnchor = 'none';
        touched = scroller;
      }
      const block = target.closest<HTMLElement>('[data-block-id]');
      carryRef.current = 0;
      lastRef.current = block ? { id: block.dataset.blockId!, top: topInPaper(block, paper) } : null;
    };
    const onFocusOut = (e: FocusEvent) => {
      const paper = paperRef.current;
      const next = e.relatedTarget as HTMLElement | null;
      if (paper && next && paper.contains(next)) return; // 紙の中の別の行へ移っただけ
      if (touched) {
        touched.style.overflowAnchor = '';
        touched = null;
      }
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      if (touched) touched.style.overflowAnchor = '';
    };
  }, [paperRef]);

  return anchoredIdRef;
}
