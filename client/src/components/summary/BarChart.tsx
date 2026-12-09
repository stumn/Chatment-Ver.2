import React, { useState } from 'react';
import { useContainerWidth } from './common';

/**
 * ライブラリを使わない、SVGの縦棒グラフ。
 * - categories：横軸の項目（ラベルは2行まで）
 * - series：棒の系列。1系列なら categoryColors で項目ごとに色を変えられる。
 *   2系列以上なら、項目ごとに棒を横に並べ、凡例を出す。
 * - 色は CSS 変数（例：'var(--sum-chat-only)'）で渡す。ダークモードは CSS 側で切り替わる。
 */

export interface BarCategory {
  key: string;
  label: [string, string];
  /** 名前の下に小さく添える説明（例：'チャット90%以上'）。かっこ付きで表示する */
  note?: string;
}

export interface BarSeries {
  key: string;
  name: string;
  color?: string;
  values: number[];
}

interface BarChartProps {
  categories: BarCategory[];
  series: BarSeries[];
  /** 1系列のとき、項目ごとの色 */
  categoryColors?: string[];
  /** 値の単位（ツールチップと縦軸の見出しに使う） */
  unit: string;
  /** 読み上げ用の説明 */
  ariaLabel: string;
  height?: number;
  /** 「表で見る」を出すか（管理者のときだけ出す） */
  showTable?: boolean;
  /** 表の1列目の見出し */
  tableHeading?: string;
}

const MARGIN = { top: 24, right: 8, bottom: 48, left: 40 };
const BAR_MAX_WIDTH = 56;
const BAR_GAP = 2; // 隣り合う棒のすき間
const RADIUS = 4; // 棒の上の角の丸み

/** 縦軸の目盛り（1・2・5 の倍数で、5本前後になるように） */
function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const rough = max / 5;
  const pow = Math.pow(10, Math.floor(Math.log10(rough)));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= rough) ?? pow * 10);
  const top = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(Math.round(v));
  return ticks;
}

