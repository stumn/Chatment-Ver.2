import { useCallback, useEffect, useRef } from 'react';
import { useSplitView } from './useSplitView';
import { emitClientDevice, emitMobilePanel, emitRatioChange, type ConnectionState } from '../loro/sync-client';
import { emitUserAction } from '../loro/user-action';

/**
 * ドラッグ中に仕切りの位置をサーバーへ送る間隔。
 * ほかの人の画面で実際の動きを再現できるよう、0.05秒ごと（毎秒20回）に送る（以前は 0.3秒）。
 * サーバーも 0.05秒に1回まで配り（socket-handlers の EMIT_INTERVAL_MS）、
 * 受け取った側はそのあいだを毎秒60コマで補って動かす（loro/ratio-store.ts）。
 * 比率の記録（ratio-state）は「1秒動かなかったときの値」だけを残すので、送る回数が増えても記録は増えない。
 */
const DRAG_SEND_INTERVAL_MS = 50;

/** 仕切りが動いた理由（記録に残す） */
export type RatioChangeCause = 'jump' | 'telomere';

interface Options {
  /** 仕切りの位置をルームごとに覚えるための、ルームの docId */
  docId: string;
  connectionState: ConnectionState;
  isMobileLayout: boolean;
  mobilePanel: 'chat' | 'doc';
}

/**
 * 仕切り（ドキュメントとチャットの境目）の位置と、その共有・記録。
 *
 * - サーバーへ位置を送る（丸の共有）。ドラッグ中は間引いて送る
 * - 端末の種類（PC／スマホ）と、スマホ版の表示中のタブを送る
 * - 操作ログ（split-drag-start / split-drag-end / ratio-change / telomere-click）を残す
 *
 * スマホ表示（仕切りを使わない画面）では、位置は送らない。
 */
export function useSyncedSplitView({ docId, connectionState, isMobileLayout, mobilePanel }: Options) {
  /** 最後にサーバーへ送った位置 */
  const lastSentRatio = useRef<number | null>(null);

  const split = useSplitView({
    docId,
    onDragStart: (startRatio) => {
      emitUserAction({
        type: 'split-drag-start',
        actionDetails: '仕切り位置ドラッグ開始',
        before: Number(startRatio.toFixed(3)),
      });
    },
    onDragEnd: (startRatio, endRatio, durationMs) => {
      emitRatioChange(endRatio);
      lastSentRatio.current = endRatio;
      emitUserAction({
        type: 'split-drag-end',
        actionDetails: `仕切り位置ドラッグ終了 (${durationMs}ms)`,
        before: Number(startRatio.toFixed(3)),
        after: Number(endRatio.toFixed(3)),
      });
    },
  });
  const { ratio, setRatio, isDragging, handleDoubleClick } = split;

  /** 最後に ratio-change として記録した位置 */
  const lastLoggedRatio = useRef<number>(ratio);
  const prevIsDragging = useRef<boolean>(false);
  const latestRatio = useRef<number>(ratio);
  const throttleTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    latestRatio.current = ratio;
  }, [ratio]);

  // ドラッグが終わったら、位置の変化を ratio-change として記録する
  useEffect(() => {
    if (!prevIsDragging.current && isDragging) {
      // ドラッグ開始時の比率を同期 (ジャンプ機能などで自動変更された場合に備える)
      lastLoggedRatio.current = ratio;
    }
    if (prevIsDragging.current && !isDragging && ratio !== lastLoggedRatio.current) {
      emitUserAction({
        type: 'ratio-change',
        before: { ratio: lastLoggedRatio.current },
        after: { ratio },
        actionDetails: `スプリット比率を ${Math.round(ratio * 100)}% に変更しました`,
      });
      lastLoggedRatio.current = ratio;
    }
    prevIsDragging.current = isDragging;
  }, [isDragging, ratio]);

  /** 仕切りのダブルクリック：半々に戻す */
  const handleRatioDoubleClick = useCallback(() => {
    const beforeRatio = ratio;
    handleDoubleClick();
    emitUserAction({
      type: 'ratio-change',
      before: { ratio: beforeRatio },
      after: { ratio: 0.5 },
      actionDetails: `スプリット比率を 50% に変更しました`,
    });
    lastLoggedRatio.current = 0.5;
  }, [ratio, handleDoubleClick]);

  /** ドラッグ以外の理由で仕切りを動かし、その理由とともに記録する */
  const setRatioWithCause = useCallback((nextRatio: number, cause: RatioChangeCause) => {
    if (cause === 'telomere') {
      // テロメア（仕切りの丸）のクリックで動かしたことを記録する
      emitUserAction({
        type: 'telomere-click',
        before: { ratio },
        after: { ratio: nextRatio },
        actionDetails: `仕切りの丸をクリックしてスプリット比率を ${Math.round(nextRatio * 100)}% に変更しました`,
      });
      lastLoggedRatio.current = nextRatio;
      setRatio(nextRatio);
      return;
    }
    // ジャンプで仕切りが自動で動いたときも、比率の変化として記録する
    setRatio(nextRatio);
    emitUserAction({
      type: 'ratio-change',
      before: { ratio },
      // cause: サマリーで「自分で動かした」操作と区別するための印
      after: { ratio: nextRatio, cause: 'jump' },
      actionDetails: `ジャンプによりスプリット比率を ${Math.round(nextRatio * 100)}% に変更しました`,
    });
    lastLoggedRatio.current = nextRatio;
  }, [ratio, setRatio]);

  // 初回接続時（と、スマホ⇔PC表示が切り替わったとき）に、端末の種類と現在の比率を同期
  // 端末の種類を先に送るのは、サーバーが比率の記録に端末の種類を付けるため
  // スマホ表示（仕切りを使わない画面）では、仕切りの比率は送らない
  useEffect(() => {
    if (connectionState !== 'connected') return;
    emitClientDevice(isMobileLayout ? 'mobile' : 'desktop');
    if (!isMobileLayout) {
      emitRatioChange(latestRatio.current);
      lastSentRatio.current = latestRatio.current;
    }
  }, [connectionState, isMobileLayout]);

  // スマホ版：表示中のタブ（チャット／ドキュメント）を送り、記録してもらう
  useEffect(() => {
    if (connectionState === 'connected' && isMobileLayout) {
      emitMobilePanel(mobilePanel);
    }
  }, [connectionState, isMobileLayout, mobilePanel]);

  // 位置が変わったらサーバーへ送る
  useEffect(() => {
    if (isMobileLayout) return;
    if (ratio === lastSentRatio.current) return;

    if (isDragging) {
      // ドラッグ中は間引いて送る
      if (!throttleTimeout.current) {
        throttleTimeout.current = setTimeout(() => {
          throttleTimeout.current = null;
          emitRatioChange(latestRatio.current);
          lastSentRatio.current = latestRatio.current;
        }, DRAG_SEND_INTERVAL_MS);
      }
    } else {
      // ドラッグ外（ダブルクリックやクリック等の即時変更）
      if (throttleTimeout.current) {
        clearTimeout(throttleTimeout.current);
        throttleTimeout.current = null;
      }
      emitRatioChange(ratio);
      lastSentRatio.current = ratio;
    }
  }, [ratio, isDragging, isMobileLayout]);

  // Clean up timers on unmount
  useEffect(() => () => {
    if (throttleTimeout.current) clearTimeout(throttleTimeout.current);
  }, []);

  return {
    ratio,
    isDragging,
    containerRef: split.containerRef,
    handleMouseDown: split.handleMouseDown,
    handleRatioDoubleClick,
    setRatioWithCause,
  };
}
