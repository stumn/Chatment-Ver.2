import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * 何度描画しても同じ関数を返し、呼ばれたときは「最新の描画での fn」を実行する。
 *
 * 行（DocBlock など）は描画を減らすために React.memo で比べる props を絞っている。
 * そこへ毎回作り直される関数を渡すと、比べなければ古い関数（古い値を覚えたまま）が使われ、
 * 比べれば全行が描画し直される。この関数を渡せば、どちらの問題も起きない。
 */
export function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  useLayoutEffect(() => {
    ref.current = fn;
  });
  return useCallback((...args: A) => ref.current(...args), []);
}
