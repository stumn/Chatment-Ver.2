/**
 * React.memo の比べ方を作るための道具。
 *
 * 「比べる props を書き並べる」方式だと、新しい props を足して書き忘れたとき、
 * その props が変わっても描き直されず、古い値のまま動いてしまう（ハンドルネームの切り替えで起きた不具合）。
 * そこで「すべての props を比べ、別の方法で比べるものだけを除く」方式にする。
 * 書き忘れても、描き直しが少し増えるだけで、古い値のまま動くことはない。
 */

/** skip に挙げたもの以外のすべての props が、同じ値（Object.is）かどうか */
export function samePropsExcept<P extends object>(prev: P, next: P, skip: readonly (keyof P)[]): boolean {
  const skipped = new Set<PropertyKey>(skip);
  const keys = new Set<PropertyKey>([...Object.keys(prev), ...Object.keys(next)]);
  for (const key of keys) {
    if (skipped.has(key)) continue;
    if (!Object.is((prev as Record<PropertyKey, unknown>)[key], (next as Record<PropertyKey, unknown>)[key])) return false;
  }
  return true;
}
