import type { RatioEntry } from '../types';

/** サーバーから届く、仕切りの位置の差分（前回の配信から変わった人だけ） */
export interface RatioDelta {
  /** 動いた人・新しく来た人：socketId -> 位置 */
  set: Record<string, number>;
  /** いなくなった人（切断・スマホ表示への切り替え） */
  removed: string[];
}

/**
 * ルームの全員の仕切りの位置を覚えておく。
 * サーバーは、入室したときに全員分の一覧（ratioChange）を送り、その後は差分（ratioDelta）だけを送る。
 * ここで一覧に差分を重ねて、画面には今までどおり全員分の一覧を渡す。
 */
export class RatioList {
  private readonly ratios = new Map<string, number>();

  /** 全員分の一覧で置き換える */
  replace(entries: RatioEntry[]): void {
    this.ratios.clear();
    for (const { id, ratio } of entries) {
      if (typeof id === 'string' && typeof ratio === 'number') this.ratios.set(id, ratio);
    }
  }

  /** 差分を重ねる */
  apply(delta: RatioDelta): void {
    for (const id of delta?.removed ?? []) this.ratios.delete(id);
    for (const [id, ratio] of Object.entries(delta?.set ?? {})) {
      if (typeof ratio === 'number') this.ratios.set(id, ratio);
    }
  }

  clear(): void {
    this.ratios.clear();
  }

  toArray(docId: string): RatioEntry[] {
    return Array.from(this.ratios, ([id, ratio]) => ({ id, ratio, docId }));
  }
}
