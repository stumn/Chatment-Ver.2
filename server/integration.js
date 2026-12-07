const crypto = require('crypto');

const CACHE_TTL_MS = 5 * 1000;
const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;

function getContent(value) {
  if (value && typeof value.toString === 'function') {
    return value.toString();
  }
  return typeof value === 'string' ? value : '';
}

function hasContent(value) {
  return getContent(value).replace(/[\s\u3000]/g, '').length > 0;
}

function toJstIso(timestamp) {
  return new Date(timestamp + 9 * 3600 * 1000).toISOString().slice(0, 19) + '+09:00';
}

// 本名（ログイン名）を伏せたIDに変える。投稿とリアクションで同じ人には同じIDになる
function hashUser(name, salt) {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed) return '';
  return `u${crypto.createHmac('sha256', salt).update(trimmed).digest('hex').slice(0, 10)}`;
}

function getUserId(node, salt) {
  const realName = typeof node.get('authorRealName') === 'string'
    ? node.get('authorRealName').trim()
    : '';
  return hashUser(realName || node.get('author'), salt);
}

function readRoomPosts(doc, room, salt) {
  const stream = doc.getMovableList('stream');
  const posts = [];

  for (let i = 0; i < stream.length; i++) {
    const node = stream.get(i);
    if (!node || typeof node.get !== 'function') continue;

    const type = node.get('type');
    const timestamp = node.get('timestamp');
    const blockId = node.get('blockId');
    if ((type !== 'chat' && type !== 'doc')
      || !hasContent(node.get('content'))
      || typeof blockId !== 'string'
      || !blockId
      || typeof timestamp !== 'number'
      || !Number.isFinite(timestamp)) {
      continue;
    }

    const user = getUserId(node, salt);
    if (!user) continue;

    posts.push({
      id: blockId,
      time: toJstIso(timestamp),
      user,
      room,
      timestamp,
    });
  }

  return posts
    .sort((a, b) => b.timestamp - a.timestamp);
}

function getLimit(rawLimit) {
  if (rawLimit === undefined) return DEFAULT_LIMIT;
  const limit = Number(rawLimit);
  if (!Number.isInteger(limit)) return DEFAULT_LIMIT;
  return Math.max(1, Math.min(MAX_LIMIT, limit));
}

function isAuthorized(req, expectedToken) {
  const authorization = req.get('authorization');
  const bearerToken = authorization && authorization.startsWith('Bearer ')
    ? authorization.slice('Bearer '.length)
    : '';
  const providedToken = bearerToken || req.query.token || '';
  const expectedHash = crypto.createHash('sha256').update(expectedToken).digest();
  const providedHash = crypto.createHash('sha256').update(String(providedToken)).digest();
  return crypto.timingSafeEqual(expectedHash, providedHash);
}

// 同意（⇧）と非同意（⇩）。取り消し（after が null）は含めない
const AGREEMENT_EMOJIS = ['⇧', '⇩'];

