'use strict';
const jwt = require('jsonwebtoken');
const { db } = require('../db');

const SECRET = process.env.JWT_SECRET || 'study-site-secret-2026-ilyparadise';
const COOKIE = 'study_token';
const MAX_AGE = 7 * 24 * 3600 * 1000;

function sign(user) {
  return jwt.sign({ uid: user.id, role: user.role }, SECRET, { expiresIn: '7d' });
}
function parseToken(req) {
  let token = null;
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) token = h.slice(7);
  if (!token && req.headers.cookie) {
    const m = req.headers.cookie.split(';').map(s => s.trim()).find(s => s.startsWith(COOKIE + '='));
    if (m) token = decodeURIComponent(m.slice(COOKIE.length + 1));
  }
  if (!token) return null;
  try { return jwt.verify(token, SECRET); } catch { return null; }
}
function authMiddleware(req, res, next) {
  const payload = parseToken(req);
  if (payload) {
    const user = db.prepare('SELECT id,username,role,subject,display_name,can_edit,active FROM accounts WHERE id=$1').get(payload.uid);
    if (user && user.active) req.user = user;
  }
  next();
}
function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: '请先登录' });
  next();
}
function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: '请先登录' });
  if (req.user.role !== 'admin') return res.status(403).json({ error: '只有管理员可以执行此操作' });
  next();
}
function requireEditor(req, res, next) {
  if (!req.user) return res.status(401).json({ error: '请先登录' });
  if (req.user.role === 'guest') return res.status(403).json({ error: '游客只有浏览权限' });
  if (!req.user.can_edit && req.user.role !== 'admin') return res.status(403).json({ error: '该账号当前没有编辑权限' });
  next();
}
function setCookie(res, token) {
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(MAX_AGE / 1000)}`);
}
function clearCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

module.exports = { sign, authMiddleware, requireAuth, requireAdmin, requireEditor, setCookie, clearCookie };
