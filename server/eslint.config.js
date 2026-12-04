const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['node_modules/**'] },
  {
    files: ['**/*.js'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: globals.node,
    },
    rules: {
      ...js.configs.recommended.rules,
      // 使われていない変数は見つけて片付ける。先頭が _ の引数と、残りを取り出すために除いた項目は対象外
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', ignoreRestSiblings: true, caughtErrors: 'none' }],
      // 失敗しても何もしない catch は許す
      'no-empty': ['error', { allowEmptyCatch: true }],
      // 日本語の全角スペースを、コメントや文字列の中では使ってよい
      'no-irregular-whitespace': ['error', { skipComments: true, skipStrings: true, skipTemplates: true, skipRegExps: true }],
    },
  },
];
