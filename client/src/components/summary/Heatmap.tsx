import React, { useState } from 'react';
import { NUM_BANDS, bandLabel, fmtPeople, hhmm, timeTickIndexes, useContainerWidth, type TimelineData } from './common';

/**
 * 仕切り位置のヒートマップ
 * - 横：時間（区切りごと）、縦：仕切りの位置の20の帯（上端=チャット100%、下端=ドキュメント100%）
 * - 色の濃さ：その帯にいた平均人数（1色の濃淡。薄い=少ない、濃い=多い）
 */

const MARGIN = { top: 8, right: 8, bottom: 26, left: 92 };
const ROW_H = 12; // 20帯で高さ240px
const GAP = 1; // セルどうしのすき間

export const Heatmap: React.FC<{ data: TimelineData }> = ({ data }) => {
  const { ref, width } = useContainerWidth<HTMLDivElement>();
  const [hover, setHover] = useState<{ col: number; row: number; x: number; y: number } | null>(null);

  const bins = data.bins;
  const plotW = Math.max(100, width - MARGIN.left - MARGIN.right);
  const plotH = ROW_H * NUM_BANDS;
  const height = MARGIN.top + plotH + MARGIN.bottom;
  const cellW = plotW / Math.max(1, bins.length);
  const maxV = Math.max(0, ...bins.flatMap((b) => b.bands));
  // 0 より大きい値は、少なくとも薄く見えるようにする（0.15〜1）
  const opacityOf = (v: number) => (v <= 0 || maxV <= 0 ? 0 : 0.15 + 0.85 * (v / maxV));
  const ticks = timeTickIndexes(bins.length, cellW);
  const yLabels: Array<[number, string]> = [
    [0, 'チャット100%'],
    [NUM_BANDS / 2, '半々'],
    [NUM_BANDS, 'ドキュメント100%'],
  ];

  return (
    <div className="heatmap">
      <div className="bar-chart__plot" ref={ref} onMouseLeave={() => setHover(null)}>
        <svg width={width} height={height} role="img" aria-label="時間ごとの、仕切りの位置（20の帯）にいた平均人数のヒートマップ">
          {/* 背景（空のセルの場所が分かるように、ごく薄く） */}
          <rect className="heatmap__bg" x={MARGIN.left} y={MARGIN.top} width={plotW} height={plotH} />
          {bins.map((b, col) =>
            b.bands.map((v, row) => {
              const op = opacityOf(v);
              return op > 0 ? (
                <rect
                  key={`${col}-${row}`}
                  x={MARGIN.left + col * cellW + GAP / 2}
                  y={MARGIN.top + row * ROW_H + GAP / 2}
                  width={Math.max(0.5, cellW - GAP)}
                  height={ROW_H - GAP}
                  style={{ fill: 'var(--sum-heat)', fillOpacity: op }}
                />
              ) : null;
            })
          )}
          {/* ホバーしているセルの枠 */}
          {hover && (
            <rect
              className="heatmap__focus"
              x={MARGIN.left + hover.col * cellW}
              y={MARGIN.top + hover.row * ROW_H}
              width={cellW}
              height={ROW_H}
            />
          )}
          {/* 当たり判定（区切り×帯 の格子全体） */}
          <rect
            x={MARGIN.left}
            y={MARGIN.top}
            width={plotW}
            height={plotH}
            fill="transparent"
            onMouseMove={(e) => {
              const box = ref.current!.getBoundingClientRect();
              const x = e.clientX - box.left;
              const y = e.clientY - box.top;
              const col = Math.min(bins.length - 1, Math.max(0, Math.floor((x - MARGIN.left) / cellW)));
              const row = Math.min(NUM_BANDS - 1, Math.max(0, Math.floor((y - MARGIN.top) / ROW_H)));
              setHover({ col, row, x, y });
            }}
          />
          {/* 縦軸のラベル */}
          {yLabels.map(([row, label]) => (
            <g key={label}>
              <line className="bar-chart__grid" x1={MARGIN.left - 4} x2={MARGIN.left} y1={MARGIN.top + row * ROW_H} y2={MARGIN.top + row * ROW_H} />
              <text className="bar-chart__tick" x={MARGIN.left - 6} y={MARGIN.top + row * ROW_H} dy="0.32em" textAnchor="end">{label}</text>
            </g>
          ))}
          {/* 横軸（時刻） */}
          {ticks.map((i) => (
            <text key={i} className="bar-chart__tick" x={MARGIN.left + i * cellW} y={MARGIN.top + plotH + 16} textAnchor="start">
              {hhmm(bins[i].start)}
            </text>
          ))}
        </svg>

        {hover && bins[hover.col] && (
          <div className="bar-chart__tooltip" style={{ left: Math.min(Math.max(hover.x, 90), width - 90), top: Math.max(hover.y - 12, 0) }} aria-hidden="true">
            <div className="bar-chart__tooltip-title">
              {hhmm(bins[hover.col].start)}〜{hhmm(bins[hover.col].start + data.binMs)}
            </div>
            <div>{bandLabel(hover.row)}</div>
            <div className="bar-chart__tooltip-row">
              平均<strong>{fmtPeople(bins[hover.col].bands[hover.row])}人</strong>
            </div>
          </div>
        )}
      </div>

      {/* 凡例：薄い→濃い */}
      <div className="heatmap__legend" aria-hidden="true">
        <span>少ない</span>
        <span className="heatmap__ramp" />
        <span>多い（最大 平均{fmtPeople(maxV)}人）</span>
      </div>
    </div>
  );
};
