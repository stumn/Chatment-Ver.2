/**
 * テスト用：Mongoose のモデルの代わりにメモリだけで動く偽物。
 * このプロジェクトで使っている問い合わせ・更新の書き方だけに対応する。
 */
const { randomBytes } = require('crypto');

class FakeId {
  constructor() { this.value = randomBytes(12).toString('hex'); }
  toString() { return this.value; }
  toJSON() { return this.value; }
}

function getPath(obj, path) {
  return path.split('.').reduce((v, key) => {
    if (v === undefined || v === null) return undefined;
    if (Array.isArray(v)) return v.map((item) => item?.[key]);
    return v[key];
  }, obj);
}

const cmp = (a) => (a instanceof Date ? a.getTime() : a);

function matchValue(value, cond) {
  if (cond && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date)
    && Object.keys(cond).some((k) => k.startsWith('$'))) {
    return Object.entries(cond).every(([op, arg]) => {
      const values = Array.isArray(value) ? value : [value];
      switch (op) {
        case '$in': return values.some((v) => arg.includes(v));
        case '$ne': return !values.some((v) => v === arg);
        case '$gte': return cmp(value) >= cmp(arg);
        case '$lt': return cmp(value) < cmp(arg);
        default: throw new Error(`fake-models: unsupported operator ${op}`);
      }
    });
  }
  if (Array.isArray(value)) return value.includes(cond);
  return value === cond;
}

function matches(doc, query = {}) {
  return Object.entries(query).every(([key, cond]) => {
    if (key === '$or') return cond.some((q) => matches(doc, q));
    return matchValue(getPath(doc, key), cond);
  });
}

function applyUpdate(doc, update, isInsert) {
  const hasOps = Object.keys(update).some((k) => k.startsWith('$'));
  if (!hasOps) return Object.assign(doc, update);
  for (const [op, fields] of Object.entries(update)) {
    for (const [key, val] of Object.entries(fields)) {
      if (op === '$set') doc[key] = val;
      else if (op === '$setOnInsert') { if (isInsert) doc[key] = val; }
      else if (op === '$addToSet') { doc[key] = doc[key] || []; if (!doc[key].includes(val)) doc[key].push(val); }
      else if (op === '$push') { doc[key] = doc[key] || []; doc[key].push(val); }
      else throw new Error(`fake-models: unsupported update ${op}`);
    }
  }
  return doc;
}

/** find などの戻り値：await でき、select / sort / lean をつなげられる */
function query(run) {
  let sortSpec = null;
  const q = {
    select() { return q; },
    lean() { return q; },
    sort(spec) { sortSpec = spec; return q; },
    then(resolve, reject) {
      return Promise.resolve().then(() => {
        let result = run();
        if (sortSpec && Array.isArray(result)) {
          const [[key, dir]] = Object.entries(sortSpec);
          result = [...result].sort((a, b) => (cmp(a[key]) > cmp(b[key]) ? dir : -dir));
        }
        return result;
      }).then(resolve, reject);
    },
  };
  return q;
}

function createModel(name, defaults = {}) {
  const docs = [];
  class Model {
    constructor(data = {}) {
      Object.assign(this, typeof defaults === 'function' ? defaults() : { ...defaults }, data);
      if (!this._id) this._id = new FakeId();
    }
    async save() {
      if (!docs.includes(this)) docs.push(this);
      this.updatedAt = new Date();
      return this;
    }
    toObject() {
      const obj = { ...this };
      obj._id = this._id.toString();
      return obj;
    }
    static get docs() { return docs; }
    static reset() { docs.length = 0; }
    static find(q = {}) { return query(() => docs.filter((d) => matches(d, q))); }
    static findOne(q = {}) { return query(() => docs.find((d) => matches(d, q)) || null); }
    static async distinct(field) { return [...new Set(docs.map((d) => d[field]))]; }
    static async create(data) { return new Model(data).save(); }
    static findOneAndUpdate(q, update, opts = {}) {
      return query(() => {
        const doc = docs.find((d) => matches(d, q));
        if (doc) return applyUpdate(doc, update, false);
        if (!opts.upsert) return null;
        const created = applyUpdate(new Model({ ...q }), update, true);
        docs.push(created);
        return created;
      });
    }
    static async updateOne(q, update, opts = {}) {
      const doc = docs.find((d) => matches(d, q));
      if (doc) {
        applyUpdate(doc, update, false);
        return { matchedCount: 1, upsertedCount: 0 };
      }
      if (!opts.upsert) return { matchedCount: 0, upsertedCount: 0 };
      const base = {};
      for (const [k, v] of Object.entries(q)) if (!k.startsWith('$') && (typeof v !== 'object' || v === null)) base[k] = v;
      const created = new Model(base);
      applyUpdate(created, update, true);
      docs.push(created);
      return { matchedCount: 0, upsertedCount: 1 };
    }
  }
  Object.defineProperty(Model, 'name', { value: name });
  return Model;
}

function createFakeModels() {
  return {
    Room: createModel('Room', () => ({ title: '', status: 'open', expectedParticipants: 50, summaryPublic: false, userIds: [], createdAt: new Date() })),
    User: createModel('User', () => ({ rooms: [] })),
    RoomMember: createModel('RoomMember'),
    SystemLog: createModel('SystemLog', () => ({ timestamp: new Date() })),
    UserActionLog: createModel('UserActionLog', () => ({ timestamp: new Date(), before: null, after: null })),
    SummarySnapshot: createModel('SummarySnapshot', () => ({ createdAt: new Date() })),
    DocumentSnapshot: createModel('DocumentSnapshot'),
  };
}

module.exports = { createFakeModels };
