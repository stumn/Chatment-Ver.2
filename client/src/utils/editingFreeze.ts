/**
 * ドキュメントの行を書いている間、その行より上の並びを画面上で止めておく（自分の画面だけ）。
 *
 * 書いている途中に、ほかの人のチャットやドキュメントの行が上に入ったり、上の行が消えたりすると、
 * 書いている行がガクッと下がったり上がったりして、見失いそうになる。
 * そこで、書き始めた時点で上にあった行を覚えておき、行を確定する（入力欄から離れる・Enter）までは、
 *   - あとから上に入ってきた行は、まだ表示しない
 *   - 上から消えた行（削除・下へ移動）は、同じ高さの空きとして残しておく
 * ようにする。書いている行より下の変化は、書いている行を動かさないので、そのまま表示する。
 *
 * 変えるのは表示だけで、文書のデータには一切触らない。確定したら、本当の並びでの表示に戻る。
 */
import { useSyncExternalStore } from 'react';

export interface EditingFreeze {
  /** 書いている行 */
  id: string;
  /** 書き始めたとき、その行より上にあった行（上から順に） */
  aboveIds: string[];
}

let current: EditingFreeze | null = null;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach(l => l());
}

/** 行を書き始めた（その行より上の並びを止める）。ほかの行を書いていたときは、そちらの分は解かれる */
export function freezeAbove(freeze: EditingFreeze): void {
  current = freeze;
  emit();
}

/** 行を確定した（ほかの行を書き始めているときは何もしない） */
export function unfreeze(id: string): void {
  if (current?.id !== id) return;
  current = null;
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useEditingFreeze(): EditingFreeze | null {
  return useSyncExternalStore(subscribe, () => current);
}

/** 表示する1つ分：本当の行か、消えた行の跡（同じ高さの空き） */
export type FrozenItem<T> = { kind: 'node'; node: T } | { kind: 'gap'; id: string };

/**
 * 止めた状態で表示する並びを作る。
 * @param items  文書の今の並び
 * @param idOf   行の ID
 * @param freeze 書いている行と、書き始めたときに上にあった行
 * 書いている行が文書にない（消された）ときは、止めずに今の並びをそのまま返す。
 */
export function buildFrozenView<T>(items: T[], idOf: (item: T) => string, freeze: EditingFreeze | null): FrozenItem<T>[] {
  const plain = () => items.map(node => ({ kind: 'node' as const, node }));
  if (!freeze) return plain();
  const editIdx = items.findIndex(it => idOf(it) === freeze.id);
  if (editIdx < 0) return plain();

  const indexById = new Map<string, number>();
  items.forEach((it, i) => indexById.set(idOf(it), i));

  const out: FrozenItem<T>[] = [];
  // 上：書き始めたときの行を、そのときの順で。今も上にある行は本物を、消えた・下へ動いた行は空きを出す。
  // あとから上に入った行は出さない
  for (const id of freeze.aboveIds) {
    const i = indexById.get(id);
    if (i !== undefined && i < editIdx) out.push({ kind: 'node', node: items[i] });
    else out.push({ kind: 'gap', id });
  }
  // 書いている行とその下は、今の並びのまま
  for (let i = editIdx; i < items.length; i++) out.push({ kind: 'node', node: items[i] });
  return out;
}
