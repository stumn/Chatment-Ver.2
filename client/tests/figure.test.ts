import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { BAR_SHARE, FIGURE_WIDTH, MONO_PALETTE, barFigure, trendFigure, type Mark } from '../src/export/figure/figure';
import { setPngDensity } from '../src/export/figure/png';
import { finishPptx } from '../src/export/figure/pptx';

const measure = (t: string) => [...t].reduce((w, c) => w + (c.charCodeAt(0) < 128 ? 6 : 10), 0);
const rects = (marks: Mark[]) => marks.filter((m) => m.kind === 'rect');

describe('ダウンロード用の図', () => {
  it('横幅は15cm。棒と棒の間隔は、項目の数が違っても棒の幅に対して同じ', () => {
    expect((FIGURE_WIDTH / 72) * 2.54).toBeCloseTo(15);
    for (const n of [5, 10]) {
      const fig = barFigure({
        categories: Array.from({ length: n }, (_, i) => ({ label: [`${i}`, ''] as [string, string] })),
        series: [{ name: '人数', tone: 'group', values: new Array(n).fill(3) }],
        categoryGroups: new Array(n).fill(0),
        unit: '人',
      }, MONO_PALETTE, measure);
      const [a, b] = rects(fig.marks);
      expect((b.x - a.x - a.w) / a.w).toBeCloseTo((1 - BAR_SHARE) / BAR_SHARE);
      expect(fig.native!.bars.gapWidthPct).toBe(43);
    }
  });

  it('モノクロの両端は、指定の濃いグレーと薄いグレー', () => {
    expect(MONO_PALETTE.groups[0]).toBe('#595959');
    expect(MONO_PALETTE.groups[4]).toBe('#d0cece');
  });

  it('割合の推移：記録のない時刻は塗らずに空ける', () => {
    const bin = (i: number, groups: number[]) => ({ start: i * 60000, bands: [], groups, unknown: 0, mobile: 0 });
    const bins = [bin(0, [1, 0, 1, 0, 0]), bin(1, [0, 0, 0, 0, 0]), bin(2, [1, 0, 0, 0, 0])];
    const fig = trendFigure({ period: '', range: { from: 0, to: 180000 }, binMs: 60000, bins }, [], MONO_PALETTE, measure);
    expect(fig.marks.filter((m) => m.kind === 'poly')).toHaveLength(3); // 1つ目に2グループ、3つ目に1グループ
  });

  it('PNG に解像度を書き込む（CRC も正しい）', () => {
    const src = new Uint8Array(40).fill(7);
    const out = setPngDensity(src, 11811);
    expect(out.length).toBe(61);
    expect([...out.subarray(33, 54)]).toEqual([0, 0, 0, 9, 0x70, 0x48, 0x59, 0x73, 0, 0, 0x2e, 0x23, 0, 0, 0x2e, 0x23, 1, 0x78, 0xa5, 0x3f, 0x76]);
  });

  it('pptx：図形を1つのグループにまとめ、グラフに日本語用のフォントも指定する', () => {
    const raw = zipSync({
      'ppt/slides/slide1.xml': strToU8('<p:spTree><p:grpSpPr></p:grpSpPr><p:sp/></p:spTree>'),
      'ppt/charts/chart1.xml': strToU8('<a:latin typeface="F"/><a:latin typeface="F"/><a:ea typeface="F"/>'),
    });
    const files = unzipSync(finishPptx(raw, { x: 0, y: 0, w: 72, h: 72 }));
    expect(strFromU8(files['ppt/slides/slide1.xml'])).toMatch(/<\/p:grpSpPr><p:grpSp>.*<p:sp\/><\/p:grpSp><\/p:spTree>$/);
    expect(strFromU8(files['ppt/charts/chart1.xml'])).toBe('<a:latin typeface="F"/><a:ea typeface="F"/>'.repeat(2));
  });
});
