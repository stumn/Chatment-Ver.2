export const APP_NAME = 'Chatment';

/**
 * ブラウザのタブに出る名前を「名前 - Chatment」の形にする。
 * 名前が空のとき（またはアプリ名と同じとき）は「Chatment」だけにして、
 * 「Chatment - Chatment」のように重ならないようにする。
 */
export function setDocumentTitle(name?: string | null): void {
  const trimmed = name?.trim();
  document.title = trimmed && trimmed !== APP_NAME ? `${trimmed} - ${APP_NAME}` : APP_NAME;
}
