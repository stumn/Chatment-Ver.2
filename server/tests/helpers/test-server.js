/**
 * テスト用：本物の Express アプリと Socket.IO の処理を、偽のデータベースで起動する。
 * snapshot-manager は ./db の代わりに偽の DocumentSnapshot を使う。
 */
const path = require('path');
const http = require('http');
const { Server } = require('socket.io');
const { createFakeModels } = require('./fake-models');

function startTestServer() {
  const models = createFakeModels();
  const dbPath = path.join(__dirname, '..', '..', 'db.js');
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: models };

  const docs = require('../../snapshot-manager');
  const { createApp } = require('../../app');
  const { createLoggers } = require('../../lib/logs');
  const { registerSocketHandlers } = require('../../socket-handlers');

  const loggers = createLoggers(models);
  const realtime = {};
  const app = createApp({ models, docs, loggers, realtime, clientDistPath: null });
  const server = http.createServer(app);
  const io = new Server(server);
  Object.assign(realtime, registerSocketHandlers(io, { models, docs, ...loggers }));

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const url = `http://127.0.0.1:${server.address().port}`;
      resolve({
        url,
        models,
        docs,
        realtime,
        async close() {
          io.close();
          await new Promise((r) => server.close(r));
        },
      });
    });
  });
}

module.exports = { startTestServer };
