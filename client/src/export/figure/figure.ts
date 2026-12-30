import { GROUP_NAMES, NUM_BANDS, hhmm, niceTicks, timeTickIndexes, type PersonRow, type SnapshotTrigger, type TimelineData } from '../../components/summary/common';

/**
 * ダウンロード用の図（横15cm・文字10ポイント）を組み立てる。
 * - 図は「四角・線・多角形・文字」の並び（Mark[]）で表す。単位はすべてポイント（1/72インチ）。
 *   同じ並びを、PNG（png.ts）と PowerPoint（pptx.ts）の両方に描くので、見た目がそろう。
 * - 画面のグラフと違い、いつも白い背景。棒の説明（ツールチップ）などは付けない。
 */

export const FIGURE_WIDTH_CM = 15;
export const FIGURE_WIDTH = (FIGURE_WIDTH_CM / 2.54) * 72;
export const FONT_SIZE = 10;
const LINE_H = 13;

export type Mark =
  | { kind: 'rect'; x: number; y: number; w: number; h: number; fill?: string; stroke?: string }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; color: string; width: number; dash?: boolean }
  | { kind: 'poly'; points: [number, number][]; fill: string; stroke?: string }
  /** y は文字の高さの真ん中。x は align に応じて左端・中央・右端 */
  | { kind: 'text'; x: number; y: number; text: string; align: 'left' | 'center' | 'right' };

/** 棒グラフの元の数。PowerPoint では、これを使って編集できる本物のグラフにする */
export interface NativeBars {
  /** グラフの上端（これより上は凡例） */
  top: number;
  categories: string[];
  series: { name: string; values: number[]; colors: string[] }[];
  yMax: number;
  yStep: number;
  /** 棒の幅を100としたときの、項目と項目の間隔 */
  gapWidthPct: number;
}

export interface Figure {
  width: number;
  height: number;
  marks: Mark[];
  /** 棒グラフのとき：marks のうち、最初の legendCount 個（凡例と単位）のあとは bars で置きかえられる */
  native?: { legendCount: number; bars: NativeBars };
}

/** 文字の幅（10ポイントのときのポイント数）を返す関数 */
export type Measure = (text: string) => number;

export type Variant = 'color' | 'mono';

export interface Palette {
  /** 5グループ（チャットだけ 〜 ドキュメントだけ） */
  groups: string[];
  chat: string;
  doc: string;
  heat: string;
  marks: Record<SnapshotTrigger | 'manual', string>;
  /** 自動保存の印を、色ではなく形で見分けるか */
  markByShape: boolean;
  /** 割合の推移で、グループの境目に引く線（モノクロは濃さの差が小さいので、白い線で区切る） */
  trendStroke?: string;
}

export const INK = '#000000';
const GRID = '#d9d9d9';
const AXIS = '#7f7f7f';

/** モノクロ：濃いグレー（チャット側）から薄いグレー（ドキュメント側）へ。両端の2色を基準にしている */
const MONO_DARK = '#595959';
const MONO_LIGHT = '#d0cece';

