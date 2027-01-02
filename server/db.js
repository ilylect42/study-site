'use strict';
/* 数据库层：Postgres（Supabase）+ 同步桥
   - 对外暴露 db.prepare(sql).get/all/run(...args)，写法与原来的 better-sqlite3 一致
   - 实际查询在 worker 线程里执行，主线程用共享内存 + Atomics 同步等待（不阻塞 worker）
   - 提供 PG_CONN 配置：从环境变量 SUPABASE_DB_URL 或 PG_* 读取 */
const path = require('path');
try { require('dotenv').config({ path: path.join(__dirname, '..', '.env') }); } catch (e) {}
const { Worker } = require('worker_threads');
const bcrypt = require('bcryptjs');

function dbConfig() {
  if (process.env.PG_CONFIG) { try { return JSON.parse(process.env.PG_CONFIG); } catch {} }
  // 优先用完整连接串（形如 postgresql://postgres.xxx:pass@host:6543/postgres?sslmode=require）
  const url = process.env.SUPABASE_DB_URL || process.env.DATABASE_URL || '';
  if (url) {
    const u = new URL(url);
    return {
      host: u.hostname, port: Number(u.port || 5432),
      user: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
      database: (u.pathname || '/postgres').slice(1) || 'postgres'
    };
  }
  let host = process.env.PGHOST || 'aws-1-eu-central-1.pooler.supabase.com';
  let port = 6543;
  if (process.env.PG_PORT) port = Number(process.env.PG_PORT);
  // 直连主机（db.xxx.supabase.co）只走 IPv6，不可达 → 自动切到 pooler
  const refMatch = /^db\.([a-z0-9]+)\.supabase\.co$/i.exec(host || '');
  if (refMatch) {
    host = 'aws-1-' + (process.env.PG_REGION || 'eu-central-1') + '.pooler.supabase.com';
    if (!process.env.PGUSER) process.env.PGUSER = 'postgres.' + refMatch[1];
  }
  return {
    host,
    port,
    user: process.env.PGUSER || 'postgres',
    password: process.env.PGPASSWORD || '',
    database: process.env.PGDATABASE || 'postgres'
  };
}

const SAB_SIZE = Number(process.env.PG_SAB_SIZE || 16 * 1024 * 1024);
const sab = new SharedArrayBuffer(SAB_SIZE);
const i32 = new Int32Array(sab, 0, 8);
const dataOff = 32;


const WORKER_SRC = `
const { parentPort, workerData } = require('worker_threads');
const { Pool } = require('pg');
const { sab, cfg } = workerData || {};
const i32 = new Int32Array(sab, 0, 8);
const data = new Uint8Array(sab, 32);
const pool = new Pool({
  host: cfg.host, port: Number(cfg.port || 6543), user: cfg.user,
  password: cfg.password, database: cfg.database || 'postgres',
  ssl: { rejectUnauthorized: false }, max: 3,
  idleTimeoutMillis: 30000, connectionTimeoutMillis: 30000
});
pool.on('error', () => {});
parentPort.on('message', (msg) => {
  const { id, params, kind } = msg;
  const len = Atomics.load(i32, 0);
  const query = Buffer.from(sab, 32, len).toString('utf8');
  (async () => {
    let payload;
    try {
      const res = await pool.query(query, params || []);
      let out;
      if (kind === 'all') out = res.rows;
      else if (kind === 'get') out = res.rows[0] || undefined;
      else if (kind === 'run') out = { changes: res.rowCount || 0, lastInsertRowid: res.rows && res.rows[0] ? res.rows[0].id : undefined };
      else out = res.rows;
      payload = { id, ok: true, result: out };
    } catch (e) {
      payload = { id, ok: false, error: e.message, code: e.code };
    }
    const json = JSON.stringify(payload);
    const bytes = Buffer.from(json, 'utf8');
    if (bytes.length > data.length - 64) {
      const errPayload = JSON.stringify({ id, ok: false, error: 'result too large' });
      Buffer.from(errPayload, 'utf8').copy(Buffer.from(data.buffer, data.byteOffset));
      Atomics.store(i32, 0, errPayload.length);
    } else {
      bytes.copy(Buffer.from(data.buffer, data.byteOffset));
      Atomics.store(i32, 0, bytes.length);
    }
    Atomics.store(i32, 1, 1);
    Atomics.notify(i32, 1);
  })();
});
`;

let worker = null;
let workerReady = false;
let seq = 0;

