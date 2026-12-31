'use strict';
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(path.join(DATA_DIR, 'app.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'subject', -- admin | subject | guest
  subject TEXT,          -- 学科账号对应的学科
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
  date TEXT NOT NULL,              -- YYYY-MM-DD (北京时间)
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
  subject TEXT,          -- 学科或 'total'/'all'
  delta INTEGER NOT NULL,
  note TEXT,
  ref TEXT,
  actor TEXT,
  meta TEXT
);
CREATE INDEX IF NOT EXISTS idx_ledger_student ON ledger(student_id, ts);
CREATE TABLE IF NOT EXISTS shop_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,     -- 学科名 或 'total'
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  price INTEGER NOT NULL DEFAULT 1,
  stock INTEGER,          -- NULL = 不限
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
  kind TEXT NOT NULL,      -- ghost(厉鬼) | item(灵异道具) | shard(厉鬼拼图)
  name TEXT NOT NULL,
  rarity TEXT NOT NULL DEFAULT '普通',
  quality TEXT DEFAULT '', -- 拼图属于哪个厉鬼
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
  kind TEXT NOT NULL,      -- multiplier | zero | quiet
  value REAL NOT NULL DEFAULT 1,
  source TEXT,
  expires_at TEXT,
  meta TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS knowledge (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  section TEXT NOT NULL,   -- knowledge(知识点) | method(做题技巧) | extra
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
  category TEXT NOT NULL DEFAULT '考试卷', -- 考试卷/限时练/自助餐/原创题/杂题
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

const now = () => new Date().toISOString();
const todayStr = () => {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
};
const nowStr = () => {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 19).replace('T', ' ');
};

function setDefault(key, value) {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  if (!row) db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run(key, JSON.stringify(value));
}
function getSetting(key, def) {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  if (!row) return def;
  try { return JSON.parse(row.value); } catch { return def; }
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, JSON.stringify(value));
}

function init() {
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
  const count = db.prepare('SELECT COUNT(*) c FROM accounts').get().c;
  if (count === 0) {
    const ts = now();
    const ins = db.prepare(`INSERT INTO accounts(username,password_hash,role,subject,display_name,can_edit,protected,created_at)
      VALUES(?,?,?,?,?,?,?,?)`);
    // 学科老师账号
    ['语文', '数学', '英语', '物理', '化学', '生物'].forEach((s, i) => {
      ins.run(s, bcrypt.hashSync('ilyparadise42', 10), 'subject', s, `${s}老师`, 1, 0, ts);
    });
    // 用户管理员账号
    ins.run('ilyparadise', bcrypt.hashSync('yh.ilyparadise', 10), 'admin', null, 'ilyparadise', 1, 1, ts);
    // AI 管理员账号
    ins.run('ai_admin', bcrypt.hashSync('AI@study2026#7x', 10), 'admin', null, 'AI管理员', 1, 1, ts);
  }
  if (db.prepare('SELECT COUNT(*) c FROM students').get().c === 0) {
    const ts = now();
    const ins = db.prepare('INSERT INTO students(name,class_name,sort,created_at) VALUES(?,?,?,?)');
    for (let i = 1; i <= 10; i++) ins.run(`同学${i}`, '高一(1)班', i, ts);
  }
}

module.exports = { db, init, now, nowStr, todayStr, getSetting, setSetting };
