/**
 * 仕切りの位置の「グループ（5段階の色）」と「帯（丸の20区分）」の境目が、
 * サーバー（サマリーの集計）とブラウザ（丸の表示）で同じになることを確かめる。
 * 片方だけ変えると、画面の丸の色とサマリーの集計が食い違うため。
 */
import { createRequire } from 'node:module';
import { describe, expect, test } from 'vitest';
import { ratioBandIndex, ratioStepIndex } from '../src/utils/splitColor';

const require = createRequire(import.meta.url);
const summary = require('../../server/summary.js') as {
  groupIndexOfRatio: (t: number) => number;
  bandIndexOfRatio: (t: number) => number;
  NUM_BANDS: number;
};

/** 0〜1 を 0.0001 刻みにした値と、境目のすぐ前後の値 */
function sampleRatios(): number[] {
  const values: number[] = [];
  for (let i = 0; i <= 10000; i++) values.push(i / 10000);
  for (const edge of [0.1, 0.4, 0.6, 0.9, ...Array.from({ length: 21 }, (_, i) => i / 20)]) {
    for (const d of [-1e-9, -1e-12, 0, 1e-12, 1e-9]) {
      const v = edge + d;
      if (v >= 0 && v <= 1) values.push(v);
    }
  }
  // 足し算で作った値（0.1 + 0.2 など、小数の誤差を含むもの）
  for (let i = 0; i <= 100; i++) values.push(Math.min(1, i * 0.01));
  values.push(0.1 + 0.2, 0.7 + 0.2, 1 - 0.9, 1 - 0.6);
  return values;
}

describe('サーバーとブラウザで、仕切りの境目が同じ', () => {
  test('グループ（ratioStepIndex と groupIndexOfRatio）', () => {
    for (const t of sampleRatios()) {
      expect(ratioStepIndex(t), `t=${t}`).toBe(summary.groupIndexOfRatio(t));
    }
  });

  test('帯（ratioBandIndex と bandIndexOfRatio）', () => {
    for (const t of sampleRatios()) {
      expect(ratioBandIndex(t, summary.NUM_BANDS), `t=${t}`).toBe(summary.bandIndexOfRatio(t));
    }
  });

  test('帯の数がそろっている', () => {
    expect(summary.NUM_BANDS).toBe(20);
  });
});

describe('グループの境目（チャット 10・40・60・90%）', () => {
  // 0.1%単位に丸めてから比べるので、境目の 0.1% 手前・先で確かめる
  test.each([
    [0, 0], [0.1, 0], [0.101, 1],
    [0.4, 1], [0.401, 2],
    [0.5, 2],
    [0.599, 2], [0.6, 3],
    [0.899, 3], [0.9, 4], [1, 4],
  ])('t=%f → グループ %i', (t, group) => {
    expect(ratioStepIndex(t)).toBe(group);
  });

  test('範囲外の値は、端のグループ・帯に入れる', () => {
    expect(ratioStepIndex(-0.5)).toBe(0);
    expect(ratioStepIndex(1.5)).toBe(4);
    expect(ratioBandIndex(-0.5, 20)).toBe(0);
    expect(ratioBandIndex(1.5, 20)).toBe(19);
  });
});
