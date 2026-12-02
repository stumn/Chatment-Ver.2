/**
 * 同時編集のお知らせ（本人の画面にだけ出す短い通知）。
 * どのブロックからでも呼べるように、小さな「お知らせ係」を1つだけ用意する。
 */
type Listener = (message: string) => void;

const listeners = new Set<Listener>();

export function showEditNotice(message: string): void {
  listeners.forEach((listener) => listener(message));
}

export function subscribeEditNotice(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
