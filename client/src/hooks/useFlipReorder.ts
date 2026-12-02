import { useLayoutEffect, useRef, type RefObject } from 'react';

/** すべる時間（ミリ秒）。ドラッグで落としたときや、ほかの人の並び替え */
const DURATION_MS = 180;

/**
 * キーボード（Ctrl + ↑ / ↓）のときは、静かに動かす。
 * 1回で動くのは1行（か1グループ）分で、何度も続けて押すため、
 * 毎回大きくすべると動きが多すぎて落ち着かない。動く幅を小さくし、短い時間で収める
 */
const QUIET_DURATION_MS = 110;
const QUIET_MAX_SHIFT_PX = 8;

let keyboardHintAt = -Infinity;
/** 次の並び替えがキーボード操作によるものだと伝える（moveNodeByKeyboard の直前に呼ぶ） */
export function hintKeyboardReorder() {
  keyboardHintAt = performance.now();
}

/** 要素にいま掛かっている縦のずらし量（アニメーションの途中なら、その時点の値） */
export function currentTranslateY(el: HTMLElement): number {
  const t = getComputedStyle(el).transform;
  if (!t || t === 'none') return 0;
  return new DOMMatrixReadOnly(t).m42;
}

/**
 * 並び替えで行の順番が変わったとき、各行を「元の位置」から「新しい位置」へすべらせる（FLIP）。
 *
 *   First  : 前回の描画のあとに測った位置（＋アニメーション途中なら、そのずらし量）
 *   Last   : 今回の描画のあとの位置
 *   Invert : 差の分だけずらして、元の位置にあるように見せる
 *   Play   : ずらしを 0 に向かって戻すアニメーションをする
 *
 * - 行の順番が変わったときだけ動かす。文字を打って行の高さが変わっただけなら動かさない
 *   （入力のたびに下の行がすべると、かえって落ち着かないため）
 * - 位置は offsetTop（紙の中での位置。スクロールやずらしの影響を受けない）で測る
 * - 自分の並び替えでも、ほかの人の並び替えでも同じように動く
 *
 * @param containerRef 行が並んでいる紙（.doc-paper）
 * @param orderedIds   行の ID を並び順どおりに並べたもの
 */
export function useFlipReorder(containerRef: RefObject<HTMLElement | null>, orderedIds: string[]) {
  const prevTops = useRef<Map<string, number>>(new Map());
  const prevOrder = useRef<string[]>([]);
  // React が style に入れている transition（背景色などの変化用）を覚えておき、すべり終わったら戻す
  const baseTransitions = useRef<WeakMap<HTMLElement, string>>(new WeakMap());

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const els = new Map<string, HTMLElement>();
    container.querySelectorAll<HTMLElement>('.doc-block[data-block-id]').forEach(el => {
      els.set(el.dataset.blockId!, el);
    });

    // 前回もあった行どうしで、並び順が変わったかを調べる（追加・削除だけなら動かさない）
    const prevSet = new Set(prevOrder.current);
    const nowSet = new Set(orderedIds);
    const prevCommon = prevOrder.current.filter(id => nowSet.has(id));
    const nowCommon = orderedIds.filter(id => prevSet.has(id));
    const reordered = prevCommon.some((id, i) => id !== nowCommon[i]);

    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    if (reordered && !reduceMotion) {
      // キーボードで動かした直後（1秒以内）の並び替えなら、静かに動かす
      const quiet = performance.now() - keyboardHintAt < 1000;
      const duration = quiet ? QUIET_DURATION_MS : DURATION_MS;
      const toPlay: HTMLElement[] = [];
      els.forEach((el, id) => {
        const before = prevTops.current.get(id);
        if (before === undefined) return;
        // First：前回の位置に、途中だったアニメーションのずらし量を足す（連打で途中から動いても飛ばない）
        const first = before + currentTranslateY(el);
        const last = el.offsetTop; // Last
        let delta = first - last;
        // 静かに動かすときは、元の位置からではなく「少しだけ手前」からすべらせる
        if (quiet) delta = Math.max(-QUIET_MAX_SHIFT_PX, Math.min(QUIET_MAX_SHIFT_PX, delta));
        if (Math.abs(delta) < 1) return;

        if (!baseTransitions.current.has(el)) {
          baseTransitions.current.set(el, el.style.transition);
        }
        // Invert：アニメーションなしで、元の位置にずらす
        el.style.transition = 'none';
        el.style.transform = `translateY(${delta}px)`;
        toPlay.push(el);
      });

      if (toPlay.length > 0) {
        // ずらした状態をいったんブラウザに確定させてから（これがないと、ずらしとアニメーションがまとめられてしまう）
        void container.offsetHeight;
        toPlay.forEach(el => {
          const base = baseTransitions.current.get(el) || '';
          // Play：ずらしを 0 に戻すアニメーション
          el.style.transition = `${base ? base + ', ' : ''}transform ${duration}ms cubic-bezier(0.2, 0, 0, 1)`;
          el.style.transform = '';
          const done = (e: TransitionEvent) => {
            if (e.target !== el || e.propertyName !== 'transform') return;
            el.removeEventListener('transitionend', done);
            // 途中で次の並び替えが始まっていなければ、元の transition に戻す
            if (!el.style.transform) {
              el.style.transition = baseTransitions.current.get(el) || '';
              baseTransitions.current.delete(el);
            }
          };
          el.addEventListener('transitionend', done);
        });
      }
    }

    // 次回のために、今の位置と並び順を覚えておく
    const tops = new Map<string, number>();
    els.forEach((el, id) => tops.set(id, el.offsetTop));
    prevTops.current = tops;
    prevOrder.current = orderedIds;
    // 依存配列なし：並び・追加・削除だけでなく、行の高さが変わったあとの位置も毎回覚え直す
  });
}
