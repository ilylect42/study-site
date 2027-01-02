'use strict';
const path = require('path');
try { require('dotenv').config({ path: path.join(__dirname, '..', '.env') }); } catch (e) {}
const express = require('express');
const { db, init, getSetting } = require('./db');
const auth = require('./lib/auth');
const eng = require('./lib/lotteryEngine');
const cache = require('./lib/cache');
const compression = require('compression');

init();
const app = express();
app.set('trust proxy', 1);
app.use(compression({ threshold: 1024 }));
app.set('etag', 'weak');
app.use(express.json({ limit: '30mb' }));
app.use(express.urlencoded({ extended: true, limit: '30mb' }));
app.use(auth.authMiddleware);

// 首次启动：植入抽奖池
function seedLottery() {
  const count = db.prepare('SELECT COUNT(*) c FROM lottery_items').get().c;
  if (count > 0) return;
  const data = require('./lib/lotteryData');
  const ins = db.prepare('INSERT INTO lottery_items(kind,name,rarity,quality,effect,cd_days,mechanic,active) VALUES($1,$2,$3,$4,$5,$6,$7,1) RETURNING id');
  data.GHOSTS.forEach(([name, rarity, effect, cd, mech]) => ins.run('ghost', name, rarity, '', effect, cd, mech));
  data.ITEMS.forEach(([name, rarity, effect, cd, mech]) => ins.run('item', name, rarity, '', effect, cd, mech));
  data.SHARDS.forEach(([ghost, name, desc]) => ins.run('shard', name, '稀有', ghost, desc, 0, ''));
  console.log('[seed] lottery items seeded');
}
seedLottery();

// API 缓存（GET 15s）
app.use('/api', (req, res, next) => {
  if (req.method === 'GET') return cache.wrap(15000)(req, res, next);
  next();
});

// 静态
app.use('/uploads', express.static(process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads'), { maxAge: '7d' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

// 路由
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'OPTIONS') return next();
  const done = res.json.bind(res);
  res.json = (data) => { try { cache.clear(); } catch {} return done(data); };
  next();
});

app.use('/api/auth', require('./routes/auth'));
app.use('/api', require('./routes/tasks'));
app.use('/api', require('./routes/shop'));
app.use('/api', require('./routes/lottery'));
app.use('/api', require('./routes/content'));
app.use('/api', require('./routes/undo'));
app.use('/api', require('./routes/students'));
app.use('/api', require('./routes/settings'));
app.use('/api', require('./routes/assets'));
const conv = require('./routes/convert');
app.use('/api', conv.router);
const ana = require('./routes/analysis');
app.use('/api', ana.router);

app.get('/api/health', (req, res) => res.json({ ok: true, time: new Date().toISOString() }));

// 前端 SPA
app.use((req, res, next) => { if (req.method !== 'GET') return next();
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: '接口不存在' });
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// 错误处理
app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({ error: err.message || '服务器错误' });
});

const PORT = process.env.PORT || 3000;
if (!process.env.VERCEL) {
  app.listen(PORT, '0.0.0.0', () => console.log(`study-site listening on http://127.0.0.1:${PORT}`));
}
module.exports = app;
