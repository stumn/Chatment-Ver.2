import React, { useRef, useCallback, useEffect, useLayoutEffect, useSyncExternalStore } from 'react';
import { getRatioColorStyle, formatRatioLabel, ratioBandIndex, RATIO_STEP_COLORS, ratioStepIndex } from '../utils/splitColor';
import { emitUserAction } from '../loro/user-action';
import { liveRatios, INTERP_DELAY_MS, type LiveRatioStore } from '../loro/ratio-store';

export interface TelomereProps {
  myRatio: number;
  onSelectRatio: (ratio: number) => void;
  isDragging?: boolean;
}

// 調整可能な定数 (丸の基本サイズを元に戻して視認性を確保)
export const TELOMERE_CONFIG = {
  NUM_BANDS: 20,           // 帯の数（1つの帯が5%）。グループ（色の5段階）の境目（チャット10・40・60・90%）が帯の切れ目に重なる
  R_MY: 9,                // 自分の丸の外枠半径 (px, 外枠直径 18px, 内側丸直径 12px)
  R_MIN: 9,               // 集約丸の最小半径 (px, 直径 18px)
  R_MAX: 16,              // 集約丸の最大半径 (px, 直径 32px)。帯の間隔（高さ700pxで35px）より小さくして、隣の丸と重ならないようにする
  K: 2.2,                 // 半径増加係数: r = min(R_MAX, R_MIN + K * sqrt(n))
  SHOW_NUMBER_R_MIN: 11,  // 人数の数字を表示する最小半径 (px)
};

export const Telomere: React.FC<TelomereProps> = ({
  myRatio,
  onSelectRatio,
  isDragging = false,
}) => {
  // ほかの参加者：止まっている人の位置と、今動かしている人の番号。
  // 動いている最中は中身が変わらないので、ここは毎秒20回描き直されない
  const { settled, movers } = useSyncExternalStore(liveRatios.subscribe, liveRatios.getSnapshot);
  const lastHoverTypeRef = useRef<string | null>(null);
  const hoverThrottleRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ホバー評価ログ送信 (過剰送信防止のスロットル付き)
  const handleHoverLog = useCallback((targetType: 'me' | 'other' | 'cluster', count?: number, t?: number) => {
    const key = `${targetType}-${count ?? 1}-${t?.toFixed(2) ?? ''}`;
    if (lastHoverTypeRef.current === key) return;
    lastHoverTypeRef.current = key;

    if (!hoverThrottleRef.current) {
      hoverThrottleRef.current = setTimeout(() => {
        hoverThrottleRef.current = null;
      }, 500);

      emitUserAction({
        type: 'split-hover',
        actionDetails: `仕切り丸ホバー (${targetType})`,
        contentPreview: targetType === 'me'
          ? '自分の丸'
          : targetType === 'cluster'
            ? `集約丸 (${count}人)`
            : 'ほかの参加者の丸',
        before: t !== undefined ? Number(t.toFixed(3)) : undefined,
      });
    }
  }, []);

  const { NUM_BANDS, R_MY, R_MIN, R_MAX, K } = TELOMERE_CONFIG;

  const clampedMyRatio = Math.max(0, Math.min(1, myRatio));
  const myBand = ratioBandIndex(clampedMyRatio, NUM_BANDS);
  // サーバーから受け取った「他の参加者」の位置だけを集計する。
  // 自分の位置はローカルの myRatio を使い、サーバー集計とは混ぜない。
  const bandsData = [];
  for (let i = 0; i < NUM_BANDS; i++) {
    const otherCount = settled.filter((ratio) => ratioBandIndex(ratio, NUM_BANDS) === i).length;
    const count = otherCount + (i === myBand ? 1 : 0);
    if (count > 0 && (i !== myBand || otherCount > 0)) {
      const centerT = (i + 0.5) / NUM_BANDS;
      bandsData.push({
        bandIndex: i,
        count,
        centerT,
      });
    }
  }

  // 自分の丸のラベル
  const myLabel = `あなた (${formatRatioLabel(clampedMyRatio)})`;

  return (
    <div className="telomere-container" aria-label="参加者の仕切り位置インジケーター">
      {/* ─── 他の参加者の丸（帯ごと） ─── */}
      {bandsData.map(({ bandIndex, count, centerT }) => {
        const topPosition = `calc(${centerT * 100}%)`;
        const colorStyle = getRatioColorStyle(centerT);
        if (count === 1) {
          const tooltip = `この付近 1人 (${formatRatioLabel(centerT, true)}) - クリックで自分の仕切りをここに合わせる`;
          return (
            <div
              key={`band-${bandIndex}`}
              className="telomere-band-cluster"
              style={{ top: topPosition }}
              title={tooltip}
              onClick={(e) => {
                e.stopPropagation();
                onSelectRatio(centerT);
              }}
              onMouseEnter={() => handleHoverLog('other', count, centerT)}
            >
              <div className="telomere-other-dot" style={colorStyle} />
            </div>
          );
        }

        const radius = Math.min(R_MAX, Math.round(R_MIN + K * Math.sqrt(Math.max(0, count - 1))));
        const displayCount = count > 99 ? '99+' : String(count);
        const isMyBand = bandIndex === myBand;
        const tooltip = isMyBand
          ? `この付近 ${count}人 (あなたを含む) (${formatRatioLabel(centerT, true)}) - クリックで自分の仕切りをここに合わせる`
          : `この付近 ${count}人 (${formatRatioLabel(centerT, true)}) - クリックで自分の仕切りをここに合わせる`;

        return (
          <div
            key={`band-${bandIndex}`}
            className={`telomere-band-cluster ${isMyBand ? 'has-me' : ''}`}
            style={{
              top: topPosition,
            }}
            title={tooltip}
            onClick={(e) => {
              e.stopPropagation();
              onSelectRatio(centerT);
            }}
            onMouseEnter={() => handleHoverLog(isMyBand ? 'me' : 'other', count, centerT)}
          >
          <div
            className={`telomere-cluster-dot ${isMyBand ? 'has-me' : ''}`}
            style={{
              ...colorStyle,
              width: `${radius * 2}px`,
              height: `${radius * 2}px`,
            }}
          >
            <span className="telomere-cluster-count">{displayCount}</span>
          </div>
          </div>
        );
      })}

      {/* ─── 今動かしている人の丸（実際の位置を毎コマ再現） ─── */}
      <LiveDots
        store={liveRatios}
        movers={movers}
        onSelectRatio={onSelectRatio}
        onHover={(t) => handleHoverLog('other', 1, t)}
      />

      {/* ─── 自分の丸 (最前面・二重丸・即時追従) ─── */}
      {/* 自分が単独の帯にいる時、またはドラッグ中は手元ピンを表示 */}
      {(!(bandsData.some(({ bandIndex, count }) => bandIndex === myBand && count >= 2)) || isDragging) && (
        <div
          className={`telomere-my-pin ${isDragging ? 'is-dragging' : ''}`}
          style={{
            top: `calc(${clampedMyRatio * 100}%)`,
          }}
          title={myLabel}
          onMouseEnter={() => handleHoverLog('me', 1, clampedMyRatio)}
        >
          <div
            className="telomere-my-outer-ring"
            style={{
              width: `${R_MY * 2}px`,
              height: `${R_MY * 2}px`,
            }}
          >
            <div
              className="telomere-my-inner-dot"
              style={getRatioColorStyle(clampedMyRatio)}
            />
          </div>
        </div>
      )}
    </div>
  );
};

