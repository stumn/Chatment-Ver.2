/**
 * 同時編集のお知らせ（本人の画面にだけ出す短い通知）。
 * どのブロックからでも呼べるように、小さな「お知らせ係」を1つだけ用意する。
 */
export type EditNotice = {
  message: string;
  /** 通知を添える行の要素。あればその行のすぐ上に出す（なければ画面の下に出す） */
  anchor?: HTMLElement | null;
};

type Listener = (notice: EditNotice) => void;

const listeners = new Set<Listener>();

export function showEditNotice(message: string, anchor?: HTMLElement | null): void {
  listeners.forEach((listener) => listener({ message, anchor }));
}

export function subscribeEditNotice(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
