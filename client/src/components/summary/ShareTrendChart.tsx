import React, { useState } from 'react';
import { GROUP_COLORS, GROUP_NAMES, fmtPeople, hhmm, timeTickIndexes, useContainerWidth, type TimelineData } from './common';

/**
 * 5グループの割合の推移（100%積み上げの棒）
 * - 区切りごとに、比率が分かるPC表示の人の中で、各グループが占める割合
 * - 上から チャットだけ → … → ドキュメントだけ（ヒートマップと同じ向き）
 * - variant='snapshot'：一定間隔のスナップショット（平均ではなく、その瞬間の人数）として説明を出す
 */

const MARGIN = { top: 8, right: 8, bottom: 26, left: 40 };
const HEIGHT = 220;

export const ShareTrendChart: React.FC<{ data: TimelineData; variant?: 'average' | 'snapshot' }> = ({ data, variant = 'average' }) => {
  const isSnapshot = variant === 'snapshot';
  const { ref, width } = useContainerWidth<HTMLDivElement>();
  const [hover, setHover] = useState<{ col: number; x: number; y: number } | null>(null);

  const bins = data.bins;
  const plotW = Math.max(100, width - MARGIN.left - MARGIN.right);
  const plotH = HEIGHT - MARGIN.top - MARGIN.bottom;
  const cellW = plotW / Math.max(1, bins.length);
  const gap = cellW > 6 ? 1 : 0; // 区切りどうしのすき間（狭いときはなし）
  const ticks = timeTickIndexes(bins.length, cellW);
  const yOf = (share: number) => MARGIN.top + share * plotH;

  return (
    <div className="share-trend">
      <ul className="bar-chart__legend">
        {GROUP_NAMES.map((name, i) => (
          <li key={name}>
            <span className="bar-chart__swatch" style={{ background: GROUP_COLORS[i] }} aria-hidden="true" />
            {name}
          </li>
        ))}
      </ul>
      <div className="bar-chart__plot" ref={ref} onMouseLeave={() => setHover(null)}>
        <svg width={width} height={HEIGHT} role="img" aria-label={isSnapshot ? '一定間隔で保存した、5グループの割合の推移' : '時間ごとの、5グループの割合の推移'}>
          {[0, 0.5, 1].map((s) => (
            <g key={s}>
              <line className={s === 1 ? 'bar-chart__baseline' : 'bar-chart__grid'} x1={MARGIN.left} x2={MARGIN.left + plotW} y1={yOf(s)} y2={yOf(s)} />
              <text className="bar-chart__tick" x={MARGIN.left - 6} y={yOf(s)} dy="0.32em" textAnchor="end">{Math.round((1 - s) * 100)}%</text>
            </g>
          ))}
          {bins.map((b, col) => {
            const total = b.groups.reduce((a, v) => a + v, 0);
            if (total <= 0) return null;
            let acc = 0;
            return (
              <g key={col} opacity={hover && hover.col !== col ? 0.55 : 1}>
                {b.groups.map((v, gi) => {
                  const share = v / total;
                  const y = yOf(acc);
                  acc += share;
                  return share > 0 ? (
                    <rect
                      key={gi}
                      x={MARGIN.left + col * cellW + gap / 2}
                      y={y}
                      width={Math.max(0.5, cellW - gap)}
                      height={share * plotH}
                      style={{ fill: GROUP_COLORS[gi] }}
                    />
                  ) : null;
                })}
              </g>
            );
          })}
          {/* 当たり判定 */}
          <rect
            x={MARGIN.left}
            y={MARGIN.top}
            width={plotW}
            height={plotH}
            fill="transparent"
            onMouseMove={(e) => {
              const box = ref.current!.getBoundingClientRect();
              const x = e.clientX - box.left;
              const col = Math.min(bins.length - 1, Math.max(0, Math.floor((x - MARGIN.left) / cellW)));
              setHover({ col, x, y: e.clientY - box.top });
            }}
          />
          {ticks.map((i) => (
            <text key={i} className="bar-chart__tick" x={MARGIN.left + i * cellW} y={MARGIN.top + plotH + 16} textAnchor="start">
              {hhmm(bins[i].start)}
            </text>
          ))}
        </svg>

        {hover && bins[hover.col] && (() => {
          const b = bins[hover.col];
          const total = b.groups.reduce((a, v) => a + v, 0);
          return (
            <div
              className="bar-chart__tooltip"
              // 説明が長いので、カーソルの上下左右のうち広いほうに出す（端で切れないように）
              style={{
                left: hover.x > width / 2 ? hover.x - 12 : hover.x + 12,
                top: hover.y > HEIGHT / 2 ? hover.y - 12 : hover.y + 12,
                transform: `translate(${hover.x > width / 2 ? '-100%' : '0'}, ${hover.y > HEIGHT / 2 ? '-100%' : '0'})`,
              }}
              aria-hidden="true"
            >
              <div className="bar-chart__tooltip-title">
                {isSnapshot ? `${hhmm(b.start)} の分布` : `${hhmm(b.start)}〜${hhmm(b.start + data.binMs)}`}
              </div>
              {isSnapshot && b.missing ? (
                <div>この時刻の記録はありません（参加者がいなかったか、サーバーが止まっていた）</div>
              ) : total <= 0 ? (
                <div>{isSnapshot ? '仕切りを使っている参加者がいません' : '比率が分かる参加者がいません'}</div>
              ) : (
                GROUP_NAMES.map((name, gi) => (
                  <div key={name} className="bar-chart__tooltip-row">
                    <span className="bar-chart__swatch" style={{ background: GROUP_COLORS[gi] }} aria-hidden="true" />
                    <span>{name}</span>
                    <strong>{isSnapshot ? `${b.groups[gi]}人（${Math.round((b.groups[gi] / total) * 100)}%）` : `${Math.round((b.groups[gi] / total) * 100)}%`}</strong>
                  </div>
                ))
              )}
              {!(isSnapshot && b.missing) && (
                <div className="share-trend__tooltip-foot">
                  {isSnapshot
                    ? `仕切りを使っていた人 ${total}人${typeof b.connected === 'number' ? `（接続 ${b.connected}、うちスマホ ${b.mobile}）` : ''}`
                    : `平均 ${fmtPeople(total)}人（ほかに比率不明 ${fmtPeople(b.unknown)}人、スマホ ${fmtPeople(b.mobile)}人）`}
                </div>
              )}
            </div>
          );
        })()}
      </div>
    </div>
  );
};
