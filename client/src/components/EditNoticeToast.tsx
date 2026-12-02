import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { subscribeEditNotice, type EditNotice } from '../utils/editNotice';

const DISPLAY_MS = 5000;
/** 行と通知のあいだのすき間（px） */
const GAP = 8;
/** 画面の端から離す幅（px） */
const EDGE = 16;

type Position = { top: number; left: number };

/**
 * 同時編集のお知らせを、書き込んでいる行のすぐ上に数秒だけ表示する（本人の画面だけ）。
 * 行の指定がないときは、これまでどおり画面の下に出す。
 */
export const EditNoticeToast: React.FC = () => {
  const [notice, setNotice] = useState<EditNotice | null>(null);
  const [position, setPosition] = useState<Position | null>(null);
  const toastRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeEditNotice((next) => {
      setNotice(next);
      setPosition(null);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setNotice(null), DISPLAY_MS);
    });
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, []);

  // 行の位置と通知の大きさを測って、行のすぐ上に置く。
  // スクロールや画面サイズの変更があっても、行についていくように測り直す。
  useLayoutEffect(() => {
    const anchor = notice?.anchor;
    if (!anchor) return;

    const place = () => {
      const toast = toastRef.current;
      if (!toast || !anchor.isConnected) return;
      const line = anchor.getBoundingClientRect();
      const { width, height } = toast.getBoundingClientRect();

      // 基本は行の上。上に入りきらないときだけ、行の下に出す
      let top = line.top - height - GAP;
      if (top < EDGE) top = line.bottom + GAP;

      // 行の左端にそろえる。右にはみ出すときは画面内に収める
      const maxLeft = window.innerWidth - width - EDGE;
      const left = Math.max(EDGE, Math.min(line.left, maxLeft));

      setPosition((prev) => (prev && prev.top === top && prev.left === left ? prev : { top, left }));
    };

    place();
    window.addEventListener('scroll', place, true); // true：パネル内のスクロールも拾う
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [notice]);

  if (!notice) return null;

  const anchored = !!notice.anchor;
  const style: React.CSSProperties | undefined = anchored
    ? position
      ? { top: position.top, left: position.left }
      : { visibility: 'hidden' } // 位置を測り終えるまでは見せない（一瞬ずれて見えるのを防ぐ）
    : undefined;

  return (
    <div
      ref={toastRef}
      className={`edit-notice-toast${anchored ? ' edit-notice-toast--anchored' : ''}`}
      style={style}
      role="status"
      aria-live="polite"
    >
      {notice.message}
    </div>
  );
};
