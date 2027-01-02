'use strict';
const express = require('express');
const { db, now, todayStr, getSetting } = require('../db');
const auth = require('../lib/auth');
const ctx = require('../lib/ctx');
const router = express.Router();
const { memo } = require('../lib/cache');

const SUBJECTS = ctx.SUBJECTS;
const dateOf = (req) => (req.query.date || req.body?.date || todayStr());

function validateDate(d) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
}

// 任务列表（含完成情况与未结束锁定提示）
router.get('/tasks', (req, res) => {
  const date = validateDate(req.query.date) ? req.query.date : todayStr();
  const tasks = db.prepare('SELECT * FROM tasks WHERE date=$1 ORDER BY subject').all(date);
  const closed = db.prepare('SELECT * FROM day_closes WHERE date=$1').get(date) || null;
  res.json({ date, tasks, closed });
});

// 新增/更新任务（6 科各一条）
router.post('/tasks', auth.requireEditor, (req, res) => {
  const { date, subject, title } = req.body || {};
  if (!validateDate(date)) return res.status(400).json({ error: '日期格式错误' });
  if (!SUBJECTS.includes(subject)) return res.status(400).json({ error: '学科错误' });
  const closed = db.prepare('SELECT * FROM day_closes WHERE date=$1').get(date);
  if (closed && req.user.role !== 'admin') return res.status(400).json({ error: '当日已结束，只有管理员可以修改' });
  const existing = db.prepare('SELECT * FROM tasks WHERE date=$1 AND subject=$2').get(date, subject);
  if (existing) {
    if (existing.title === (title || '')) return res.json({ ok: true, task: existing, unchanged: true });
    db.prepare('UPDATE tasks SET title=$1, updated_at=$2 WHERE id=$3').run(title || '', now(), existing.id);
    ctx.logUndo({ label: `修改任务 ${date} ${subject}`, op: 'task_update', target: String(existing.id), before: existing, after: { ...existing, title }, account: req.user, actor: req.user.username });
    return res.json({ ok: true, task: db.prepare('SELECT * FROM tasks WHERE id=$1').get(existing.id) });
  }
  const info = db.prepare('INSERT INTO tasks(date,subject,title,created_by,created_at) VALUES($1,$2,$3,$4,$5) RETURNING id').run(date, subject, title || '', req.user.username, now());
  const task = db.prepare('SELECT * FROM tasks WHERE id=$1').get(info.lastInsertRowid);
  ctx.logUndo({ label: `新增任务 ${date} ${subject}`, op: 'task_insert', target: String(task.id), before: null, after: task, account: req.user, actor: req.user.username });
  res.json({ ok: true, task });
});

router.delete('/tasks/:id', auth.requireEditor, (req, res) => {
  const task = db.prepare('SELECT * FROM tasks WHERE id=$1').get(req.params.id);
  if (!task) return res.status(404).json({ error: '任务不存在' });
  db.prepare('DELETE FROM tasks WHERE id=$1').run(task.id);
  ctx.logUndo({ label: `删除任务 ${task.date} ${task.subject}`, op: 'task_delete', target: String(task.id), before: task, after: null, account: req.user, actor: req.user.username });
  res.json({ ok: true });
});

// 某日全部完成情况（按同学 × 学科）
router.get('/completions', (req, res) => {
  const date = validateDate(req.query.date) ? req.query.date : todayStr();
  const students = db.prepare('SELECT * FROM students WHERE active=1 ORDER BY sort, id').all();
  const tasks = db.prepare('SELECT * FROM tasks WHERE date=$1').all(date);
  const rows = db.prepare('SELECT * FROM completions WHERE date=$1').all(date);
  const closed = db.prepare('SELECT * FROM day_closes WHERE date=$1').get(date) || null;
  const bon = db.prepare('SELECT * FROM closing_bonuses WHERE date=$1').all(date);
  const map = {};
  for (const r of rows) {
    map[r.student_id] = map[r.student_id] || {};
    map[r.student_id][r.subject] = r.done === 1;
  }
  const bonuses = {};
  for (const b of bon) bonuses[b.student_id] = b;
  const list = students.map(s => {
    const done = SUBJECTS.filter(sub => map[s.id] && map[s.id][sub]);
    const { mult } = ctx.activeMultipliers(s.id, date);
    const bonus = bonuses[s.id];
    const score = Math.round(done.length * mult) + (bonus ? bonus.amount : 0);
    return {
      id: s.id, name: s.name, class_name: s.class_name, done, done_count: done.length, mult,
      bonus: bonus ? { rank: bonus.rank, amount: bonus.amount } : null, score
    };
  });
  list.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'zh'));
  res.json({ date, subjects: SUBJECTS, students: list, closed, tasks });
});

