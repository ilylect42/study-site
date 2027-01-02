'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { db } = require('../db');
const auth = require('../lib/auth');
const router = express.Router();

router.post('/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: '请输入账号和密码' });
  const user = db.prepare('SELECT * FROM accounts WHERE username=$1').get(String(username).trim());
  if (!user || !user.active) return res.status(400).json({ error: '账号不存在或已被停用' });
  if (!bcrypt.compareSync(String(password), user.password_hash)) return res.status(400).json({ error: '密码错误' });
  const token = auth.sign(user);
  auth.setCookie(res, token);
  res.json({ ok: true, token, user: publicUser(user) });
});

router.post('/guest', (req, res) => {
  const user = { id: 0, username: 'guest', role: 'guest', subject: null, display_name: '游客', can_edit: 0 };
  const token = require('jsonwebtoken').sign({ uid: 0, role: 'guest' }, process.env.JWT_SECRET || 'study-site-secret-2026-ilyparadise', { expiresIn: '7d' });
  auth.setCookie(res, token);
  res.json({ ok: true, token, user });
});

router.get('/me', (req, res) => {
  if (!req.user) return res.json({ user: null });
  res.json({ user: req.user, role: req.user.role });
});

router.post('/logout', (req, res) => {
  auth.clearCookie(res);
  res.json({ ok: true });
});

router.post('/change-password', auth.requireAuth, (req, res) => {
  const { old_password, new_password } = req.body || {};
  if (!old_password || !new_password || String(new_password).length < 6) return res.status(400).json({ error: '新密码至少 6 位' });
  const user = db.prepare('SELECT * FROM accounts WHERE id=$1').get(req.user.id);
  if (!user || !bcrypt.compareSync(String(old_password), user.password_hash)) return res.status(400).json({ error: '原密码错误' });
  db.prepare('UPDATE accounts SET password_hash=$1 WHERE id=$2').run(bcrypt.hashSync(String(new_password), 10), user.id);
  res.json({ ok: true });
});

function publicUser(u) {
  return { id: u.id, username: u.username, role: u.role, subject: u.subject, display_name: u.display_name, can_edit: u.can_edit };
}

module.exports = router;
