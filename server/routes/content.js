'use strict';
const express = require('express');
const { db, now } = require('../db');
const auth = require('../lib/auth');
const ctx = require('../lib/ctx');
const router = express.Router();
const { memo } = require('../lib/cache');

const SUBJECTS = ctx.COLLECT_SUBJECTS;
const SECTIONS = ['knowledge', 'method', 'extra'];
const EX_CATS = ['考试卷', '限时练', '自助餐', '原创题', '杂题'];

/* ---------------- 知识库 ---------------- */
router.get('/knowledge', (req, res) => {
  const { section, subject, q } = req.query;
  let sql = 'SELECT * FROM knowledge WHERE 1=1';
  const args = [];
  const add = (clause) => { args.push(...clause.params); let i = 0; sql += ' AND ' + clause.sql.replace(/\?/g, () => '$' + (args.length - clause.params.length + (++i))); };
  if (section) add({ sql: 'section=?', params: [section] });
  if (subject) add({ sql: 'subject=?', params: [subject] });
  if (q) add({ sql: '(title LIKE ? OR content LIKE ?)', params: [`%${q}%`, `%${q}%`] });
  sql += ' ORDER BY subject, sort, id';
  res.json({ items: db.prepare(sql).all(...args), sections: SECTIONS, subjects: SUBJECTS });
});

router.get('/knowledge/bundle', (req, res) => {
  const section = req.query.section || 'knowledge';
  const subject = req.query.subject || '';
  const data = memo('bundle:kb:' + section + ':' + subject, () => {
    let sql = 'SELECT * FROM knowledge WHERE section=$1';
    const args = [section];
    if (subject) { sql += ' AND subject=$2'; args.push(subject); }
    sql += ' ORDER BY subject, sort, id';
    return { items: db.prepare(sql).all(...args), sections: SECTIONS, subjects: SUBJECTS };
  });
  res.json(data);
});

router.get('/exercises/bundle', (req, res) => {
  const subject = req.query.subject || '数学';
  const book = req.query.book || '必修一';
  const category = req.query.category || '';
  const data = memo('bundle:ex:' + subject + ':' + book + ':' + category, () => {
    let sql = 'SELECT * FROM exercises WHERE subject=$1 AND book=$2';
    const args = [subject, book];
    if (category) { sql += ' AND category=$3'; args.push(category); }
    sql += ' ORDER BY category, sort, id';
    return { items: db.prepare(sql).all(...args), subjects: SUBJECTS, categories: EX_CATS, books: ['必修一'] };
  });
  res.json(data);
});


router.get('/knowledge/:id', (req, res) => {
  const item = db.prepare('SELECT * FROM knowledge WHERE id=$1').get(req.params.id);
  if (!item) return res.status(404).json({ error: '内容不存在' });
  res.json({ item });
});

router.post('/knowledge', auth.requireEditor, (req, res) => {
  const { section, subject, book, title, category, content, sort } = req.body || {};
  if (!SUBJECTS.includes(subject)) return res.status(400).json({ error: '学科错误（知识库不含英语）' });
  if (!title) return res.status(400).json({ error: '标题不能为空' });
  const info = db.prepare('INSERT INTO knowledge(section,subject,book,title,category,content,sort,created_by,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id')
    .run(section || 'knowledge', subject, book || '必修一', title, category || '', content || '', Number(sort) || 0, req.user.username, now());
  const item = db.prepare('SELECT * FROM knowledge WHERE id=$1').get(info.lastInsertRowid);
  ctx.logUndo({ label: `新增知识库 ${item.title}`, op: 'knowledge_insert', target: String(item.id), before: null, after: item, account: req.user, actor: req.user.username });
  res.json({ ok: true, item });
});

router.put('/knowledge/:id', auth.requireEditor, (req, res) => {
  const item = db.prepare('SELECT * FROM knowledge WHERE id=$1').get(req.params.id);
  if (!item) return res.status(404).json({ error: '内容不存在' });
  const b = req.body || {};
  const next = { section: b.section ?? item.section, subject: b.subject ?? item.subject, book: b.book ?? item.book, title: b.title ?? item.title, category: b.category ?? item.category, content: b.content ?? item.content, sort: b.sort ?? item.sort };
  db.prepare('UPDATE knowledge SET section=$1,subject=$2,book=$3,title=$4,category=$5,content=$6,sort=$7,updated_by=$8,updated_at=$9 WHERE id=$10')
    .run(next.section, next.subject, next.book, next.title, next.category, next.content, next.sort, req.user.username, now(), item.id);
  ctx.logUndo({ label: `修改知识库 ${item.title}`, op: 'knowledge_update', target: String(item.id), before: item, after: next, account: req.user, actor: req.user.username });
  res.json({ ok: true, item: db.prepare('SELECT * FROM knowledge WHERE id=$1').get(item.id) });
});

