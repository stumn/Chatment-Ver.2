/**
 * いま自分が書いている空の行を、書き始めたときの位置に保って表示するための記録（自分の画面だけ）。
 *
 * 空の行に書いている途中でチャットが来ると、チャットはその行より上に入り、書いている行が下へずれる。
 * そこで、書いている間は DocPanel がその行を元の位置に表示したままにし、
 * あとから入ったチャットはその下に表示する。文を保存するときに、行を実際にその位置へ動かす
 * （updateDocContent）ので、保存のあとも見た目は変わらない。
 */
import { useSyncExternalStore } from 'react';
import type { LineHold } from '../loro/schema';

let current: LineHold | null = null;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach(l => l());
}

/** 空の行に書き始めた（その行を元の位置に保って表示する） */
export function holdLine(hold: LineHold): void {
  current = hold;
  emit();
}

/** その行の編集を終えた（ほかの行を保っているときは何もしない） */
export function releaseLine(id: string): void {
  if (current?.id !== id) return;
  current = null;
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useHeldLine(): LineHold | null {
  return useSyncExternalStore(subscribe, () => current);
}
