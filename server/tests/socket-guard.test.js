const test = require('node:test');
const assert = require('node:assert/strict');
const { guardHandler } = require('../lib/socket-guard');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function setup() {
  const logs = [];
  const saveSystemLog = (...args) => { logs.push(args); };
  const socket = { id: 's1', roomId: 'r1', docId: 'd1' };
  return { logs, saveSystemLog, socket };
}

test('guardHandler：同期で投げられたエラーを受け止めて記録する', () => {
  const { logs, saveSystemLog, socket } = setup();
  const guarded = guardHandler(socket, 'send-update', () => { throw new Error('boom'); }, saveSystemLog);
  assert.doesNotThrow(() => guarded());
  assert.equal(logs.length, 1);
  assert.equal(logs[0][3], 'r1');
  assert.equal(logs[0][4], 'd1');
  assert.match(logs[0][2].message, /Unexpected error in send-update: boom/);
});

test('guardHandler：非同期の失敗も、処理されないエラーとして漏らさない', async () => {
  const { logs, saveSystemLog, socket } = setup();
  const rejections = [];
  const onRejection = (reason) => rejections.push(reason);
  process.on('unhandledRejection', onRejection);
  try {
    const guarded = guardHandler(socket, 'join-doc', async () => { throw new Error('later'); }, saveSystemLog);
    guarded();
    await wait(20);
  } finally {
    process.off('unhandledRejection', onRejection);
  }
  assert.deepEqual(rejections, []);
  assert.match(logs[0][2].message, /Unexpected error in join-doc: later/);
});

test('guardHandler：引数（返事用の関数を含む）はそのまま渡し、正常なら記録しない', () => {
  const { logs, saveSystemLog, socket } = setup();
  let received;
  const guarded = guardHandler(socket, 'edit-begin', (payload, ack) => { received = payload; ack({ ok: true }); }, saveSystemLog);
  let acked;
  guarded({ blockId: 'b' }, (res) => { acked = res; });
  assert.deepEqual(received, { blockId: 'b' });
  assert.deepEqual(acked, { ok: true });
  assert.equal(logs.length, 0);
});