function startWorker() {
  if (worker) return;
  const cfg = dbConfig();
  // inline worker（避免 Vercel 打包后 worker 文件路径不存在的问题）
  worker = new Worker(WORKER_SRC, { eval: true, workerData: { sab, cfg } });
  worker.on('error', (e) => { console.error('[pg worker] 错误:', e.message); });
  worker.on('exit', (code) => { console.error('[pg worker] 退出', code); worker = null; workerReady = false; });
  worker.unref?.();
  workerReady = true;
}

/* 同步查询：把 SQL 放进数据区，通知 worker，然后 Atomics.wait 等结果 */
function rawQuery(sql, params, kind) {
  if (!workerReady) startWorker();
  // 把 SQL 和参数打包成一条 JSON 消息放进数据区？参数走 postMessage 更简单：
  // 数据区放 SQL，参数走 postMessage（worker 里读 workerData.sab 的 i32[0] 拿 SQL）。
  const q = Buffer.from(sql, 'utf8');
  if (q.length > SAB_SIZE - dataOff - 1024) throw new Error('SQL 过大');
  q.copy(Buffer.from(sab, dataOff));
  Atomics.store(i32, 0, q.length);
  Atomics.store(i32, 1, 0);
  seq++;
  worker.postMessage({ id: seq, params, kind });
  const res = Atomics.wait(i32, 1, 0, 60000);
  if (res === 'timed-out') throw new Error('数据库查询超时（Supabase 未响应）');
  const len = Atomics.load(i32, 0);
  let payload;
  try { payload = JSON.parse(Buffer.from(sab, dataOff, len).toString('utf8')); }
  catch (e) { throw new Error('数据库返回解析失败: ' + e.message); }
  if (!payload.ok) throw new Error(payload.error || '数据库错误');
  return normalize(payload.result);
}

/* PG 的 COUNT/SUM 等聚合返回 string，这里统一转成 number，保持和 SQLite 一致的语义 */
const NUMERIC_RE = /^-?\d+(\.\d+)?$/;
function normalizeVal(v) {
  if (typeof v === 'string' && NUMERIC_RE.test(v)) return Number(v);
  if (Array.isArray(v)) return v.map(normalizeVal);
  if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) v[k] = normalizeVal(v[k]);
    return v;
  }
  return v;
}
function normalize(res) {
  if (Array.isArray(res)) return res.map(normalizeVal);
  if (res && typeof res === 'object') return normalizeVal(res);
  return res;
}

/* 兼容 better-sqlite3 的 prepare 接口 */
function prepare(sql) {
  return {
    get: (...args) => rawQuery(sql, args, 'get'),
    all: (...args) => rawQuery(sql, args, 'all'),
    run: (...args) => rawQuery(sql, args, 'run')
  };
}
function exec(sql) { rawQuery(sql, [], 'run'); }

const db = { prepare, exec };

/* 把 SQLite DDL 转成 Postgres：INTEGER PRIMARY KEY AUTOINCREMENT → SERIAL PRIMARY KEY */
function pgDdl(ddl) {
  return ddl.replace(/INTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT/gi, 'SERIAL PRIMARY KEY');
}

