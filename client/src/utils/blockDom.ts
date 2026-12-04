/**
 * 画面上のブロック（ドキュメントの行・チャットの投稿）の要素を扱う道具。
 */

export type BlockPanel = 'doc' | 'chat';

/** ブロックの要素の id（DocBlock / ChatMessage が付ける） */
export function blockDomId(panel: BlockPanel, index: number): string {
  return panel === 'doc' ? `doc-block-${index}` : `chat-message-${index}`;
}

const FLASH_CLASS = 'jump-flash-animated';
const FLASH_DURATION_MS = 1000;

/** 要素を一瞬光らせる（すでに光っている途中でも、最初からやり直す） */
export function flashElement(el: HTMLElement): void {
  el.classList.remove(FLASH_CLASS);
  // いったん描き直させて、アニメーションを最初から始められるようにする
  void el.offsetWidth;
  el.classList.add(FLASH_CLASS);
  setTimeout(() => el.classList.remove(FLASH_CLASS), FLASH_DURATION_MS);
}
