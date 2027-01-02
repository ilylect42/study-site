'use strict';
const { db, now, nowStr, todayStr } = require('../db');

const SUBJECTS = ['语文', '数学', '英语', '物理', '化学', '生物'];
const COLLECT_SUBJECTS = ['语文', '数学', '物理', '化学', '生物']; // 知识库/习题库涉及的学科
const TZ_OFFSET = 8 * 3600 * 1000;

function localDate(ts) {
  const d = new Date((ts ? new Date(ts).getTime() : Date.now()) + TZ_OFFSET);
  return d.toISOString().slice(0, 10);
}
function localDateStr(ts) {
  const d = new Date((ts ? new Date(ts).getTime() : Date.now()) + TZ_OFFSET);
  return d.toISOString().slice(0, 19).replace('T', ' ');
}
function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 当日（按 date 字段）生效的倍率 */
function activeMultipliers(studentId, date) {
  const rows = db.prepare(`SELECT * FROM buffs WHERE student_id=$1 AND date=$2 AND kind IN ('multiplier','zero')`).all(studentId, date);
  let mult = 1, zero = false;
  for (const b of rows) {
    if (b.kind === 'zero') zero = true;
    if (b.kind === 'multiplier') mult *= Number(b.value || 1);
  }
  return { mult: zero ? 0 : mult, zero, buffs: rows };
}

function currentTicket(studentId) {
  const s = db.prepare(`SELECT value FROM settings WHERE key=$1`).get(`lottery_ticket_${studentId}`);
  if (!s) return 1;
  try { return JSON.parse(s.value); } catch { return 1; }
}
function ticketPrice(n) {
  return 50 * Math.pow(2, Math.max(0, n - 1));
}

function addLedger({ student_id, kind, subject, delta, note, ref, actor, date, meta, ts }) {
  const t = ts || now();
  const info = db.prepare(`INSERT INTO ledger(student_id,ts,date,kind,subject,delta,note,ref,actor,meta)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`).run(student_id, t, date || localDate(t), kind, subject || null, delta, note || '', ref || null, actor || null, meta ? JSON.stringify(meta) : null);
  return info.lastInsertRowid;
}

/** 积分基础分（不含倍率）：每科完成 = 1 分，每科仅一次 */
function baseScoreForDate(studentId, date) {
  const rows = db.prepare(`SELECT subject FROM completions WHERE date=$1 AND student_id=$2 AND done=1`).all(date, studentId);
  return rows.length;
}
/** 当日实际获得的学习积分 = Σ(学科基础分 × 当日倍率) */
function actualScoreForDate(studentId, date) {
  const base = baseScoreForDate(studentId, date);
  if (!base) return 0;
  const { mult } = activeMultipliers(studentId, date);
  return Math.round(base * mult);
}

function balance(studentId) {
  return db.prepare('SELECT COALESCE(SUM(delta),0) s FROM ledger WHERE student_id=$1').get(studentId).s;
}
function subjectBalance(studentId, subject) {
  return db.prepare('SELECT COALESCE(SUM(delta),0) s FROM ledger WHERE student_id=$1 AND subject=$2')
    .get(studentId, `sub:${subject}`).s;
}

/** 记录撤回日志 */
function logUndo({ label, op, target, before, after, account, actor }) {
  const info = db.prepare(`INSERT INTO undo_log(ts,account_id,actor,label,op,target,before,after) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`)
    .run(now(), account ? account.id : null, actor || (account && account.username) || '', label, op, target || '', JSON.stringify(before ?? null), JSON.stringify(after ?? null));
  return info.lastInsertRowid;
}

module.exports = {
  SUBJECTS, COLLECT_SUBJECTS, localDate, localDateStr, addDays, activeMultipliers,
  addLedger, baseScoreForDate, actualScoreForDate, balance, subjectBalance,
  ticketPrice, currentTicket, logUndo, now, nowStr, todayStr
};