const SCHEMA = pgDdl(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'subject',
  subject TEXT,
  display_name TEXT NOT NULL,
  can_edit INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  protected INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS students (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  class_name TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  subject TEXT NOT NULL,
  title TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT,
  UNIQUE(date, subject)
);
CREATE TABLE IF NOT EXISTS completions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  task_id INTEGER,
  done INTEGER NOT NULL DEFAULT 1,
  points INTEGER NOT NULL DEFAULT 0,
  recorded_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT,
  UNIQUE(date, student_id, subject)
);
CREATE TABLE IF NOT EXISTS day_closes (
  date TEXT PRIMARY KEY,
  closed_by TEXT,
  closed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS closing_bonuses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  rank INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(date, student_id)
);
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  ts TEXT NOT NULL,
  date TEXT NOT NULL,
  kind TEXT NOT NULL,
  subject TEXT,
  delta INTEGER NOT NULL,
  note TEXT,
  ref TEXT,
  actor TEXT,
  meta TEXT
);
CREATE INDEX IF NOT EXISTS idx_ledger_student ON ledger(student_id, ts);
CREATE TABLE IF NOT EXISTS shop_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  price INTEGER NOT NULL DEFAULT 1,
  stock INTEGER,
  requires_use INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS purchases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  item_id INTEGER,
  item_kind TEXT NOT NULL,
  item_name TEXT NOT NULL,
  price INTEGER NOT NULL,
  note TEXT,
  used INTEGER NOT NULL DEFAULT 0,
  used_at TEXT,
  used_by TEXT,
  ts TEXT NOT NULL,
  actor TEXT
);
CREATE TABLE IF NOT EXISTS lottery_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  rarity TEXT NOT NULL DEFAULT '普通',
  quality TEXT DEFAULT '',
  effect TEXT DEFAULT '',
  cd_days INTEGER DEFAULT 0,
  mechanic TEXT DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS user_props (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES lottery_items(id) ON DELETE CASCADE,
  qty INTEGER NOT NULL DEFAULT 1,
  activated_until TEXT,
  cd_until TEXT,
  obtained_at TEXT NOT NULL,
  used_at TEXT,
  used_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS lottery_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  item_id INTEGER,
  item_name TEXT,
  kind TEXT,
  rarity TEXT,
  cost INTEGER NOT NULL,
  ts TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS buffs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  kind TEXT NOT NULL,
  value REAL NOT NULL DEFAULT 1,
  source TEXT,
  expires_at TEXT,
  meta TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS knowledge (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  section TEXT NOT NULL,
  subject TEXT NOT NULL,
  book TEXT DEFAULT '必修一',
  title TEXT NOT NULL,
  category TEXT DEFAULT '',
  content TEXT DEFAULT '',
  sort INTEGER DEFAULT 0,
  created_by TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS exercises (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject TEXT NOT NULL,
  book TEXT NOT NULL DEFAULT '必修一',
  category TEXT NOT NULL DEFAULT '考试卷',
  title TEXT NOT NULL,
  tags TEXT DEFAULT '',
  content TEXT DEFAULT '',
  answer TEXT DEFAULT '',
  difficulty INTEGER DEFAULT 2,
  time_limit INTEGER DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT,
  path TEXT NOT NULL,
  mime TEXT,
  size INTEGER,
  owner INTEGER,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS undo_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  account_id INTEGER,
  actor TEXT,
  label TEXT NOT NULL,
  op TEXT NOT NULL,
  target TEXT,
  before TEXT,
  after TEXT,
  reverted INTEGER NOT NULL DEFAULT 0,
  reverted_at TEXT,
  reverted_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_undo_ts ON undo_log(ts);
`);

const pgNow = () => new Date().toISOString();
const todayStr = () => {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
};
const nowStr = () => {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 19).replace('T', ' ');
};
const now = pgNow;

function setDefault(key, value) {
  const row = db.prepare('SELECT value FROM settings WHERE key=$1').get(key);
  if (!row) db.prepare('INSERT INTO settings(key,value) VALUES($1,$2)').run(key, JSON.stringify(value));
}
function getSetting(key, def) {
  const row = db.prepare('SELECT value FROM settings WHERE key=$1').get(key);
  if (!row) return def;
  try { return JSON.parse(row.value); } catch { return def; }
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value')
    .run(key, JSON.stringify(value));
}

function init() {
  exec(SCHEMA);
  setDefault('site', {
    name: '星光学习站',
    slogan: '高一上学期期末冲刺 · 每一分努力都算数',
    class_name: '高一(1)班',
    theme: 'dark',
    background: 'aurora',
    custom_bg: '',
    subject_homeworks: '1',
    lottery_cost: 1
  });
  const count = db.prepare('SELECT COUNT(*)::int AS c FROM accounts').get().c;
  if (count === 0) {
    const ts = now();
    const ins = db.prepare(`INSERT INTO accounts(username,password_hash,role,subject,display_name,can_edit,protected,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`);
    ['语文', '数学', '英语', '物理', '化学', '生物'].forEach((s, i) => {
      ins.run(s, bcrypt.hashSync('ilyparadise42', 10), 'subject', s, `${s}老师`, 1, 0, ts);
    });
    ins.run('ilyparadise', bcrypt.hashSync('yh.ilyparadise', 10), 'admin', null, 'ilyparadise', 1, 1, ts);
    ins.run('ai_admin', bcrypt.hashSync('AI@study2026#7x', 10), 'admin', null, 'AI管理员', 1, 1, ts);
  }
  if (db.prepare('SELECT COUNT(*)::int AS c FROM students').get().c === 0) {
    const ts = now();
    const ins = db.prepare('INSERT INTO students(name,class_name,sort,created_at) VALUES($1,$2,$3,$4)');
    for (let i = 1; i <= 10; i++) ins.run(`同学${i}`, '高一(1)班', i, ts);
  }
}

module.exports = { db, init, now, nowStr, todayStr, getSetting, setSetting, rawQuery };
