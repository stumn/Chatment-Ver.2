const test = require('node:test');
const assert = require('node:assert/strict');
const { LoroDoc, LoroMap, LoroText } = require('loro-crdt');
const { planRepair, applyRepair } = require('../scripts/restore-block-author');

const T_CHAT = Date.UTC(2026, 11, 9, 6, 54, 34); // 15:54:34（日本時間）
const T_EDIT = Date.UTC(2026, 11, 9, 7, 5, 24); //  16:05:24（日本時間）

function addBlock(doc, index, { blockId, type, text, author, userId, timestamp }, message) {
  const m = doc.getMovableList('stream').insertContainer(index, new LoroMap());
  m.set('blockId', blockId);
  m.set('type', type);
  m.setContainer('content', new LoroText()).insert(0, text);
  m.set('author', author);
  m.set('authorRealName', author);
  m.set('authorUserId', userId);
  m.set('subAuthors', '[]');
  m.set('timestamp', timestamp);
  doc.commit({ message });
}

/** 不具合と同じ流れを、2人の手元の文書で再現する */
function incidentDoc() {
  const yoshi = new LoroDoc(); yoshi.setPeerId(1n);
  const matsu = new LoroDoc(); matsu.setPeerId(2n);
  addBlock(matsu, 0, { blockId: 'blk-up', type: 'doc', text: '1000HzならBCMで出せるんじゃないかな。', author: 'まつむら', userId: 'um', timestamp: T_CHAT - 60000 }, 'doc:まつむら:blk-up:1000Hz');
  yoshi.import(matsu.export({ mode: 'snapshot' }));
  addBlock(yoshi, 1, { blockId: 'chat-1', type: 'chat', text: 'これでFPSとかやったら言い訳できなさそう', author: '吉松和輝', userId: 'uy', timestamp: T_CHAT }, 'chat:吉松和輝:chat-1:これでFPSとかやったら言い訳できなさそう');
  matsu.import(yoshi.export({ mode: 'update', from: matsu.oplogVersion() }));

  // まつむらさん：書き足す → 上の行にマージしてしまう（吉松さんのブロックが消える）
  const stream = matsu.getMovableList('stream');
  const chatText = stream.get(1).get('content');
  chatText.insert(chatText.length, '（人のチャットも編集できる？→）');
  matsu.commit({ message: 'edit:まつむら:chat-1' });
  const upText = stream.get(0).get('content');
  upText.insert(upText.length, stream.get(1).get('content').toString());
  stream.delete(1, 1);
  matsu.commit({ message: 'merge:まつむら:1' });
  // 境目で Enter して分け直す → まつむらさんの新しい行になる
  const full = upText.toString();
  const cut = '1000HzならBCMで出せるんじゃないかな。'.length;
  upText.delete(cut, full.length - cut);
  matsu.commit({ message: 'edit:まつむら:blk-up' });
  addBlock(matsu, 1, { blockId: 'blk-new', type: 'doc', text: full.slice(cut), author: 'まつむら', userId: 'um', timestamp: T_EDIT }, 'doc:まつむら:blk-new');

  // サーバーに保存されている形（両方の変更を合わせたもの）
  const server = new LoroDoc();
  server.import(yoshi.export({ mode: 'snapshot' }));
  server.import(matsu.export({ mode: 'snapshot' }));
  return server;
}

test('作り直されたブロックの投稿者・時刻・種類を、元のチャットの値に戻す', () => {
  const doc = incidentDoc();
  const result = planRepair(doc, { chatId: 'chat-1' });
  assert.equal(result.status, 'ok');
  assert.equal(result.original.author, '吉松和輝');
  assert.equal(result.original.timestamp, T_CHAT);
  assert.equal(result.plan.before.blockId, 'blk-new');
  assert.equal(result.plan.before.author, 'まつむら');

  // お試しモード（計画だけ）では文書は変わらない
  assert.equal(doc.getMovableList('stream').get(1).get('author'), 'まつむら');

  applyRepair(doc, result.plan, 'chat-1');
  const m = doc.getMovableList('stream').get(1);
  assert.equal(m.get('content').toString(), 'これでFPSとかやったら言い訳できなさそう（人のチャットも編集できる？→）');
  assert.equal(m.get('author'), '吉松和輝');
  assert.equal(m.get('authorUserId'), 'uy');
  assert.equal(m.get('timestamp'), T_CHAT);
  assert.equal(m.get('type'), 'chat');
  assert.deepEqual(JSON.parse(m.get('subAuthors')).map(s => s.realName), ['まつむら']);
  assert.equal(m.get('lastEditedBy'), 'まつむら');
  assert.equal(m.get('lastEditedAt'), T_EDIT);
  // 上の行（まつむらさんの行）はそのまま
  assert.equal(doc.getMovableList('stream').get(0).get('author'), 'まつむら');
});

test('元のブロックが残っているときは、何もしない', () => {
  const doc = new LoroDoc();
  addBlock(doc, 0, { blockId: 'chat-1', type: 'chat', text: 'こんにちは', author: 'A', userId: 'ua', timestamp: T_CHAT }, 'chat:A:chat-1:こんにちは');
  assert.equal(planRepair(doc, { chatId: 'chat-1' }).status, 'still-exists');
});

test('候補が複数あるときは、選んでもらう', () => {
  const doc = new LoroDoc();
  addBlock(doc, 0, { blockId: 'chat-1', type: 'chat', text: 'こんにちは', author: 'A', userId: 'ua', timestamp: T_CHAT }, 'chat:A:chat-1:こんにちは');
  doc.getMovableList('stream').delete(0, 1);
  doc.commit({ message: 'merge:B:0' });
  addBlock(doc, 0, { blockId: 'blk-1', type: 'doc', text: 'こんにちは1', author: 'B', userId: 'ub', timestamp: T_EDIT }, 'doc:B:blk-1');
  addBlock(doc, 1, { blockId: 'blk-2', type: 'doc', text: 'こんにちは2', author: 'B', userId: 'ub', timestamp: T_EDIT }, 'doc:B:blk-2');
  assert.equal(planRepair(doc, { chatId: 'chat-1' }).status, 'ambiguous');
  const picked = planRepair(doc, { chatId: 'chat-1', targetBlock: 'blk-2' });
  assert.equal(picked.status, 'ok');
  assert.equal(picked.plan.before.blockId, 'blk-2');
});