// 勾选/取消 一名同学某学科任务
router.post('/completions', auth.requireEditor, (req, res) => {
  const { date, student_id, subject, done } = req.body || {};
  if (!validateDate(date)) return res.status(400).json({ error: '日期格式错误' });
  if (!SUBJECTS.includes(subject)) return res.status(400).json({ error: '学科错误' });
  const student = db.prepare('SELECT * FROM students WHERE id=$1').get(student_id);
  if (!student) return res.status(404).json({ error: '同学不存在' });
  const task = db.prepare('SELECT * FROM tasks WHERE date=$1 AND subject=$2').get(date, subject);
  if (!task) return res.status(400).json({ error: '当日该学科还没有发布任务，请先发布任务' });
  const closed = db.prepare('SELECT * FROM day_closes WHERE date=$1').get(date);
  if (closed && req.user.role !== 'admin') {
    return res.status(403).json({ error: '当日已结束，只有管理员可以通过【补录】修改完成情况' });
  }
  const isDone = done === undefined ? true : !!done;
  const existing = db.prepare('SELECT * FROM completions WHERE date=$1 AND student_id=$2 AND subject=$3').get(date, student_id, subject);
  if (existing && (existing.done === 1) === isDone) return res.json({ ok: true, unchanged: true });
  const { mult } = ctx.activeMultipliers(student_id, date);
  const gain = isDone ? Math.round(mult) : 0;
  db.prepare('DELETE FROM completions WHERE date=$1 AND student_id=$2 AND subject=$3').run(date, student_id, subject);
  if (isDone) {
    db.prepare('INSERT INTO completions(date,student_id,subject,task_id,done,points,recorded_by,created_at) VALUES($1,$2,$3,$4,1,$5,$6,$7) RETURNING id')
      .run(date, student_id, subject, task.id, gain, req.user.username, now());
  }
  // 更正流水：以该日期该科目首次记录为基准，写入差额，避免重复刷分
  const totalNow = db.prepare("SELECT COALESCE(SUM(delta),0) s FROM ledger WHERE student_id=$1 AND kind='task' AND subject=$2 AND date=$3").get(student_id, `sub:${subject}`, date).s;
  const totalAll = db.prepare("SELECT COALESCE(SUM(delta),0) s FROM ledger WHERE student_id=$1 AND kind='task' AND subject='total' AND date=$2").get(student_id, date).s;
  const delta = gain - totalNow;
  if (delta !== 0) {
    ctx.addLedger({ student_id: student_id, kind: 'task', subject: `sub:${subject}`, delta, note: isDone ? '补录/完成学习任务' : '取消完成（扣回积分）', ref: `task:${task.id}`, actor: req.user.username, date });
    ctx.addLedger({ student_id: student_id, kind: 'task', subject: 'total', delta, note: isDone ? '补录/完成学习任务' : '取消完成（扣回积分）', ref: `task:${task.id}`, actor: req.user.username, date });
  }
  ctx.logUndo({ label: `${isDone ? '完成' : '取消'} ${student.name} ${date} ${subject}`, op: 'completion', target: `${date}:${student_id}:${subject}`, before: existing || null, after: { date, student_id, subject, done: isDone }, account: req.user, actor: req.user.username });
  res.json({ ok: true, points: gain, delta });
});

