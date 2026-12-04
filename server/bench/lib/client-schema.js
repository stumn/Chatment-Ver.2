/**
 * 画面側の文書の操作（client/src/loro/schema.ts）を、そのまま Node で使えるようにする。
 * 偽の参加者が本物の画面と同じ形の変更（チャット・リアクション・文書の編集）を送るため。
 *
 * esbuild（client の node_modules にある）で1つのファイルにまとめ、.cache に書き出して読み込む。
 * loro-crdt は server のものを使う（同じ版であることを確かめている）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const CLIENT = path.join(ROOT, 'client');
const OUT = path.join(__dirname, '..', '.cache', 'client-schema.cjs');

function loadClientSchema() {
  let esbuild;
  try {
    esbuild = require(path.join(CLIENT, 'node_modules', 'esbuild'));
  } catch {
    throw new Error('client の依存が入っていません。先に `cd client && npm install` を実行してください。');
  }
  const serverLoro = require(path.join(__dirname, '..', '..', 'node_modules', 'loro-crdt', 'package.json')).version;
  const clientLoro = require(path.join(CLIENT, 'node_modules', 'loro-crdt', 'package.json')).version;
  if (serverLoro !== clientLoro) {
    throw new Error(`loro-crdt の版が server（${serverLoro}）と client（${clientLoro}）で違います。`);
  }

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  esbuild.buildSync({
    stdin: {
      contents: "export * from './schema'; export { setUserActionSender } from './user-action';",
      resolveDir: path.join(CLIENT, 'src', 'loro'),
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['loro-crdt'],
    outfile: OUT,
    logLevel: 'error',
  });
  return require(OUT);
}

module.exports = { loadClientSchema };