/** 2色を混ぜる（t=0 なら a、1 なら b） */
export function mixHex(a: string, b: string, t: number): string {
  const at = (s: string, i: number) => parseInt(s.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2].map((i) => Math.round(at(a, i) + (at(b, i) - at(a, i)) * t).toString(16).padStart(2, '0')).join('')}`;
}

export const MONO_PALETTE: Palette = {
  groups: [0, 1, 2, 3, 4].map((i) => mixHex(MONO_DARK, MONO_LIGHT, i / 4)),
  chat: MONO_DARK,
  doc: MONO_LIGHT,
  heat: '#404040',
  marks: { ratio: INK, posts: INK, logins: INK, manual: INK },
  markByShape: true,
  trendStroke: '#ffffff',
};

/** カラー：画面のライト表示と同じ色。5グループの色だけは、画面の CSS 変数から読んで渡す */
export function colorPalette(groups: string[]): Palette {
  return {
    groups,
    // summary.css（ライト）の --sum-* と同じ
    chat: '#e8793a',
    doc: '#3b82f6',
    heat: '#7c3aed',
    marks: { ratio: '#3b82f6', posts: '#15803d', logins: '#a21caf', manual: '#7f7f7f' },
    markByShape: false,
  };
}

// ─── 共通の部品 ───

const text = (x: number, y: number, t: string, align: 'left' | 'center' | 'right' = 'left'): Mark => ({ kind: 'text', x, y, text: t, align });

interface LegendItem {
  label: string;
  draw: (x: number, cy: number) => Mark[];
}
const swatch = (label: string, fill: string): LegendItem => ({
  label,
  draw: (x, cy) => [{ kind: 'rect', x, y: cy - 4, w: 8, h: 8, fill }],
});

/** 凡例。横に並べ、入りきらなければ次の行へ。戻り値の height は、その下の余白を含む */
function legend(items: LegendItem[], measure: Measure, top = 0): { marks: Mark[]; height: number } {
  const marks: Mark[] = [];
  let x = 0;
  let row = 0;
  for (const it of items) {
    const w = 11 + measure(it.label);
    if (x > 0 && x + w > FIGURE_WIDTH) {
      x = 0;
      row++;
    }
    const cy = top + row * (LINE_H + 1) + LINE_H / 2;
    marks.push(...it.draw(x, cy), text(x + 11, cy, it.label));
    x += w + 10;
  }
  return { marks, height: items.length ? (row + 1) * (LINE_H + 1) + 6 : 0 };
}

export const groupLegendItems = (p: Palette) => GROUP_NAMES.map((n, i) => swatch(n, p.groups[i]));

/** 横軸の時刻。図の右端からはみ出すものは書かない */
function timeAxis(data: TimelineData, left: number, plotW: number, y: number, measure: Measure): Mark[] {
  const cellW = plotW / Math.max(1, data.bins.length);
  return timeTickIndexes(data.bins.length, cellW, 44).flatMap((i) => {
    const x = left + i * cellW;
    const label = hhmm(data.bins[i].start);
    if (x + measure(label) / 2 > FIGURE_WIDTH) return [];
    return [
      { kind: 'line', x1: x, x2: x, y1: y, y2: y + 3, color: AXIS, width: 0.75 } as Mark,
      text(x, y + 11, label, 'center'),
    ];
  });
}

// ─── 棒グラフ ───

/** 棒（2系列なら2本の組）の幅が、1項目の幅に占める割合。残りが項目どうしの間隔になる */
export const BAR_SHARE = 0.7;

export interface BarFigureInput {
  categories: { label: [string, string]; note?: string }[];
  /** 1系列のときは categoryGroups（項目ごとのグループ番号）で色を決める */
  series: { name: string; tone: 'group' | 'chat' | 'doc'; values: number[] }[];
  categoryGroups: number[];
  unit: string;
  /** 5グループの色の凡例を付けるか（10%ごとのグラフ用） */
  groupLegend?: boolean;
}

export function barFigure(input: BarFigureInput, p: Palette, measure: Measure): Figure {
  const { categories, series, unit } = input;
  const multi = series.length > 1;
  const colorsOf = (s: BarFigureInput['series'][number]) =>
    categories.map((_, ci) => (s.tone === 'group' ? p.groups[input.categoryGroups[ci]] : p[s.tone]));

  const lg = legend(
    multi ? series.map((s) => swatch(s.name, colorsOf(s)[0])) : input.groupLegend ? groupLegendItems(p) : [],
    measure
  );
  const marks: Mark[] = [...lg.marks];
  const top = lg.height;

  const max = Math.max(0, ...series.flatMap((s) => s.values));
  const ticks = niceTicks(max);
  const yMax = ticks[ticks.length - 1];
  const unitLabel = `（${unit}）`;
  const left = Math.ceil(Math.max(measure(unitLabel), ...ticks.map((t) => measure(String(t))))) + 6;
  marks.push(text(left - 4, top + LINE_H / 2, unitLabel, 'right'));
  const legendCount = marks.length;

  const plotW = FIGURE_WIDTH - left;
  const plotTop = top + 26;
  const plotH = 165;
  const yOf = (v: number) => plotTop + plotH - (v / yMax) * plotH;
  for (const t of ticks) {
    marks.push({ kind: 'line', x1: left, x2: FIGURE_WIDTH, y1: yOf(t), y2: yOf(t), color: t === 0 ? AXIS : GRID, width: 0.75 });
    marks.push(text(left - 6, yOf(t), String(t), 'right'));
  }

  const bandW = plotW / categories.length;
  const barW = (bandW * BAR_SHARE) / series.length;
  // 項目名が幅に入らないときは2行に分ける（基準の説明は、数字の前で分ける）
  const split = (s: string, at: number) => (measure(s) > bandW - 2 && at > 0 ? [s.slice(0, at), s.slice(at)] : [s]);
  const lines = categories.map((c) => [
    ...c.label.filter(Boolean).flatMap((l) => split(l, Math.ceil(l.length / 2))),
    ...(c.note ? split(`（${c.note}）`, `（${c.note}）`.search(/\d/)) : []),
  ]);

  categories.forEach((_, ci) => {
    const bandX = left + ci * bandW;
    const barX = bandX + (bandW * (1 - BAR_SHARE)) / 2;
    // 2本の棒の数字がぶつかるときは、左右に少し開く
    const widths = series.map((s) => measure(String(s.values[ci] ?? 0)));
    const shift = multi ? Math.max(0, ((widths[0] + widths[1]) / 2 + 2 - barW) / 2) : 0;
    series.forEach((s, si) => {
      const v = s.values[ci] ?? 0;
      const x = barX + si * barW;
      if (v > 0) marks.push({ kind: 'rect', x, y: yOf(v), w: barW, h: plotTop + plotH - yOf(v), fill: colorsOf(s)[ci] });
      marks.push(text(x + barW / 2 + (si === 0 ? -shift : shift), yOf(v) - 8, String(v), 'center'));
    });
    lines[ci].forEach((l, li) => marks.push(text(bandX + bandW / 2, plotTop + plotH + 11 + li * LINE_H, l, 'center')));
  });

  return {
    width: FIGURE_WIDTH,
    height: plotTop + plotH + 6 + Math.max(1, ...lines.map((l) => l.length)) * LINE_H,
    marks,
    native: {
      legendCount,
      bars: {
        top: top + LINE_H,
        categories: lines.map((l) => l.join('\n')),
        series: series.map((s) => ({ name: s.name, values: s.values, colors: colorsOf(s) })),
        yMax,
        yStep: ticks[1] - ticks[0],
        gapWidthPct: Math.round(((1 - BAR_SHARE) / (BAR_SHARE / series.length)) * 100),
      },
    },
  };
}

// ─── ヒートマップ ───

export function heatmapFigure(data: TimelineData, p: Palette, measure: Measure): Figure {
  const yLabels: [number, string][] = [[0, 'チャット100%'], [NUM_BANDS / 2, '半々'], [NUM_BANDS, 'ドキュメント100%']];
  const left = Math.ceil(Math.max(...yLabels.map(([, l]) => measure(l)))) + 8;
  const top = LINE_H / 2;
  const rowH = 9;
  const plotW = FIGURE_WIDTH - left;
  const plotH = rowH * NUM_BANDS;
  const cellW = plotW / Math.max(1, data.bins.length);
  const maxV = Math.max(0, ...data.bins.flatMap((b) => b.bands));
  // 画面と同じ濃さ（0より大きい値は少なくとも15%）。透明にせず、白と混ぜた色で塗る
  const shade = (ratio: number) => mixHex('#ffffff', p.heat, 0.15 + 0.85 * ratio);

  const marks: Mark[] = [{ kind: 'rect', x: left, y: top, w: plotW, h: plotH, fill: '#f7f7f7' }];
  data.bins.forEach((b, col) => b.bands.forEach((v, row) => {
    if (v > 0) marks.push({ kind: 'rect', x: left + col * cellW, y: top + row * rowH, w: cellW, h: rowH, fill: shade(v / maxV) });
  }));
  for (const [row, label] of yLabels) {
    const y = top + row * rowH;
    marks.push({ kind: 'line', x1: left - 4, x2: left, y1: y, y2: y, color: AXIS, width: 0.75 }, text(left - 6, y, label, 'right'));
  }
  marks.push(...timeAxis(data, left, plotW, top + plotH, measure));

  // 凡例：薄い→濃い
  const cy = top + plotH + 32;
  let x = left;
  marks.push(text(x, cy, '少ない'));
  x += measure('少ない') + 6;
  for (let i = 0; i < 10; i++) marks.push({ kind: 'rect', x: x + i * 9, y: cy - 4, w: 9, h: 8, fill: shade(i / 9) });
  marks.push(text(x + 96, cy, `多い（最大 平均${maxV.toFixed(1)}人）`));
  return { width: FIGURE_WIDTH, height: cy + LINE_H / 2 + 1, marks };
}

// ─── 5グループの割合の推移 ───

export interface TrendMarker {
  at: number;
  kind: SnapshotTrigger | 'manual';
}

const MARK_NAMES: Record<TrendMarker['kind'], string> = {
  ratio: '仕切りの分布が大きく変わった',
  posts: '投稿が多い',
  logins: '入室が多い',
  manual: '手動で保存',
};

/** 印（中心 cx、下端 bottom、幅10） */
function markerShape(kind: TrendMarker['kind'], cx: number, bottom: number, p: Palette): Mark {
  const fill = p.marks[kind];
  const t = bottom - 8;
  if (p.markByShape) {
    if (kind === 'posts') return { kind: 'poly', fill, points: [[cx, t], [cx + 4, t + 4], [cx, t + 8], [cx - 4, t + 4]] };
    if (kind === 'logins') return { kind: 'poly', fill, points: [[cx - 3, t + 1], [cx + 3, t + 1], [cx + 3, t + 7], [cx - 3, t + 7]] };
    if (kind === 'manual') return { kind: 'poly', fill: '#ffffff', stroke: fill, points: [[cx - 4, t], [cx + 4, t], [cx, t + 8]] };
  }
  return { kind: 'poly', fill, points: [[cx - 4, t], [cx + 4, t], [cx, t + 8]] };
}

export function trendFigure(data: TimelineData, markers: TrendMarker[], p: Palette, measure: Measure): Figure {
  const lg = legend(groupLegendItems(p), measure);
  const marks = [...lg.marks];
  let top = lg.height;
  if (markers.length > 0) {
    const kinds = (Object.keys(MARK_NAMES) as TrendMarker['kind'][]).filter((k) => markers.some((m) => m.kind === k));
    const ml = legend(kinds.map((k) => ({ label: MARK_NAMES[k], draw: (x, cy) => [markerShape(k, x + 4, cy + 4, p)] })), measure, top - 4);
    marks.push(...ml.marks);
    top += ml.height + 8;
  }
  top += 3;

  const left = Math.ceil(measure('100%')) + 8;
  const plotW = FIGURE_WIDTH - left;
  const plotH = 160;
  const bins = data.bins;
  const cellW = plotW / Math.max(1, bins.length);
  const yOf = (share: number) => top + share * plotH;
  for (const s of [0, 0.5, 1]) {
    marks.push({ kind: 'line', x1: left, x2: FIGURE_WIDTH, y1: yOf(s), y2: yOf(s), color: s === 1 ? AXIS : GRID, width: 0.75 });
    marks.push(text(left - 6, yOf(s), `${Math.round((1 - s) * 100)}%`, 'right'));
  }

  // 記録のある区切りが続くところを1つの帯とし、グループごとに階段状の多角形1つで描く
  // （区切りごとに四角を並べると、PowerPoint の図形が数千個になって動かしにくいため）
  const totals = bins.map((b) => b.groups.reduce((a, v) => a + v, 0));
  for (let start = 0; start < bins.length; start++) {
    if (totals[start] <= 0) continue;
    let end = start;
    while (end < bins.length && totals[end] > 0) end++;
    for (let gi = 0; gi < GROUP_NAMES.length; gi++) {
      if (!bins.slice(start, end).some((b) => b.groups[gi] > 0)) continue;
      const upper: [number, number][] = [];
      const lower: [number, number][] = [];
      for (let i = start; i < end; i++) {
        const before = bins[i].groups.slice(0, gi).reduce((a, v) => a + v, 0) / totals[i];
        const after = before + bins[i].groups[gi] / totals[i];
        for (const x of [left + i * cellW, left + (i + 1) * cellW]) {
          upper.push([x, yOf(before)]);
          lower.push([x, yOf(after)]);
        }
      }
      marks.push({ kind: 'poly', points: [...upper, ...lower.reverse()], fill: p.groups[gi], stroke: p.trendStroke });
    }
    start = end;
  }
  marks.push(...timeAxis(data, left, plotW, top + plotH, measure));

  for (const m of markers) {
    // 画面と同じく、いちばん近い区切りの真ん中に付ける
    const col = Math.min(bins.length - 1, Math.max(0, Math.round((m.at - bins[0].start) / Math.max(1, data.binMs))));
    const cx = left + (col + 0.5) * cellW;
    marks.push({ kind: 'line', x1: cx, x2: cx, y1: top, y2: top + plotH, color: p.marks[m.kind], width: 1, dash: true });
    marks.push(markerShape(m.kind, cx, top - 1, p));
  }
  return { width: FIGURE_WIDTH, height: top + plotH + 19, marks };
}

// ─── 個人の推移 ───

/** 幅に入るところまでで切り、切ったら … を付ける */
function truncate(s: string, maxW: number, measure: Measure): string {
  if (measure(s) <= maxW) return s;
  const chars = [...s];
  while (chars.length > 1 && measure(`${chars.join('')}…`) > maxW) chars.pop();
  return `${chars.join('')}…`;
}

export function personFigure(data: TimelineData, people: PersonRow[], p: Palette, measure: Measure): Figure {
  // スマホは白抜きの枠、比率が分からない時間は細い線（モノクロでもグループの色と見分けられるように）
  const mobileBar = (x: number, w: number, cy: number): Mark => ({ kind: 'rect', x, y: cy - 3.5, w, h: 7, fill: '#ffffff', stroke: AXIS });
  const unknownBar = (x: number, w: number, cy: number): Mark => ({ kind: 'line', x1: x, x2: x + w, y1: cy, y2: cy, color: AXIS, width: 1 });
  const lg = legend([
    ...groupLegendItems(p),
    { label: 'スマホ', draw: (x, cy) => [mobileBar(x, 8, cy)] },
    { label: '比率が分からない時間', draw: (x, cy) => [unknownBar(x, 8, cy)] },
  ], measure);
  const marks = [...lg.marks];
  const top = lg.height;
  const rowH = 14;
  const plotH = people.length * rowH;
  const nameW = 90;
  const names = people.map((x) => truncate(x.name, nameW, measure));
  const left = Math.ceil(Math.max(0, ...names.map(measure))) + 8;
  const plotW = FIGURE_WIDTH - left;
  const { from, to } = data.range!;
  const xOf = (t: number) => left + ((Math.min(to, Math.max(from, t)) - from) / (to - from)) * plotW;

  people.forEach((person, pi) => {
    const cy = top + (pi + 0.5) * rowH;
    marks.push(text(0, cy, names[pi]));
    for (const s of person.segments) {
      const x = xOf(s.start);
      const w = Math.max(0.5, xOf(s.end) - x);
      if (s.device === 'mobile') marks.push(mobileBar(x, w, cy));
      else if (s.group === null) marks.push(unknownBar(x, w, cy));
      else marks.push({ kind: 'rect', x, y: cy - 4, w, h: 8, fill: p.groups[s.group] });
    }
  });
  marks.push({ kind: 'line', x1: left, x2: FIGURE_WIDTH, y1: top + plotH, y2: top + plotH, color: AXIS, width: 0.75 });
  marks.push(...timeAxis(data, left, plotW, top + plotH, measure));
  return { width: FIGURE_WIDTH, height: top + plotH + 19, marks };
}
