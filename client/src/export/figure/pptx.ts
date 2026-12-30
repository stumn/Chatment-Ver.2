import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { FONT_SIZE, INK, type Figure, type Mark } from './figure';

/**
 * 図を PowerPoint（1枚のスライド）にする。図の大きさは PNG と同じ横15cm。
 * - 棒グラフ：PowerPoint のグラフとして入れる（数値・色・棒の間隔をあとから変えられる）
 * - それ以外：図形と文字で入れ、1つのグループにまとめる
 */

const FONT = 'BIZ UDPゴシック';
const inch = (pt: number) => pt / 72;
const emu = (pt: number) => Math.round(pt * 12700);
const hex = (c: string) => c.slice(1).toUpperCase();
const MARGIN = 36; // スライドの端から図までの、最低限の余白

export async function figureToPptx(fig: Figure): Promise<Blob> {
  const { default: PptxGenJS } = await import('pptxgenjs');
  const pptx = new PptxGenJS();
  // ふつうは 16:9 の標準の大きさ。人数が多くて縦に長い図のときだけ、スライドを縦に伸ばす
  const slideW = 960;
  const slideH = Math.max(540, fig.height + MARGIN * 2);
  pptx.defineLayout({ name: 'FIGURE', width: inch(slideW), height: inch(slideH) });
  pptx.layout = 'FIGURE';
  pptx.theme = { headFontFace: FONT, bodyFontFace: FONT };
  const slide = pptx.addSlide();
  const ox = (slideW - fig.width) / 2;
  const oy = (slideH - fig.height) / 2;

  const add = (m: Mark) => {
    if (m.kind === 'text') {
      const w = 200;
      const x = m.align === 'left' ? m.x : m.align === 'right' ? m.x - w : m.x - w / 2;
      slide.addText(m.text, {
        x: inch(ox + x), y: inch(oy + m.y - 7), w: inch(w), h: inch(14),
        align: m.align, valign: 'middle', margin: 0, wrap: false, fontFace: FONT, fontSize: FONT_SIZE, color: hex(INK),
      });
    } else if (m.kind === 'line') {
      slide.addShape('line', {
        x: inch(ox + m.x1), y: inch(oy + m.y1), w: inch(m.x2 - m.x1), h: inch(m.y2 - m.y1),
        line: { color: hex(m.color), width: m.width, dashType: m.dash ? 'dash' : 'solid' },
      });
    } else if (m.kind === 'rect') {
      slide.addShape('rect', {
        x: inch(ox + m.x), y: inch(oy + m.y), w: inch(m.w), h: inch(m.h),
        ...(m.fill ? { fill: { color: hex(m.fill) } } : {}),
        ...(m.stroke ? { line: { color: hex(m.stroke), width: 0.75 } } : {}),
      });
    } else {
      const xs = m.points.map((q) => q[0]);
      const ys = m.points.map((q) => q[1]);
      const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
      const [x1, y1] = [Math.max(...xs), Math.max(...ys)];
      // 自由な形。ライブラリは対応しているが、型の一覧に載っていないので変換して渡す
      slide.addShape('custGeom' as 'rect', {
        x: inch(ox + x0), y: inch(oy + y0), w: inch(x1 - x0), h: inch(y1 - y0),
        fill: { color: hex(m.fill) },
        ...(m.stroke ? { line: { color: hex(m.stroke), width: 0.75 } } : {}),
        points: [
          ...m.points.map(([x, y], i) => ({ x: inch(x - x0), y: inch(y - y0), ...(i === 0 ? { moveTo: true } : {}) })),
          { close: true as const },
        ],
      });
    }
  };

  if (fig.native) {
    const { legendCount, bars } = fig.native;
    fig.marks.slice(0, legendCount).forEach(add);
    slide.addChart('bar', bars.series.map((s) => ({ name: s.name, labels: bars.categories, values: s.values })), {
      x: inch(ox), y: inch(oy + bars.top), w: inch(fig.width), h: inch(fig.height - bars.top),
      barDir: 'col',
      barGrouping: 'clustered',
      barGapWidthPct: bars.gapWidthPct,
      // 1系列なら項目ごと、2系列なら系列ごとの色
      chartColors: (bars.series.length === 1 ? bars.series[0].colors : bars.series.map((s) => s.colors[0])).map(hex),
      showLegend: false,
      showTitle: false,
      showValue: true,
      dataLabelPosition: 'outEnd',
      dataLabelFormatCode: '0',
      dataLabelFontFace: FONT,
      dataLabelFontSize: FONT_SIZE,
      dataLabelColor: hex(INK),
      catAxisLabelFontFace: FONT,
      catAxisLabelFontSize: FONT_SIZE,
      catAxisLabelColor: hex(INK),
      catGridLine: { style: 'none' },
      valAxisLabelFontFace: FONT,
      valAxisLabelFontSize: FONT_SIZE,
      valAxisLabelColor: hex(INK),
      valAxisLabelFormatCode: '0',
      valAxisMinVal: 0,
      valAxisMaxVal: bars.yMax,
      valAxisMajorUnit: bars.yStep,
      valAxisLineShow: false,
      valGridLine: { color: 'D9D9D9', size: 0.75 },
    });
  } else {
    fig.marks.forEach(add);
  }

  const raw = new Uint8Array((await pptx.write({ outputType: 'arraybuffer' })) as ArrayBuffer);
  const out = finishPptx(raw, fig.native ? null : { x: ox, y: oy, w: fig.width, h: fig.height });
  return new Blob([out as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
}

/** ライブラリでは指定できないところを、書き出した中身に足す */
export function finishPptx(raw: Uint8Array, group: { x: number; y: number; w: number; h: number } | null): Uint8Array {
  const files = unzipSync(raw);
  for (const name of Object.keys(files)) {
    if (/^ppt\/charts\/chart\d+\.xml$/.test(name)) {
      // グラフの文字は半角用のフォントしか指定されないので、日本語用にも同じフォントを指定する
      const xml = strFromU8(files[name]).replace(/<a:latin typeface="([^"]+)"\s*\/>(?!\s*<a:ea )/g, '<a:latin typeface="$1"/><a:ea typeface="$1"/>');
      files[name] = strToU8(xml);
    }
  }
  const slideName = 'ppt/slides/slide1.xml';
  if (group) {
    // 図形を1つのグループにまとめる（ばらばらだと、動かしたり貼り付けたりしにくいため）
    const box = `x="${emu(group.x)}" y="${emu(group.y)}"/>`;
    const ext = `cx="${emu(group.w)}" cy="${emu(group.h)}"/>`;
    const open = `</p:grpSpPr><p:grpSp><p:nvGrpSpPr><p:cNvPr id="100000" name="図"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off ${box}<a:ext ${ext}<a:chOff ${box}<a:chExt ${ext}</a:xfrm></p:grpSpPr>`;
    const xml = strFromU8(files[slideName]).replace('</p:grpSpPr>', () => open).replace('</p:spTree>', () => '</p:grpSp></p:spTree>');
    files[slideName] = strToU8(xml);
  }
  return zipSync(files);
}
