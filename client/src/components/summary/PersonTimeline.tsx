import React, { useState } from 'react';
import { GROUP_COLORS, GROUP_NAMES, hhmm, timeTickIndexes, useContainerWidth, type PersonRow, type TimelineData } from './common';

/**
 * 個人の推移（管理者だけ）
 * - 1人1行。時間ごとに、どのグループの画面配分だったかを色の帯で表す
 * - スマホは斜線、比率が分からない時間は薄い灰色
 */

const NAME_W = 132;
const ROW_H = 22;
const BAR_H = 12;
const AXIS_H = 22;

const groupLabelOf = (g: PersonRow['group']) => (g === 'mobile' ? 'スマホ' : g === 'unknown' ? '不明' : GROUP_NAMES[g]);

export const PersonTimeline: React.FC<{ data: TimelineData }> = ({ data }) => {
  const { ref, width } = useContainerWidth<HTMLDivElement>();
  const [hover, setHover] = useState<{ person: number; seg: number; x: number; y: number } | null>(null);
  const people = data.people ?? [];
  if (!data.range || people.length === 0) return <p className="summary-empty">この日の個人の記録はありません。</p>;

  const { from, to } = data.range;
  const plotX = NAME_W;
  const plotW = Math.max(100, width - NAME_W - 8);
  const xOf = (t: number) => plotX + ((t - from) / (to - from)) * plotW;
  const height = AXIS_H + people.length * ROW_H;
  const binCount = data.bins.length;
  const ticks = timeTickIndexes(binCount, plotW / Math.max(1, binCount));

  return (
    <div className="person-timeline">
      <div className="bar-chart__plot" ref={ref} onMouseLeave={() => setHover(null)}>
        <svg width={width} height={height} role="img" aria-label="参加者ごとの、画面の配分の推移">
          <defs>
            <pattern id="person-mobile-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" style={{ fill: 'var(--bg-tertiary)' }} />
              <line x1="0" y1="0" x2="0" y2="6" style={{ stroke: 'var(--text-secondary)' }} strokeWidth="2" />
            </pattern>
          </defs>
          {ticks.map((i) => {
            const x = plotX + (i / binCount) * plotW;
            return (
              <g key={i}>
                <line className="bar-chart__grid" x1={x} x2={x} y1={AXIS_H - 4} y2={height} />
                <text className="bar-chart__tick" x={x} y={12} textAnchor="start">{hhmm(data.bins[i].start)}</text>
              </g>
            );
          })}
          {people.map((p, pi) => {
            const y = AXIS_H + pi * ROW_H;
            return (
              <g key={p.name}>
                <text className="person-timeline__name" x={0} y={y + ROW_H / 2} dy="0.32em">
                  {p.name.length > 9 ? `${p.name.slice(0, 9)}…` : p.name}
                  <title>{`${p.name}（${groupLabelOf(p.group)}）`}</title>
                </text>
                {p.segments.map((s, si) => {
                  const x1 = xOf(Math.max(s.start, from));
                  const x2 = xOf(Math.min(s.end, to));
                  const fill =
                    s.device === 'mobile' ? 'url(#person-mobile-hatch)' : s.group === null ? 'var(--bg-tertiary)' : GROUP_COLORS[s.group];
                  return (
                    <rect
                      key={si}
                      x={x1}
                      y={y + (ROW_H - BAR_H) / 2}
                      width={Math.max(1, x2 - x1)}
                      height={BAR_H}
                      rx={2}
                      style={{ fill }}
                      opacity={hover && hover.person === pi && hover.seg !== si ? 0.6 : 1}
                      onMouseMove={(e) => {
                        const box = ref.current!.getBoundingClientRect();
                        setHover({ person: pi, seg: si, x: e.clientX - box.left, y: e.clientY - box.top });
                      }}
                    />
                  );
                })}
              </g>
            );
          })}
        </svg>

        {hover && (() => {
          const p = people[hover.person];
          const s = p.segments[hover.seg];
          const what = s.device === 'mobile' ? 'スマホ' : s.group === null ? '比率不明' : `${GROUP_NAMES[s.group]}（チャット${Math.round((1 - (s.ratio ?? 0)) * 100)}%）`;
          return (
            <div className="bar-chart__tooltip" style={{ left: Math.min(Math.max(hover.x, 100), width - 100), top: Math.max(hover.y - 12, 0) }} aria-hidden="true">
              <div className="bar-chart__tooltip-title">{p.name}</div>
              <div>{hhmm(s.start)}〜{hhmm(s.end)}：{what}</div>
              <div className="share-trend__tooltip-foot">
                この日：{groupLabelOf(p.group)}／投稿 チャット{p.chatPosts}件・ドキュメント{p.docPosts}件
              </div>
            </div>
          );
        })()}
      </div>

      {/* 表で見る（名前・グループ・投稿数） */}
      <details className="bar-chart__table">
        <summary>表で見る</summary>
        <table>
          <thead>
            <tr><th scope="col">名前</th><th scope="col">この日のグループ</th><th scope="col">チャット投稿</th><th scope="col">ドキュメント投稿</th></tr>
          </thead>
          <tbody>
            {people.map((p) => (
              <tr key={p.name}>
                <th scope="row">{p.name}</th>
                <td style={{ textAlign: 'left' }}>{groupLabelOf(p.group)}</td>
                <td>{p.chatPosts}</td>
                <td>{p.docPosts}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
};