interface LiveDotsProps {
  store: LiveRatioStore;
  movers: number[];
  onSelectRatio: (ratio: number) => void;
  onHover: (t: number) => void;
}

/** 動きを減らす設定（prefers-reduced-motion）か */
function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/**
 * 今動かしている人の丸。届いた位置（毎秒20回）のあいだを、画面の書き換えごと（毎秒60コマ）に
 * 直線で補って、実際の位置に置く。React を通さず、丸の位置と色を直接書き換える。
 * 動きを減らす設定の人には、補わず、今までどおり帯の真ん中に置く（帯をまたいだときだけ動く）。
 */
const LiveDots: React.FC<LiveDotsProps> = ({ store, movers, onSelectRatio, onHover }) => {
  const elements = useRef(new Map<number, HTMLDivElement>());
  /** 丸ごとに、最後に書いた位置と色（同じなら書き換えない） */
  const painted = useRef(new Map<number, { top: number; color: number }>());

  // 丸が出た最初のコマから正しい位置に置くため、画面に出る前に1回描く
  useLayoutEffect(() => {
    if (movers.length === 0) return;
    const reduced = prefersReducedMotion();
    const { NUM_BANDS } = TELOMERE_CONFIG;
    let frame = 0;
    const paint = () => {
      const time = performance.now() - INTERP_DELAY_MS;
      for (const key of movers) {
        const el = elements.current.get(key);
        if (!el) continue;
        let v = reduced ? store.latestOf(key) : store.positionAt(key, time);
        if (v === null) continue;
        if (reduced) v = (ratioBandIndex(v, NUM_BANDS) + 0.5) / NUM_BANDS;
        const top = Math.round(v * 10000) / 100; // 0.01% 刻み
        const color = ratioStepIndex(v);
        const prev = painted.current.get(key);
        if (prev?.top !== top) el.style.top = `${top}%`;
        if (prev?.color !== color) el.firstElementChild?.setAttribute('style', `background: ${RATIO_STEP_COLORS[color]}`);
        if (!prev || prev.top !== top || prev.color !== color) painted.current.set(key, { top, color });
        el.dataset.ratio = String(v);
      }
      frame = requestAnimationFrame(paint);
    };
    paint();
    return () => cancelAnimationFrame(frame);
  }, [movers, store]);

  // いなくなった丸の記録を消す
  useEffect(() => {
    const alive = new Set(movers);
    for (const key of painted.current.keys()) {
      if (!alive.has(key)) painted.current.delete(key);
    }
  }, [movers]);

  return (
    <>
      {movers.map((key) => (
        <div
          key={`live-${key}`}
          className="telomere-band-cluster telomere-live"
          ref={(el) => {
            if (el) {
              if (elements.current.get(key) !== el) painted.current.delete(key);
              elements.current.set(key, el);
            } else {
              elements.current.delete(key);
            }
          }}
          title="今動かしている人 - クリックで自分の仕切りをここに合わせる"
          onClick={(e) => {
            e.stopPropagation();
            const v = Number((e.currentTarget as HTMLDivElement).dataset.ratio);
            if (Number.isFinite(v)) onSelectRatio(v);
          }}
          onMouseEnter={(e) => {
            const v = Number((e.currentTarget as HTMLDivElement).dataset.ratio);
            if (Number.isFinite(v)) onHover(v);
          }}
        >
          <div className="telomere-other-dot" />
        </div>
      ))}
    </>
  );
};