/** 上の角だけ丸い棒（下は軸に接する） */
function barPath(x: number, y: number, w: number, h: number): string {
  if (h <= 0) return '';
  const r = Math.min(RADIUS, w / 2, h);
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

export const BarChart: React.FC<BarChartProps> = ({ categories, series, categoryColors, unit, ariaLabel, height = 300, showTable = false, tableHeading = 'グループ' }) => {
  // 親の幅に合わせて描き直す（文字の大きさを保つため、viewBox で縮めない）
  const { ref: wrapRef, width } = useContainerWidth<HTMLDivElement>();
  const [hover, setHover] = useState<{ ci: number; x: number; y: number } | null>(null);

  const plotW = Math.max(100, width - MARGIN.left - MARGIN.right);
  const bandW = plotW / categories.length;
  const groupW = Math.min(bandW * 0.7, BAR_MAX_WIDTH * series.length + BAR_GAP * (series.length - 1));
  const barW = (groupW - BAR_GAP * (series.length - 1)) / series.length;
  const multi = series.length > 1;

  // 横軸のラベルが隣とぶつからないよう、項目の幅に合わせて文字を小さくする（9〜12px）。
  // 9px でも入らない語は、真ん中で2行に分ける（例：ドキュ／メント）
  const longestLabel = Math.max(1, ...categories.flatMap((c) => c.label.map((l) => l.length)));
  const labelFontSize = Math.max(9, Math.min(12, Math.floor((bandW - 4) / longestLabel)));
  const fitChars = Math.max(2, Math.floor((bandW - 4) / labelFontSize));
  const labelLines = categories.map((c) =>
    c.label.filter(Boolean).flatMap((l) => (l.length > fitChars ? [l.slice(0, Math.ceil(l.length / 2)), l.slice(Math.ceil(l.length / 2))] : [l]))
  );
  // 名前の下の説明（かっこ付き）。名前より1px小さくし、入らなければ数字の前で2行に分ける
  // （例：（ドキュメント／90%以上））
  const noteFontSize = Math.max(9, labelFontSize - 1);
  const noteFitChars = Math.max(2, Math.floor((bandW - 4) / noteFontSize));
  const noteLines = categories.map((c) => {
    if (!c.note) return [];
    const text = `（${c.note}）`;
    if (text.length <= noteFitChars) return [text];
    const cut = text.search(/\d/);
    return cut > 1 ? [text.slice(0, cut), text.slice(cut)] : [text];
  });
  // 下の余白は、ラベルと説明の行数に合わせて広げる
  const maxLines = Math.max(1, ...labelLines.map((l) => l.length));
  const maxNoteLines = Math.max(0, ...noteLines.map((l) => l.length));
  const marginBottom = Math.max(
    MARGIN.bottom,
    Math.ceil(18 + (maxLines - 1) * labelFontSize * 1.25 + maxNoteLines * noteFontSize * 1.3 + labelFontSize + 6)
  );

  const plotH = height - MARGIN.top - marginBottom;
  const maxValue = Math.max(0, ...series.flatMap((s) => s.values));
  const ticks = niceTicks(maxValue);
  const yMax = ticks[ticks.length - 1];
  const yOf = (v: number) => MARGIN.top + plotH - (v / yMax) * plotH;

  const colorOf = (si: number, ci: number) =>
    (!multi && categoryColors?.[ci]) || series[si].color || 'var(--text-secondary)';

  return (
    <div className="bar-chart">
      {multi && (
        <ul className="bar-chart__legend">
          {series.map((s, si) => (
            <li key={s.key}>
              <span className="bar-chart__swatch" style={{ background: colorOf(si, 0) }} aria-hidden="true" />
              {s.name}
            </li>
          ))}
        </ul>
      )}
      <div className="bar-chart__plot" ref={wrapRef} onMouseLeave={() => setHover(null)}>
        <svg width={width} height={height} role="img" aria-label={ariaLabel}>
          {/* 目盛りと補助線（控えめに） */}
          {ticks.map((t) => (
            <g key={t}>
              <line
                className={t === 0 ? 'bar-chart__baseline' : 'bar-chart__grid'}
                x1={MARGIN.left} x2={MARGIN.left + plotW} y1={yOf(t)} y2={yOf(t)}
              />
              <text className="bar-chart__tick" x={MARGIN.left - 6} y={yOf(t)} dy="0.32em" textAnchor="end">{t}</text>
            </g>
          ))}
          <text className="bar-chart__unit" x={MARGIN.left - 6} y={MARGIN.top - 10} textAnchor="end">（{unit}）</text>

          {categories.map((c, ci) => {
            const bandX = MARGIN.left + ci * bandW;
            const groupX = bandX + (bandW - groupW) / 2;
            const isHover = hover?.ci === ci;
            return (
              <g key={c.key}>
                {/* ホバー用の当たり判定（棒より広く、項目の列全体） */}
                <rect
                  className={`bar-chart__hit ${isHover ? 'is-hover' : ''}`}
                  x={bandX} y={MARGIN.top} width={bandW} height={plotH}
                  tabIndex={0}
                  aria-label={`${c.label.join('')}${c.note ? `（${c.note}）` : ''}:${series.map((s) => `${multi ? s.name + ' ' : ''}${s.values[ci]}${unit}`).join('、')}`}
                  onMouseMove={(e) => {
                    const box = wrapRef.current!.getBoundingClientRect();
                    setHover({ ci, x: e.clientX - box.left, y: e.clientY - box.top });
                  }}
                  onFocus={() => setHover({ ci, x: bandX + bandW / 2, y: MARGIN.top + plotH / 3 })}
                  onBlur={() => setHover(null)}
                />
                {series.map((s, si) => {
                  const v = s.values[ci] ?? 0;
                  const x = groupX + si * (barW + BAR_GAP);
                  const y = yOf(v);
                  return (
                    <g key={s.key} pointerEvents="none">
                      <path d={barPath(x, y, barW, MARGIN.top + plotH - y)} style={{ fill: colorOf(si, ci) }} />
                      <text className="bar-chart__value" x={x + barW / 2} y={y - 6} textAnchor="middle">{v}</text>
                    </g>
                  );
                })}
                {/* 横軸のラベル（2行） */}
                <text className="bar-chart__label" x={bandX + bandW / 2} y={MARGIN.top + plotH + 18} textAnchor="middle" style={{ fontSize: labelFontSize }}>
                  {labelLines[ci].map((line, li) => (
                    <tspan key={li} x={bandX + bandW / 2} dy={li === 0 ? 0 : '1.25em'}>{line}</tspan>
                  ))}
                </text>
                {noteLines[ci].length > 0 && (
                  <text
                    className="bar-chart__label-note"
                    x={bandX + bandW / 2}
                    y={MARGIN.top + plotH + 18 + (labelLines[ci].length - 1) * labelFontSize * 1.25 + noteFontSize * 1.4}
                    textAnchor="middle"
                    style={{ fontSize: noteFontSize }}
                  >
                    {noteLines[ci].map((line, li) => (
                      <tspan key={li} x={bandX + bandW / 2} dy={li === 0 ? 0 : '1.3em'}>{line}</tspan>
                    ))}
                  </text>
                )}
              </g>
            );
          })}
        </svg>

        {hover && (
          <div
            className="bar-chart__tooltip"
            style={{
              left: Math.min(Math.max(hover.x, 70), width - 70),
              top: Math.max(hover.y - 12, 0),
            }}
            aria-hidden="true"
          >
            <div className="bar-chart__tooltip-title">{categories[hover.ci].label.join('')}</div>
            {series.map((s, si) => (
              <div key={s.key} className="bar-chart__tooltip-row">
                <span className="bar-chart__swatch" style={{ background: colorOf(si, hover.ci) }} aria-hidden="true" />
                {multi && <span>{s.name}</span>}
                <strong>{s.values[hover.ci]}{unit}</strong>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 表で見る（管理者だけ。色に頼らず数字で確かめられるように） */}
      {showTable && (
        <details className="bar-chart__table">
          <summary>表で見る</summary>
          <table>
            <thead>
              <tr>
                <th scope="col">{tableHeading}</th>
                {series.map((s) => <th key={s.key} scope="col">{multi ? s.name : `${unit}数`}</th>)}
              </tr>
            </thead>
            <tbody>
              {categories.map((c, ci) => (
                <tr key={c.key}>
                  <th scope="row">{c.label.join('')}</th>
                  {series.map((s) => <td key={s.key}>{s.values[ci]}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
};