// 批量：一次性设置某同学某日多科（可选）
router.post('/completions/batch', auth.requireEditor, (req, res) => {
  const { date, student_id, subjects } = req.body || {};
  if (!validateDate(date)) return res.status(400).json({ error: '日期格式错误' });
  const student = db.prepare('SELECT * FROM students WHERE id=$1').get(student_id);
  if (!student) return res.status(404).json({ error: '同学不存在' });
  if (db.prepare('SELECT * FROM day_closes WHERE date=$1').get(date) && req.user.role !== 'admin') return res.status(403).json({ error: '当日已结束' });
  for (const sub of subjects || []) {
    if (!SUBJECTS.includes(sub)) continue;
    const task = db.prepare('SELECT * FROM tasks WHERE date=$1 AND subject=$2').get(date, sub);
    if (!task) continue;
    const isDone = subjects ? true : false;
    const existing = db.prepare('SELECT * FROM completions WHERE date=$1 AND student_id=$2 AND subject=$3').get(date, student_id, sub);
    if (!existing) {
      const { mult } = ctx.activeMultipliers(student_id, date);
      const gain = Math.round(mult);
      db.prepare('INSERT INTO completions(date,student_id,subject,task_id,done,points,recorded_by,created_at) VALUES($1,$2,$3,$4,1,$5,$6,$7) RETURNING id').run(date, student_id, sub, task.id, gain, req.user.username, now());
      ctx.addLedger({ student_id, kind: 'task', subject: `sub:${sub}`, delta: gain, note: '完成学习任务', actor: req.user.username, date });
      ctx.addLedger({ student_id, kind: 'task', subject: 'total', delta: gain, note: '完成学习任务', actor: req.user.username, date });
    }
  }
  res.json({ ok: true });
});

// 结束当日：锁定名单并发放当日最多完成者的额外积分
router.post('/tasks/day/close', auth.requireEditor, (req, res) => {
  const date = validateDate(req.body?.date) ? req.body.date : todayStr();
  const existing = db.prepare('SELECT * FROM day_closes WHERE date=$1').get(date);
  if (existing) return res.status(400).json({ error: '当日已经结束过' });
  const { mult } = { mult: 1 };
  const rows = db.prepare("SELECT student_id, COUNT(*) c FROM completions WHERE date=$1 AND done=1 GROUP BY student_id ORDER BY c DESC").all(date);
  if (!rows.length) {
    // 仍允许结束，但没有同学完成
  }
  const max = rows.length ? rows[0].c : 0;
  const winners = rows.filter(r => r.c === max);
  db.prepare('INSERT INTO day_closes(date,closed_by,closed_at) VALUES($1,$2,$3) ON CONFLICT (date) DO NOTHING').run(date, req.user.username, now());
  const bonusList = [];
  if (max > 0) {
    winners.forEach((w, i) => {
      const amount = 1;
      db.prepare('INSERT INTO closing_bonuses(date,student_id,rank,amount,created_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT (date, student_id) DO NOTHING').run(date, w.student_id, i + 1, amount, now());
      ctx.addLedger({ student_id: w.student_id, kind: 'bonus', subject: 'total', delta: amount, note: `当日完成最多（${max} 科）额外奖励`, actor: req.user.username, date });
      bonusList.push({ student_id: w.student_id, amount, done: max });
    });
  }
  // 结束当日补偿写入日志，便于撤回
  ctx.logUndo({ label: `结束当日 ${date}`, op: 'day_close', target: date, before: null, after: { date, winners: bonusList }, account: req.user, actor: req.user.username });
  res.json({ ok: true, date, winners: bonusList, max });
});

// 解除当日锁定（管理员）
router.post('/tasks/day/reopen', auth.requireAdmin, (req, res) => {
  const date = validateDate(req.body?.date) ? req.body.date : todayStr();
  const existing = db.prepare('SELECT * FROM day_closes WHERE date=$1').get(date);
  if (!existing) return res.status(400).json({ error: '当日并未结束' });
  db.prepare('DELETE FROM day_closes WHERE date=$1').run(date);
  ctx.logUndo({ label: `重新开放 ${date}`, op: 'day_reopen', target: date, before: existing, after: null, account: req.user, actor: req.user.username });
  res.json({ ok: true });
});

