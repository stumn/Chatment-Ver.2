// ─── 仕切りの位置の色（5段階）とラベル ───
// t はドキュメント側の割合（上がドキュメント、下がチャット。t=0 なら仕切りが一番上＝チャット全開）
// 色そのものは client/styles/index.css の --ratio-* に1か所でまとめて定義している。
// 段階の境目は、サマリーの5グループ（server/summary.js の groupIndexOfRatio）と同じにしている。

/** 5段階の色（0: チャットだけ 〜 4: ドキュメントだけ） */
export const RATIO_STEP_COLORS = [
  'var(--ratio-chat-only)',
  'var(--ratio-chat-more)',
  'var(--ratio-half)',
  'var(--ratio-doc-more)',
  'var(--ratio-doc-only)',
] as const;

/**
 * 比率 t（ドキュメント側）→ 0〜4 の段階。
 * server/summary.js の groupIndexOfRatio と同じ境目（変えるときは両方そろえる）。
 * - 0 チャットだけ    ：チャット90%以上
 * - 1 チャット多め    ：チャット60〜90%
 * - 2 半々            ：チャット40〜60%
 * - 3 ドキュメント多め：ドキュメント60〜90%
 * - 4 ドキュメントだけ：ドキュメント90%以上
 */
export function ratioStepIndex(t: number): number {
  // 小数の誤差で境目がずれないよう、0.1%単位に丸めてから比べる
  const chat = Math.round((1 - Math.max(0, Math.min(1, t))) * 1000) / 1000;
  if (chat >= 0.9) return 0;
  if (chat >= 0.6) return 1;
  if (chat > 0.4) return 2;
  if (chat > 0.1) return 3;
  return 4;
}

/**
 * 比率 t（ドキュメント側）→ 仕切りの丸の帯の番号（0〜numBands-1。帯1つが 1/numBands の幅）。
 * server/summary.js の bandIndexOfRatio と同じ計算（変えるときは両方そろえる）。
 */
export function ratioBandIndex(t: number, numBands: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return Math.min(numBands - 1, Math.max(0, Math.floor(clamped * numBands)));
}

/** 比率 t の段階の色を、丸の背景に使うスタイルとして返す */
export function getRatioColorStyle(t: number): React.CSSProperties {
  return { background: RATIO_STEP_COLORS[ratioStepIndex(t)] };
}

/**
 * 比率 t からのテキスト説明を生成（例: チャット寄り 70%）
 */
export function formatRatioLabel(t: number, isApproximate = false): string {
  const clamped = Math.max(0, Math.min(1, t));
  const approxText = isApproximate ? '付近' : '';
  if (Math.abs(clamped - 0.5) < 0.03) {
    return `中間 50%${approxText}`;
  } else if (clamped < 0.5) {
    const pct = Math.round((1 - clamped) * 100);
    return `チャット寄り ${pct}%${approxText}`;
  } else {
    const pct = Math.round(clamped * 100);
    return `ドキュメント寄り ${pct}%${approxText}`;
  }
}
