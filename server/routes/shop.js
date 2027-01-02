'use strict';
const express = require('express');
const { db, now, todayStr } = require('../db');
const auth = require('../lib/auth');
const ctx = require('../lib/ctx');
const router = express.Router();
const { memo } = require('../lib/cache');

const KINDS = [...ctx.SUBJECTS, 'total'];

router.get('/shop/items', (req, res) => {
  const items = db.prepare('SELECT * FROM shop_items WHERE active=1 ORDER BY kind, sort, id').all();
  res.json({ items, kinds: KINDS });
});

router.post('/shop/items', auth.requireEditor, (req, res) => {
  const { kind, name, description, price, stock, requires_use, sort } = req.body || {};
  if (!KINDS.includes(kind)) return res.status(400).json({ error: '积分类型错误' });
  if (!name) return res.status(400).json({ error: '请填写兑换物名称' });
  const p = Number(price);
  if (!Number.isFinite(p) || p < 0) return res.status(400).json({ error: '价格错误' });
  const info = db.prepare('INSERT INTO shop_items(kind,name,description,price,stock,requires_use,active,sort,created_at) VALUES($1,$2,$3,$4,$5,$6,1,$7,$8) RETURNING id')
    .run(kind, name, description || '', p, stock === '' || stock === undefined || stock === null ? null : Number(stock), requires_use ? 1 : 0, Number(sort) || 0, now());
  const item = db.prepare('SELECT * FROM shop_items WHERE id=$1').get(info.lastInsertRowid);
  ctx.logUndo({ label: `新增商城物品 ${name}`, op: 'shop_insert', target: String(item.id), before: null, after: item, account: req.user, actor: req.user.username });
  res.json({ ok: true, item });
});

router.put('/shop/items/:id', auth.requireEditor, (req, res) => {
  const item = db.prepare('SELECT * FROM shop_items WHERE id=$1').get(req.params.id);
  if (!item) return res.status(404).json({ error: '物品不存在' });
  const b = req.body || {};
  const next = {
    kind: b.kind && KINDS.includes(b.kind) ? b.kind : item.kind,
    name: b.name !== undefined ? b.name : item.name,
    description: b.description !== undefined ? b.description : item.description,
    price: b.price !== undefined ? Number(b.price) : item.price,
    stock: b.stock === undefined ? item.stock : (b.stock === '' || b.stock === null ? null : Number(b.stock)),
    requires_use: b.requires_use !== undefined ? (b.requires_use ? 1 : 0) : item.requires_use,
    sort: b.sort !== undefined ? Number(b.sort) : item.sort
  };
  db.prepare('UPDATE shop_items SET kind=$1,name=$2,description=$3,price=$4,stock=$5,requires_use=$6,sort=$7 WHERE id=$8')
    .run(next.kind, next.name, next.description, next.price, next.stock, next.requires_use, next.sort, item.id);
  ctx.logUndo({ label: `修改商城物品 ${item.name}`, op: 'shop_update', target: String(item.id), before: item, after: next, account: req.user, actor: req.user.username });
  res.json({ ok: true, item: db.prepare('SELECT * FROM shop_items WHERE id=$1').get(item.id) });
});

router.delete('/shop/items/:id', auth.requireEditor, (req, res) => {
  const item = db.prepare('SELECT * FROM shop_items WHERE id=$1').get(req.params.id);
  if (!item) return res.status(404).json({ error: '物品不存在' });
  db.prepare('DELETE FROM shop_items WHERE id=$1').run(item.id);
  ctx.logUndo({ label: `删除商城物品 ${item.name}`, op: 'shop_delete', target: String(item.id), before: item, after: null, account: req.user, actor: req.user.username });
  res.json({ ok: true });
});

// 购买：可多选同学
router.post('/shop/buy', auth.requireEditor, (req, res) => {
  const { item_id, student_ids, note } = req.body || {};
  const item = db.prepare('SELECT * FROM shop_items WHERE id=$1').get(item_id);
  if (!item || !item.active) return res.status(404).json({ error: '物品不存在' });
  let ids = Array.isArray(student_ids) ? student_ids.map(Number).filter(Boolean) : [];
  if (!ids.length) return res.status(400).json({ error: '请选择购买该物品的同学' });
  ids = [...new Set(ids)];
  const done = [];
  const failed = [];
  for (const sid of ids) {
    const student = db.prepare('SELECT * FROM students WHERE id=$1').get(sid);
    if (!student) { failed.push({ sid, error: '同学不存在' }); continue; }
    const bal = item.kind === 'total' ? ctx.balance(sid) : ctx.subjectBalance(sid, item.kind);
    if (bal < item.price) { failed.push({ sid, name: student.name, error: `${item.kind === 'total' ? '总积分' : item.kind + '积分'}不足（${bal}/${item.price}）` }); continue; }
    if (item.stock !== null && item.stock <= 0) { failed.push({ sid, name: student.name, error: '库存不足' }); continue; }
    const subjectKey = item.kind === 'total' ? 'total' : `sub:${item.kind}`;
    ctx.addLedger({ student_id: sid, kind: 'buy', subject: subjectKey, delta: -item.price, note: `购买商城物品：${item.name}`, actor: req.user.username });
    if (item.stock !== null) db.prepare('UPDATE shop_items SET stock=stock-1 WHERE id=$1').run(item.id);
    const info = db.prepare('INSERT INTO purchases(student_id,item_id,item_kind,item_name,price,note,ts,actor) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id')
      .run(sid, item.id, item.kind, item.name, item.price, note || '', now(), req.user.username);
    done.push({ id: info.lastInsertRowid, student_id: sid, name: student.name });
  }
  if (done.length) {
    ctx.logUndo({ label: `购买 ${item.name} ×${done.length}`, op: 'shop_buy', target: String(item.id), before: null, after: { item: item.name, done, note }, account: req.user, actor: req.user.username });
  }
  res.json({ ok: true, done, failed });
});

router.get('/shop/purchases', (req, res) => {
  const rows = db.prepare(`SELECT p.*, s.name AS student_name FROM purchases p JOIN students s ON s.id=p.student_id
    ORDER BY p.ts DESC LIMIT 500`).all();
  res.json({ purchases: rows });
});

router.post('/shop/purchases/:id/use', auth.requireAdmin, (req, res) => {
  const p = db.prepare('SELECT * FROM purchases WHERE id=$1').get(req.params.id);
  if (!p) return res.status(404).json({ error: '记录不存在' });
  db.prepare('UPDATE purchases SET used=$1, used_at=$2, used_by=$3 WHERE id=$4').run(req.body?.used === false ? 0 : 1, now(), req.user.username, p.id);
  res.json({ ok: true });
});


router.get('/shop/bundle', (req, res) => {
  const data = memo('bundle:shop', () => {
    const items = db.prepare('SELECT * FROM shop_items WHERE active=1 ORDER BY kind, sort, id').all();
    const purchases = db.prepare(`SELECT p.*, s.name AS student_name FROM purchases p JOIN students s ON s.id=p.student_id ORDER BY p.ts DESC LIMIT 300`).all();
    const students = db.prepare('SELECT * FROM students WHERE active=1 ORDER BY sort, id').all();
    return {
      items, kinds: KINDS, purchases,
      students: students.map(s => ({ id: s.id, name: s.name, balance: ctx.balance(s.id), subjects: Object.fromEntries(ctx.SUBJECTS.map(x => [x, ctx.subjectBalance(s.id, x)])) }))
    };
  });
  res.json(data);
});

module.exports = router;
