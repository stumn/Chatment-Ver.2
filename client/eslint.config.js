import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist'] },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // 使われていない変数は見つけて片付ける。先頭が _ のもの（わざと使わない引数など）は除く
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      // 日本語の全角スペースを、コメントや文字列の中では使ってよい
      'no-irregular-whitespace': ['error', { skipComments: true, skipStrings: true, skipTemplates: true, skipRegExps: true, skipJSXText: true }],
      // 保存領域が使えないときなど、失敗しても何もしない catch は許す
      'no-empty': ['error', { allowEmptyCatch: true }],
      // 依存の書き漏れは、直すと動きが変わることがあるので、今は警告として見えるようにだけしておく
      'react-hooks/exhaustive-deps': 'warn',
      // Loro の値の取り出しなどで any を使っている箇所が多いので、今は対象にしない（扱いは別途）
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
);
