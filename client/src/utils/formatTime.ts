/**
 * 時刻を「12:34」の形にする（投稿・行の時刻の表示）。
 *
 * toLocaleTimeString は呼ぶたびに書式の準備をやり直すため、1回 約50µs かかる。
 * 投稿・行を描くたびに呼ばれるので、書式は1つだけ作って使い回す（1回 約2µs、結果は同じ）。
 */
const TIME_FORMAT = new Intl.DateTimeFormat('ja-JP', { hour: '2-digit', minute: '2-digit' });

export function formatTime(ts: number): string {
  return TIME_FORMAT.format(new Date(ts));
}
