'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { db, now, getSetting, setSetting } = require('../db');
const auth = require('../lib/auth');
const ctx = require('../lib/ctx');
const router = express.Router();

router.get('/settings', (req, res) => {
  const site = getSetting('site');
  res.json({ site });
});

router.put('/settings', auth.requireAdmin, (req, res) => {
  const cur = getSetting('site');
  const b = req.body || {};
  const allowed = ['name', 'slogan', 'class_name', 'theme', 'background', 'custom_bg', 'subject_homeworks'];
  const next = { ...cur };
  for (const k of allowed) if (b[k] !== undefined) next[k] = b[k];
  setSetting('site', next);
  res.json({ ok: true, site: next });
});

/* 账号管理 */
function pubAccount(a) {
  return { id: a.id, username: a.username, role: a.role, subject: a.subject, display_name: a.display_name, can_edit: a.can_edit, active: a.active, protected: a.protected, created_at: a.created_at };
}
router.get('/accounts', auth.requireAdmin, (req, res) => {
  res.json({ accounts: db.prepare('SELECT * FROM accounts ORDER BY id').all().map(pubAccount) });
});

router.post('/accounts', auth.requireAdmin, (req, res) => {
  const { username, password, role, subject, display_name } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: '请填写账号和密码' });
  if (!['admin', 'subject', 'guest'].includes(role)) return res.status(400).json({ error: '角色错误' });
  if (db.prepare('SELECT 1 FROM accounts WHERE username=$1').get(username)) return res.status(400).json({ error: '账号已存在' });
  const info = db.prepare('INSERT INTO accounts(username,password_hash,role,subject,display_name,can_edit,created_at) VALUES($1,$2,$3,$4,$5,1,$6) RETURNING id')
    .run(username, bcrypt.hashSync(String(password), 10), role, subject || null, display_name || username, now());
  res.json({ ok: true, account: pubAccount(db.prepare('SELECT * FROM accounts WHERE id=$1').get(info.lastInsertRowid)) });
});

router.put('/accounts/:id', auth.requireAdmin, (req, res) => {
  const a = db.prepare('SELECT * FROM accounts WHERE id=$1').get(req.params.id);
  if (!a) return res.status(404).json({ error: '账号不存在' });
  const b = req.body || {};
  if (a.protected && b.active === 0) return res.status(400).json({ error: '该账号受保护，不能停用' });
  db.prepare('UPDATE accounts SET display_name=$1, can_edit=$2, active=$3 WHERE id=$4')
    .run(b.display_name ?? a.display_name, b.can_edit !== undefined ? (b.can_edit ? 1 : 0) : a.can_edit, b.active !== undefined ? (b.active ? 1 : 0) : a.active, a.id);
  res.json({ ok: true, account: pubAccount(db.prepare('SELECT * FROM accounts WHERE id=$1').get(a.id)) });
});

router.post('/accounts/:id/reset-password', auth.requireAdmin, (req, res) => {
  const a = db.prepare('SELECT * FROM accounts WHERE id=$1').get(req.params.id);
  if (!a) return res.status(404).json({ error: '账号不存在' });
  const pwd = req.body?.password || 'ilyparadise42';
  db.prepare('UPDATE accounts SET password_hash=$1 WHERE id=$2').run(bcrypt.hashSync(String(pwd), 10), a.id);
  res.json({ ok: true });
});

router.delete('/accounts/:id', auth.requireAdmin, (req, res) => {
  const a = db.prepare('SELECT * FROM accounts WHERE id=$1').get(req.params.id);
  if (!a) return res.status(404).json({ error: '账号不存在' });
  if (a.protected) return res.status(400).json({ error: '受保护账号不能删除' });
  db.prepare('DELETE FROM accounts WHERE id=$1').run(a.id);
  res.json({ ok: true });
});

module.exports = router;
