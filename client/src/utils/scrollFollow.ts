/**
 * 並び替え操作にあわせたスクロール。
 * - キーボード（Ctrl + ↑ / ↓）：動かした行が画面の端に近づいたら、なめらかにスクロールして見やすい位置に保つ
 * - ドラッグ：マウスが画面の上下の端に近いほど速く、自動でスクロールする
 */

/** 文書のスクロールする箱（.doc-panel__content）を探す */
export function findDocScroller(el: Element | null): HTMLElement | null {
  return (el?.closest('.doc-panel__content') as HTMLElement | null) ?? null;
}

/**
 * el が scroller の上下の「ゆとり」（高さの 25%、最大 160px）に入ったら、
 * ゆとりの外まで戻るよう、なめらかにスクロールする。真ん中あたりにあるうちは動かさない。
 * （キーを押すたびに画面全体が動くと、かえって目で追いにくいため）
 */
export function keepInComfortZone(scroller: HTMLElement, el: HTMLElement) {
  const box = scroller.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const margin = Math.min(160, box.height * 0.25);

  // 並び替えのアニメーション（useFlipReorder）ですべっている途中だと、見た目の位置がずれている。
  // ずらし量を引いて、行が最終的に落ち着く位置で判断する
  const t = getComputedStyle(el).transform;
  const shift = t && t !== 'none' ? new DOMMatrixReadOnly(t).m42 : 0;
  const top = r.top - shift;
  const bottom = r.bottom - shift;

  let delta = 0;
  if (top < box.top + margin) {
    delta = top - (box.top + margin);
  } else if (bottom > box.bottom - margin) {
    delta = bottom - (box.bottom - margin);
  }
  if (delta !== 0) {
    scroller.scrollBy({ top: delta, behavior: 'smooth' });
  }
}

/**
 * ドラッグ中の自動スクロールを始める。止めるときは返り値の関数を呼ぶ。
 * マウスの位置は document 全体の dragover で受け取るので、
 * 文書の外（ヘッダーの上など）までマウスを動かしても、いちばん速くスクロールし続ける。
 */
export function startDragAutoScroll(scroller: HTMLElement): () => void {
  let pointerY: number | null = null;
  let frame = 0;

  const onDragOver = (e: DragEvent) => {
    pointerY = e.clientY;
  };

  const MAX_SPEED = 22; // 1フレーム（約1/60秒）あたりの最大スクロール量(px)

  const tick = () => {
    if (pointerY !== null) {
      const box = scroller.getBoundingClientRect();
      const zone = Math.min(120, box.height * 0.2); // 端からこの幅に入ったらスクロール
      let speed = 0;
      if (pointerY < box.top + zone) {
        const t = Math.min(1, (box.top + zone - pointerY) / zone); // 0〜1：端に近いほど 1
        speed = -MAX_SPEED * t * t; // 2乗で、入り口はゆっくり・端では速く
      } else if (pointerY > box.bottom - zone) {
        const t = Math.min(1, (pointerY - (box.bottom - zone)) / zone);
        speed = MAX_SPEED * t * t;
      }
      if (speed !== 0) scroller.scrollTop += speed;
    }
    frame = requestAnimationFrame(tick);
  };

  document.addEventListener('dragover', onDragOver);
  frame = requestAnimationFrame(tick);

  return () => {
    document.removeEventListener('dragover', onDragOver);
    cancelAnimationFrame(frame);
  };
}
