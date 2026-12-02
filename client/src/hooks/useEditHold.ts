import { useRef, useCallback, useEffect } from 'react';
import { notifyEditActive, notifyEditEnd } from '../loro/sync-client';

const CONFIRM_KEEP_ALIVE_MS = 20 * 1000; // サーバーは60秒操作がなければ編集中を解除する
// 確認画面を閉じたあと、入力欄にカーソルが戻るまでの少しの間も編集中のままにしておく
// （戻るまでの一瞬に「編集を終えた」と伝わり、その隙にほかの人が編集を始めてしまうのを防ぐ）
const RELEASE_AFTER_CONFIRM_DELAY_MS = 300;

/**
 * ブロックの「編集中」をいつまで押さえておくかを数える。
 *
 * 次のどれかが続いている間は編集中のままにし、全部終わったらサーバーに「編集を終えた」と伝える。
 *   1. 入力欄に入っている
 *   2. 入力欄から離れたが、保存がまだ終わっていない
 *   3. 慎重モードの確認画面が開いている
 * （確認画面が開くと入力欄から離れたことになるが、確認中もほかの人には「編集中」と伝えたいため）
 */
export function useEditHold(blockId: string) {
  const holdsRef = useRef(0);
  const confirmingRef = useRef(0);
  const blockIdRef = useRef(blockId);
  blockIdRef.current = blockId;

  const acquire = useCallback(() => {
    holdsRef.current += 1;
  }, []);

  const release = useCallback(() => {
    if (holdsRef.current === 0) return;
    holdsRef.current -= 1;
    if (holdsRef.current === 0 && blockIdRef.current) {
      notifyEditEnd(blockIdRef.current);
    }
  }, []);

  /** 確認画面が開いている間は編集中のまま。1分で自動解除されないよう、定期的に知らせる */
  const holdWhileConfirming = useCallback(async <T,>(task: () => Promise<T>): Promise<T> => {
    acquire();
    confirmingRef.current += 1;
    const timer = setInterval(() => {
      if (blockIdRef.current) notifyEditActive(blockIdRef.current);
    }, CONFIRM_KEEP_ALIVE_MS);
    try {
      return await task();
    } finally {
      clearInterval(timer);
      confirmingRef.current -= 1;
      setTimeout(release, RELEASE_AFTER_CONFIRM_DELAY_MS);
    }
  }, [acquire, release]);

  // ブロックが画面から消えたとき（削除など）は、押さえていた編集中を解除する
  useEffect(() => () => {
    if (holdsRef.current > 0 && blockIdRef.current) {
      notifyEditEnd(blockIdRef.current);
    }
    holdsRef.current = 0;
  }, []);

  return { acquire, release, holdWhileConfirming, confirmingRef };
}