function registerIntegrationRoutes(app, { Room, UserActionLog, getOrCreateDoc }) {
  const roomPostsCache = new Map();
  let openRoomsCache = null;

  /**
   * 投稿・リアクションに共通する前処理：設定・認証・since・limit・対象ルーム。
   * 問題があればエラーを返して null を返す。
   */
  async function prepare(req, res) {
    const token = process.env.INTEGRATION_TOKEN;
    const salt = process.env.INTEGRATION_USER_SALT;
    if (!token || !salt) {
      res.status(404).json({ error: 'Not found' });
      return null;
    }

    if (!isAuthorized(req, token)) {
      res.status(401).json({ error: 'Unauthorized' });
      return null;
    }

    const requestedSince = req.query.since;
    let since;
    if (requestedSince !== undefined) {
      since = Date.parse(String(requestedSince));
      if (Number.isNaN(since)) {
        res.status(400).json({ error: 'Invalid since' });
        return null;
      }
    }

    const limit = getLimit(req.query.limit);
    // INTEGRATION_ROOM があれば、そのルームしか返さない（?room= で別のルームは読めない）
    const fixedRoom = (process.env.INTEGRATION_ROOM || '').trim();
    if (fixedRoom && req.query.room && req.query.room !== fixedRoom) {
      res.status(404).json({ error: 'Room not found' });
      return null;
    }
    const requestedRoom = fixedRoom || req.query.room;
    let rooms;
    if (requestedRoom) {
      const room = await Room.findOne({ docId: requestedRoom, status: 'open' });
      if (!room) {
        res.status(404).json({ error: 'Room not found' });
        return null;
      }
      rooms = [room];
    } else {
      if (!openRoomsCache || openRoomsCache.expiresAt <= Date.now()) {
        openRoomsCache = {
          rooms: await Room.find({ status: 'open' }),
          expiresAt: Date.now() + CACHE_TTL_MS,
        };
      }
      rooms = openRoomsCache.rooms;
    }

    return { salt, since, limit, rooms };
  }

  app.get('/api/integration/posts', async (req, res) => {
    try {
      const prepared = await prepare(req, res);
      if (!prepared) return undefined;
      const { salt, since, limit, rooms } = prepared;

      const posts = [];
      for (const room of rooms) {
        const docId = room.docId;
        const cached = roomPostsCache.get(docId);
        let roomPosts;
        if (cached && cached.expiresAt > Date.now()) {
          roomPosts = cached.posts;
        } else {
          roomPosts = readRoomPosts(await getOrCreateDoc(docId), docId, salt);
          roomPostsCache.set(docId, {
            posts: roomPosts,
            expiresAt: Date.now() + CACHE_TTL_MS,
          });
        }
        posts.push(...roomPosts);
      }

      posts.sort((a, b) => b.timestamp - a.timestamp);
      const filtered = since === undefined
        ? posts
        : posts.filter(post => post.timestamp > since);
      res.set('Cache-Control', 'no-store');
      return res.json(filtered.slice(0, limit).map(({ timestamp, ...post }) => post));
    } catch (err) {
      console.error('[API] GET integration posts error:', err.message);
      return res.status(500).json({ error: 'Internal server error' });
    }
  });

  // 同意・非同意のリアクション。押した時刻はサーバーが操作ログを保存した時刻
  app.get('/api/integration/reactions', async (req, res) => {
    try {
      const prepared = await prepare(req, res);
      if (!prepared) return undefined;
      const { salt, since, limit, rooms } = prepared;

      const query = {
        type: 'reaction',
        docId: { $in: rooms.map(room => room.docId) },
        'after.emoji': { $in: AGREEMENT_EMOJIS },
        // ログイン前の操作は author が 'unknown' になるので、人を見分けられない
        author: { $nin: ['', 'unknown'] },
      };
      if (since !== undefined) query.timestamp = { $gt: new Date(since) };

      const logs = await UserActionLog.find(query, { _id: 1, timestamp: 1, author: 1, docId: 1 })
        .sort({ timestamp: -1 })
        .limit(limit)
        .lean();

      const reactions = [];
      for (const log of logs) {
        const user = hashUser(log.author, salt);
        const time = new Date(log.timestamp).getTime();
        if (!user || !Number.isFinite(time)) continue;
        reactions.push({ id: String(log._id), time: toJstIso(time), user, room: log.docId });
      }
      res.set('Cache-Control', 'no-store');
      return res.json(reactions);
    } catch (err) {
      console.error('[API] GET integration reactions error:', err.message);
      return res.status(500).json({ error: 'Internal server error' });
    }
  });
}

// 起動時のログ用。値そのものは出さず、設定の有無だけを返す
function describeIntegrationConfig(env = process.env) {
  const state = name => (env[name] ? 'set' : 'missing');
  const room = (env.INTEGRATION_ROOM || '').trim();
  return `[Integration] INTEGRATION_TOKEN=${state('INTEGRATION_TOKEN')}, `
    + `INTEGRATION_USER_SALT=${state('INTEGRATION_USER_SALT')}, `
    + `INTEGRATION_ROOM=${room || '(all open rooms)'}`;
}

module.exports = { registerIntegrationRoutes, describeIntegrationConfig };
