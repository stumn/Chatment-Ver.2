import { defineConfig } from 'vitest/config';

// 画面側の単体テスト。表示の部品は使わず、計算だけを Node で確かめる
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
