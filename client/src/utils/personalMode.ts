/**
 * 1人用モード（Personal-Mode）。アドレスに ?personal=1 があるとき（start-chatment.ps1 が付ける）。
 * このときだけ、自動ログイン・ヘッダーの移動メニュー・管理画面から同じタブでの移動を使う。
 * 目印がなければ、授業や実験で使う今までの動きのまま。
 */
export function isPersonalMode(): boolean {
  return new URLSearchParams(window.location.search).get('personal') === '1';
}

/**
 * 1人用モードのまま別の画面へ移るアドレス。hash は 'admin' やルームの ID。
 * params に渡さなかった値（admin=true など）は引き継がない。
 */
export function personalUrl(hash: string, params: Record<string, string> = {}): string {
  const search = new URLSearchParams({ ...params, personal: '1' });
  return `/?${search}#${hash}`;
}
