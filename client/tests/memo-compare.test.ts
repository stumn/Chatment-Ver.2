import { describe, expect, test } from 'vitest';
import { samePropsExcept } from '../src/utils/memoCompare';

describe('samePropsExcept', () => {
  const fn = () => {};

  test('すべて同じなら true', () => {
    expect(samePropsExcept({ a: 1, b: 'x', f: fn }, { a: 1, b: 'x', f: fn }, [])).toBe(true);
  });

  test('1つでも違えば false（関数も作り直されていれば違うとみなす）', () => {
    expect(samePropsExcept({ a: 1 }, { a: 2 }, [])).toBe(false);
    expect(samePropsExcept({ f: () => {} }, { f: () => {} }, [])).toBe(false);
  });

  test('除いたものは、違っていても比べない', () => {
    expect(samePropsExcept({ a: 1, node: { x: 1 } }, { a: 1, node: { x: 1 } }, ['node'])).toBe(true);
    expect(samePropsExcept({ a: 1, node: { x: 1 } }, { a: 2, node: { x: 1 } }, ['node'])).toBe(false);
  });

  test('片方にだけある props も比べる（足した props を書き忘れても見逃さない）', () => {
    const prev: { a: number; added?: string } = { a: 1 };
    expect(samePropsExcept(prev, { a: 1, added: 'new' }, [])).toBe(false);
    expect(samePropsExcept({ a: 1, added: 'new' }, prev, [])).toBe(false);
  });

  test('NaN 同士は同じとみなす（Object.is）', () => {
    expect(samePropsExcept({ a: NaN }, { a: NaN }, [])).toBe(true);
  });
});
