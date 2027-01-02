'use strict';
const express = require('express');
const { db, now, getSetting, todayStr } = require('../db');
const auth = require('../lib/auth');
const ctx = require('../lib/ctx');
const router = express.Router();
const { memo } = require('../lib/cache');

router.get('/students', (req, res) => {
  const students = db.prepare('SELECT * FROM students WHERE active=1 ORDER BY sort, id').all();
  const out = students.map(s => ({
    ...s,
    balance: ctx.balance(s.id),
    subjects: Object.fromEntries(ctx.SUBJECTS.map(sub => [sub, ctx.subjectBalance(s.id, sub)])),
    ticket: ctx.currentTicket(s.id)
  }));
  res.json({ students: out, class_name: getSetting('site').class_name });
});

router.post('/students', auth.requireAdmin, (req, res) => {
  const { name, class_name, sort } = req.body || {};
  if (!name) return res.status(400).json({ error: '请填写同学姓名' });
  const info = db.prepare('INSERT INTO students(name,class_name,sort,created_at) VALUES($1,$2,$3,$4) RETURNING id')
    .run(name, class_name || getSetting('site').class_name || '', Number(sort) || 0, now());
  const s = db.prepare('SELECT * FROM students WHERE id=$1').get(info.lastInsertRowid);
  ctx.logUndo({ label: `添加同学 ${name}`, op: 'student_insert', target: String(s.id), before: null, after: s, account: req.user, actor: req.user.username });
  res.json({ ok: true, student: s });
});

router.put('/students/:id', auth.requireAdmin, (req, res) => {
  const s = db.prepare('SELECT * FROM students WHERE id=$1').get(req.params.id);
  if (!s) return res.status(404).json({ error: '同学不存在' });
  const b = req.body || {};
  const next = { name: b.name ?? s.name, class_name: b.class_name ?? s.class_name, sort: b.sort ?? s.sort };
  db.prepare('UPDATE students SET name=$1,class_name=$2,sort=$3 WHERE id=$4').run(next.name, next.class_name, next.sort, s.id);
  ctx.logUndo({ label: `修改同学 ${s.name}`, op: 'student_update', target: String(s.id), before: s, after: next, account: req.user, actor: req.user.username });
  res.json({ ok: true, student: db.prepare('SELECT * FROM students WHERE id=$1').get(s.id) });
});

router.delete('/students/:id', auth.requireAdmin, (req, res) => {
  const s = db.prepare('SELECT * FROM students WHERE id=$1').get(req.params.id);
  if (!s) return res.status(404).json({ error: '同学不存在' });
  db.prepare('DELETE FROM students WHERE id=$1').run(s.id);
  ctx.logUndo({ label: `删除同学 ${s.name}`, op: 'student_delete', target: String(s.id), before: s, after: null, account: req.user, actor: req.user.username });
  res.json({ ok: true });
});

// 个人中心
router.get('/students/:id/overview', (req, res) => {
  const s = db.prepare('SELECT * FROM students WHERE id=$1').get(req.params.id);
  if (!s) return res.status(404).json({ error: '同学不存在' });
  const days = db.prepare(`SELECT date, COUNT(*) done FROM completions WHERE student_id=$1 AND done=1 GROUP BY date ORDER BY date`).all(s.id);
  const ledger = db.prepare('SELECT * FROM ledger WHERE student_id=$1 ORDER BY id DESC LIMIT 100').all(s.id);
  const purchases = db.prepare('SELECT * FROM purchases WHERE student_id=$1 ORDER BY ts DESC LIMIT 100').all(s.id);
  const props = db.prepare(`SELECT p.*, i.name, i.kind AS ikind, i.rarity, i.effect FROM user_props p JOIN lottery_items i ON i.id=p.item_id WHERE p.student_id=$1 ORDER BY i.kind, i.name`).all(s.id);
  const buffs = db.prepare('SELECT * FROM buffs WHERE student_id=$1 AND date>=$2 ORDER BY id DESC LIMIT 20').all(s.id, todayStr());
  const totalDone = db.prepare('SELECT COUNT(*) c FROM completions WHERE student_id=$1 AND done=1').get(s.id).c;
  res.json({
    student: s, balance: ctx.balance(s.id),
    subjects: Object.fromEntries(ctx.SUBJECTS.map(sub => [sub, ctx.subjectBalance(s.id, sub)])),
    days, ledger, purchases, props, buffs, totalDone, ticket: ctx.currentTicket(s.id)
  });
});

// 排行榜
router.get('/leaderboard', (req, res) => {
  const period = req.query.period || 'total';
  const date = req.query.date || todayStr();
  const students = db.prepare('SELECT * FROM students WHERE active=1').all();
  let rows = [];
  if (period === 'total') {
    rows = students.map(s => ({ id: s.id, name: s.name, value: ctx.balance(s.id) }));
  } else if (period === 'today' || period === 'date') {
    rows = students.map(s => ({ id: s.id, name: s.name, value: ctx.actualScoreForDate(s.id, date) }));
  } else if (period === 'week') {
    const start = ctx.addDays(date, -6);
    rows = students.map(s => {
      const r = db.prepare(`SELECT COALESCE(SUM(delta),0) s FROM ledger WHERE student_id=$1 AND kind='task' AND subject='total' AND date BETWEEN $2 AND $3`).get(s.id, start, date);
      const done = db.prepare(`SELECT COUNT(*) c FROM completions WHERE student_id=$1 AND done=1 AND date BETWEEN $2 AND $3`).get(s.id, start, date);
      return { id: s.id, name: s.name, value: r.s, done: done.c };
    });
  }
  rows.sort((a, b) => b.value - a.value);
  res.json({ period, date, rows: rows.map((r, i) => ({ ...r, rank: i + 1 })) });
});


router.get('/students/:id/bundle', (req, res) => {
  const sid = Number(req.params.id);
  const data = memo('bundle:me:' + sid, () => {
    const s = db.prepare('SELECT * FROM students WHERE id=$1').get(sid);
    if (!s) return { error: '同学不存在' };
    const days = db.prepare(`SELECT date, COUNT(*) done FROM completions WHERE student_id=$1 AND done=1 GROUP BY date ORDER BY date`).all(s.id);
    const ledger = db.prepare('SELECT * FROM ledger WHERE student_id=$1 ORDER BY id DESC LIMIT 100').all(s.id);
    const purchases = db.prepare('SELECT * FROM purchases WHERE student_id=$1 ORDER BY ts DESC LIMIT 100').all(s.id);
    const props = db.prepare(`SELECT p.*, i.name, i.kind AS ikind, i.rarity, i.effect FROM user_props p JOIN lottery_items i ON i.id=p.item_id WHERE p.student_id=$1 ORDER BY i.kind, i.name`).all(s.id);
    const totalDone = db.prepare('SELECT COUNT(*) c FROM completions WHERE student_id=$1 AND done=1').get(s.id).c;
    const students = db.prepare('SELECT * FROM students WHERE active=1 ORDER BY sort, id').all().map(x => ({ id: x.id, name: x.name }));
    return { student: s, balance: ctx.balance(s.id), subjects: Object.fromEntries(ctx.SUBJECTS.map(sub => [sub, ctx.subjectBalance(s.id, sub)])), days, ledger, purchases, props, totalDone, ticket: ctx.currentTicket(s.id), students };
  });
  res.json(data);
});

module.exports = router;
