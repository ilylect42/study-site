'use strict';
/* 进程内缓存：GET 接口结果缓存，写操作后清空；减少隧道往返与 DB 查询 */
const store = new Map();
function keyOf(req) { return req.originalUrl; }
function wrap(ttl = 15000) {
  return function (req, res, next) {
    if (req.method !== 'GET') return next();
    const k = keyOf(req);
    const hit = store.get(k);
    if (hit && hit.exp > Date.now()) {
      res.set('X-Cache', 'HIT');
      res.type('json').send(hit.body);
      return;
    }
    const json = res.json.bind(res);
    res.json = (data) => {
      try {
        if (res.statusCode === 200) store.set(k, { exp: Date.now() + ttl, body: JSON.stringify(data) });
      } catch {}
      return json(data);
    };
    next();
  };
}
function clear() { store.clear(); }
function clearPath(prefix) { for (const k of [...store.keys()]) if (k.startsWith(prefix)) store.delete(k); }
module.exports = { wrap, clear, clearPath };

/* 页面级数据缓存：fn 计算的结果按 key 缓存 ttl 毫秒，写操作时整体清空 */
function cacheWrap(fn, ttl = 15000) {
  const k = '__bundle_' + (fn.name || 'fn') + '_' + (cacheWrap.seq = (cacheWrap.seq || 0) + 1);
  const hit = store.get(k);
  if (hit && hit.exp > Date.now()) return hit.value;
  const value = fn();
  store.set(k, { exp: Date.now() + ttl, value });
  return value;
}
function memo(key, fn, ttl = 15000) {
  const hit = store.get(key);
  if (hit && hit.exp > Date.now()) return hit.value;
  const value = fn();
  store.set(key, { exp: Date.now() + ttl, value });
  return value;
}
module.exports.cacheWrap = cacheWrap;
module.exports.memo = memo;
