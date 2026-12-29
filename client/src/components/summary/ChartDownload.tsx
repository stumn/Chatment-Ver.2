import React, { useState } from 'react';
import { GROUP_COLORS } from './common';
import { MONO_PALETTE, colorPalette, type Figure, type Measure, type Palette, type Variant } from '../../export/figure/figure';
import { createMeasure, figureToPng, loadFigureFont } from '../../export/figure/png';
import { figureToPptx } from '../../export/figure/pptx';
import { saveBlob } from '../../utils/saveBlob';

/**
 * グラフのダウンロード（管理者だけ）
 * - PNG：横15cm・BIZ UDPゴシック 10ポイント・300dpi
 * - PowerPoint：同じ大きさ。文字や色をあとから直せる
 * - どちらも、カラー（画面のライト表示の色）とモノクロ（濃いグレー〜薄いグレー）から選べる
 */

interface Props {
  /** グラフの名前（ファイル名と読み上げに使う） */
  name: string;
  /** ファイル名に付ける期間 */
  period: string;
  build: (palette: Palette, measure: Measure) => Figure;
}

type Format = 'png' | 'pptx';
const FORMATS: [Format, string][] = [['png', '画像'], ['pptx', 'PowerPoint']];
const VARIANTS: [Variant, string][] = [['color', 'カラー'], ['mono', 'モノクロ']];

/** 画面の CSS 変数の色を #rrggbb にする（color-mix などの書き方も、一度塗って読み取ればよい） */
function resolveColor(css: string, host: Element): string {
  const probe = document.createElement('span');
  probe.style.color = css;
  host.appendChild(probe);
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.fillStyle = getComputedStyle(probe).color;
  probe.remove();
  ctx.fillRect(0, 0, 1, 1);
  return `#${[...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export const ChartDownload: React.FC<Props> = ({ name, period, build }) => {
  const [busy, setBusy] = useState(false);

  const download = async (format: Format, variant: Variant, host: Element) => {
    setBusy(true);
    try {
      const palette = variant === 'mono' ? MONO_PALETTE : colorPalette(GROUP_COLORS.map((c) => resolveColor(c, host)));
      // 使う文字を知るために一度組み立て、フォントを読んでから、正しい文字幅で組み立て直す
      const draft = build(palette, (t) => t.length * 10);
      await loadFigureFont(draft.marks.flatMap((m) => (m.kind === 'text' ? [m.text] : [])));
      const fig = build(palette, createMeasure());
      const blob = await (format === 'png' ? figureToPng(fig) : figureToPptx(fig));
      const variantName = variant === 'mono' ? 'モノクロ' : 'カラー';
      saveBlob(blob, `${name}_${period === 'all' ? '全期間' : period.replace('..', '〜')}_${variantName}.${format}`);
    } catch (e) {
      console.error('[ChartDownload]', e);
      alert('グラフのダウンロードに失敗しました。通信の状態を確かめて、もう一度お試しください。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="chart-download" role="group" aria-label={`${name}のダウンロード`}>
      {FORMATS.map(([format, label]) => (
        <span key={format} className="chart-download__set">
          {label}
          {VARIANTS.map(([variant, variantLabel]) => (
            <button
              key={variant}
              type="button"
              disabled={busy}
              aria-label={`${name}を${label}（${variantLabel}）でダウンロード`}
              onClick={(e) => void download(format, variant, e.currentTarget)}
            >
              {variantLabel}
            </button>
          ))}
        </span>
      ))}
      {busy && <span role="status">作成中…</span>}
    </div>
  );
};