router.delete('/knowledge/:id', auth.requireEditor, (req, res) => {
  const item = db.prepare('SELECT * FROM knowledge WHERE id=$1').get(req.params.id);
  if (!item) return res.status(404).json({ error: '内容不存在' });
  db.prepare('DELETE FROM knowledge WHERE id=$1').run(item.id);
  ctx.logUndo({ label: `删除知识库 ${item.title}`, op: 'knowledge_delete', target: String(item.id), before: item, after: null, account: req.user, actor: req.user.username });
  res.json({ ok: true });
});

/* ---------------- 习题库 ---------------- */
router.get('/exercises', (req, res) => {
  const { subject, book, category, q } = req.query;
  let sql = 'SELECT * FROM exercises WHERE 1=1';
  const args = [];
  const add = (clause) => { args.push(...clause.params); let i = 0; sql += ' AND ' + clause.sql.replace(/\?/g, () => '$' + (args.length - clause.params.length + (++i))); };
  if (subject) add({ sql: 'subject=?', params: [subject] });
  if (book) add({ sql: 'book=?', params: [book] });
  if (category) add({ sql: 'category=?', params: [category] });
  if (q) add({ sql: '(title LIKE ? OR content LIKE ? OR tags LIKE ?)', params: [`%${q}%`, `%${q}%`, `%${q}%`] });
  sql += ' ORDER BY subject, category, sort, id';
  res.json({ items: db.prepare(sql).all(...args), subjects: SUBJECTS, categories: EX_CATS, books: ['必修一'] });
});

router.get('/exercises/:id', (req, res) => {
  const item = db.prepare('SELECT * FROM exercises WHERE id=$1').get(req.params.id);
  if (!item) return res.status(404).json({ error: '内容不存在' });
  res.json({ item });
});

router.post('/exercises', auth.requireEditor, (req, res) => {
  const { subject, book, category, title, tags, content, answer, difficulty, time_limit, sort } = req.body || {};
  if (!SUBJECTS.includes(subject)) return res.status(400).json({ error: '学科错误（习题库不含英语）' });
  if (!title) return res.status(400).json({ error: '标题不能为空' });
  const info = db.prepare('INSERT INTO exercises(subject,book,category,title,tags,content,answer,difficulty,time_limit,sort,created_by,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id')
    .run(subject, book || '必修一', EX_CATS.includes(category) ? category : '杂题', title, tags || '', content || '', answer || '', Number(difficulty) || 2, Number(time_limit) || 0, Number(sort) || 0, req.user.username, now());
  const item = db.prepare('SELECT * FROM exercises WHERE id=$1').get(info.lastInsertRowid);
  ctx.logUndo({ label: `新增习题 ${item.title}`, op: 'exercise_insert', target: String(item.id), before: null, after: item, account: req.user, actor: req.user.username });
  res.json({ ok: true, item });
});

router.put('/exercises/:id', auth.requireEditor, (req, res) => {
  const item = db.prepare('SELECT * FROM exercises WHERE id=$1').get(req.params.id);
  if (!item) return res.status(404).json({ error: '内容不存在' });
  const b = req.body || {};
  const next = {
    subject: b.subject ?? item.subject, book: b.book ?? item.book, category: b.category ?? item.category,
    title: b.title ?? item.title, tags: b.tags ?? item.tags, content: b.content ?? item.content,
    answer: b.answer ?? item.answer, difficulty: b.difficulty ?? item.difficulty, time_limit: b.time_limit ?? item.time_limit, sort: b.sort ?? item.sort
  };
  db.prepare('UPDATE exercises SET subject=$1,book=$2,category=$3,title=$4,tags=$5,content=$6,answer=$7,difficulty=$8,time_limit=$9,sort=$10,updated_by=$11,updated_at=$12 WHERE id=$13')
    .run(next.subject, next.book, next.category, next.title, next.tags, next.content, next.answer, next.difficulty, next.time_limit, next.sort, req.user.username, now(), item.id);
  ctx.logUndo({ label: `修改习题 ${item.title}`, op: 'exercise_update', target: String(item.id), before: item, after: next, account: req.user, actor: req.user.username });
  res.json({ ok: true, item: db.prepare('SELECT * FROM exercises WHERE id=$1').get(item.id) });
});

router.delete('/exercises/:id', auth.requireEditor, (req, res) => {
  const item = db.prepare('SELECT * FROM exercises WHERE id=$1').get(req.params.id);
  if (!item) return res.status(404).json({ error: '内容不存在' });
  db.prepare('DELETE FROM exercises WHERE id=$1').run(item.id);
  ctx.logUndo({ label: `删除习题 ${item.title}`, op: 'exercise_delete', target: String(item.id), before: item, after: null, account: req.user, actor: req.user.username });
  res.json({ ok: true });
});


module.exports = router;
