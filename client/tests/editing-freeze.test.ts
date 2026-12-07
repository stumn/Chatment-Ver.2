import { describe, expect, test } from 'vitest';
import { buildFrozenView, type EditingFreeze } from '../src/utils/editingFreeze';

/** 表示の並びを記号で表す（空きは「(x)」） */
const view = (items: string[], freeze: EditingFreeze | null) =>
  buildFrozenView(items, s => s, freeze).map(it => (it.kind === 'node' ? it.node : `(${it.id})`));

describe('書いている間は、書いている行より上の並びを止める', () => {
  const freeze: EditingFreeze = { id: 'me', aboveIds: ['a', 'b'] };

  test('何も変わらなければ、そのまま', () => {
    expect(view(['a', 'b', 'me', 'c'], freeze)).toEqual(['a', 'b', 'me', 'c']);
  });

  test('上に入ってきた行（チャット・ドキュメントの行）は、まだ出さない', () => {
    expect(view(['a', 'new1', 'b', 'new2', 'me', 'c'], freeze)).toEqual(['a', 'b', 'me', 'c']);
  });

  test('上から消えた行は、空きとして残す（書いている行が上がらない）', () => {
    expect(view(['b', 'me', 'c'], freeze)).toEqual(['(a)', 'b', 'me', 'c']);
  });

  test('上の行が下へ動いたときも、上には空きを残し、下には本物を出す', () => {
    expect(view(['b', 'me', 'a', 'c'], freeze)).toEqual(['(a)', 'b', 'me', 'a', 'c']);
  });

  test('下の変化（入った・消えた）は、書いている行を動かさないのでそのまま出す', () => {
    expect(view(['a', 'b', 'me', 'x', 'c'], freeze)).toEqual(['a', 'b', 'me', 'x', 'c']);
    expect(view(['a', 'b', 'me'], freeze)).toEqual(['a', 'b', 'me']);
  });

  test('書いている行が消されたら、止めずに今の並びを出す', () => {
    expect(view(['a', 'new', 'b', 'c'], freeze)).toEqual(['a', 'new', 'b', 'c']);
  });

  test('書いていないときは、今の並びのまま', () => {
    expect(view(['a', 'new', 'b', 'me'], null)).toEqual(['a', 'new', 'b', 'me']);
  });
});