// 日分析：按日期的完成情况汇总
router.get('/analysis/day', (req, res) => {
  const date = validateDate(req.query.date) ? req.query.date : todayStr();
  const students = db.prepare('SELECT * FROM students WHERE active=1 ORDER BY sort,id').all();
  const tasks = db.prepare('SELECT * FROM tasks WHERE date=$1').all(date);
  const rows = db.prepare('SELECT * FROM completions WHERE date=$1').all(date);
  const map = {};
  for (const r of rows) { map[r.student_id] = map[r.student_id] || {}; map[r.student_id][r.subject] = r; }
  const perSubject = SUBJECTS.map(s => {
    const total = students.length || 1;
    const done = rows.filter(r => r.subject === s && r.done === 1).length;
    return { subject: s, task: (tasks.find(t => t.subject === s) || {}).title || '', done, total, rate: Math.round(done / total * 100) };
  });
  const table = students.map(s => {
    const obj = { id: s.id, name: s.name, subjects: {}, done: 0, rate: 0, points: 0 };
    for (const sub of SUBJECTS) {
      const r = map[s.id] && map[s.id][sub];
      obj.subjects[sub] = r && r.done === 1;
      if (obj.subjects[sub]) { obj.done++; obj.points += r.points || 0; }
    }
    obj.rate = Math.round(obj.done / SUBJECTS.length * 100);
    return obj;
  });
  res.json({ date, subjects: SUBJECTS, perSubject, table, closed: !!db.prepare('SELECT 1 FROM day_closes WHERE date=$1').get(date) });
});


// ===== 打包接口：一次请求返回板块所需全部数据（减少隧道往返） =====
router.get('/tasks/bundle', (req, res) => {
  const date = validateDate(req.query.date) ? req.query.date : todayStr();
  const bundle = memo('bundle:completions:' + date, () => {
    const tasks = db.prepare('SELECT * FROM tasks WHERE date=$1 ORDER BY subject').all(date);
    const closed = db.prepare('SELECT * FROM day_closes WHERE date=$1').get(date) || null;
    const students = db.prepare('SELECT * FROM students WHERE active=1 ORDER BY sort, id').all();
    const rows = db.prepare('SELECT * FROM completions WHERE date=$1').all(date);
    const bon = db.prepare('SELECT * FROM closing_bonuses WHERE date=$1').all(date);
    const map = {}, bonuses = {};
    for (const r of rows) { map[r.student_id] = map[r.student_id] || {}; map[r.student_id][r.subject] = r.done === 1; }
    for (const b of bon) bonuses[b.student_id] = b;
    const list = students.map(s => {
      const done = SUBJECTS.filter(sub => map[s.id] && map[s.id][sub]);
      const { mult } = ctx.activeMultipliers(s.id, date);
      const bonus = bonuses[s.id];
      return { id: s.id, name: s.name, class_name: s.class_name, done, done_count: done.length, mult, bonus: bonus ? { rank: bonus.rank, amount: bonus.amount } : null, score: Math.round(done.length * mult) + (bonus ? bonus.amount : 0) };
    });
    list.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'zh'));
    const perSubject = SUBJECTS.map(s => {
      const total = students.length || 1;
      const doneN = rows.filter(r => r.subject === s && r.done === 1).length;
      return { subject: s, task: (tasks.find(t => t.subject === s) || {}).title || '', done: doneN, total, rate: Math.round(doneN / total * 100) };
    });
    const table = students.map(s => {
      const obj = { id: s.id, name: s.name, subjects: {}, done: 0, rate: 0, points: 0 };
      for (const sub of SUBJECTS) {
        const r = rows.find(x => x.student_id === s.id && x.subject === sub);
        obj.subjects[sub] = !!(r && r.done === 1);
        if (obj.subjects[sub]) { obj.done++; obj.points += r.points || 0; }
      }
      obj.rate = Math.round(obj.done / SUBJECTS.length * 100);
      return obj;
    });
    const rank = students.map(s => ({ id: s.id, name: s.name, value: ctx.balance(s.id) })).sort((a, b) => b.value - a.value).map((r, i) => ({ ...r, rank: i + 1 }));
    return { date, subjects: SUBJECTS, students: list, tasks, closed, analysis: { date, subjects: SUBJECTS, perSubject, table, closed: !!closed }, rank };
  });
  res.json(bundle);
});

module.exports = router;
