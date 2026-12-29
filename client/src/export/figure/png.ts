import { FONT_SIZE, INK, type Figure, type Measure } from './figure';

/** 図を PNG にする（300dpi。Word などに貼ると、横15cm・文字10ポイントになる） */

const DPI = 300;
/** ブラウザが描ける画像の高さには上限があるため、とても縦長の図では解像度を下げる */
const MAX_PIXELS = 16000;
// 同梱した Web フォントを先に使う。読めないときは、パソコンに入っている同じフォント
const FONT_STACK = '"BIZ UDPGothic", "BIZ UDPゴシック", sans-serif';

/** BIZ UDPゴシックを読み込む。ダウンロードのときだけ、使う文字の分を取りに行く */
export async function loadFigureFont(texts: string[]): Promise<void> {
  await import('@fontsource/biz-udpgothic/400.css');
  await document.fonts.load(`${FONT_SIZE}px "BIZ UDPGothic"`, [...new Set(texts.join(''))].join(''));
}

export function createMeasure(): Measure {
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.font = `100px ${FONT_STACK}`;
  return (t) => (ctx.measureText(t).width * FONT_SIZE) / 100;
}

export async function figureToPng(fig: Figure): Promise<Blob> {
  const scale = Math.min(DPI / 72, MAX_PIXELS / fig.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(fig.width * scale);
  canvas.height = Math.ceil(fig.height * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // 四角の端をピクセルにそろえ、隣り合う四角の間にすじが出ないようにする
  const px = (v: number) => Math.round(v * scale);
  ctx.textBaseline = 'alphabetic';
  ctx.font = `${FONT_SIZE * scale}px ${FONT_STACK}`;

  for (const m of fig.marks) {
    if (m.kind === 'rect') {
      const [x, y] = [px(m.x), px(m.y)];
      const [w, h] = [Math.max(1, px(m.x + m.w) - x), Math.max(1, px(m.y + m.h) - y)];
      if (m.fill) {
        ctx.fillStyle = m.fill;
        ctx.fillRect(x, y, w, h);
      }
      if (m.stroke) {
        ctx.strokeStyle = m.stroke;
        ctx.lineWidth = 0.75 * scale;
        ctx.strokeRect(x, y, w, h);
      }
    } else if (m.kind === 'line') {
      ctx.strokeStyle = m.color;
      ctx.lineWidth = m.width * scale;
      ctx.setLineDash(m.dash ? [3 * scale, 3 * scale] : []);
      ctx.beginPath();
      ctx.moveTo(m.x1 * scale, m.y1 * scale);
      ctx.lineTo(m.x2 * scale, m.y2 * scale);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (m.kind === 'poly') {
      ctx.beginPath();
      m.points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(px(x), px(y)) : ctx.lineTo(px(x), px(y))));
      ctx.closePath();
      ctx.fillStyle = m.fill;
      ctx.fill();
      if (m.stroke) {
        ctx.strokeStyle = m.stroke;
        ctx.lineWidth = 0.75 * scale;
        ctx.stroke();
      }
    } else {
      ctx.fillStyle = INK;
      ctx.textAlign = m.align;
      ctx.fillText(m.text, m.x * scale, (m.y + FONT_SIZE * 0.36) * scale);
    }
  }

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('画像を作れませんでした。');
  const bytes = setPngDensity(new Uint8Array(await blob.arrayBuffer()), (scale * 72) / 0.0254);
  return new Blob([bytes as BlobPart], { type: 'image/png' });
}

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let i = 0; i < 8; i++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** PNG に解像度（1mあたりのピクセル数）を書き込む。これがないと、貼り付けたときの大きさが15cmにならない */
export function setPngDensity(png: Uint8Array, pixelsPerMeter: number): Uint8Array {
  const chunk = new Uint8Array(21); // 長さ4 + 種類4 + 中身9 + CRC4
  const view = new DataView(chunk.buffer);
  view.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4); // 'pHYs'
  view.setUint32(8, Math.round(pixelsPerMeter));
  view.setUint32(12, Math.round(pixelsPerMeter));
  chunk[16] = 1; // 単位はメートル
  view.setUint32(17, crc32(chunk.subarray(4, 17)));
  const at = 8 + 25; // 先頭の印（8）と、必ず最初にある IHDR（25）のすぐ後ろ
  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, at));
  out.set(chunk, at);
  out.set(png.subarray(at), at + chunk.length);
  return out;
}
