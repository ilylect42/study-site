'use strict';
const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { db, now } = require('../db');
const auth = require('../lib/auth');
const router = express.Router();

const UP = process.env.UPLOAD_DIR || path.join(__dirname, '..', '..', 'uploads');
fs.mkdirSync(UP, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UP),
  filename: (req, file, cb) => {
    const ext = (path.extname(file.originalname) || '').toLowerCase().slice(0, 10);
    const safe = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`;
    cb(null, safe);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 60 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = /^image\//.test(file.mimetype) || /^video\//.test(file.mimetype) || /^audio\//.test(file.mimetype) ||
      file.mimetype === 'application/pdf' || /^text\//.test(file.mimetype) || /\.(md|txt|csv)$/i.test(file.originalname);
    cb(ok ? null : new Error('不支持的文件类型'), ok);
  }
});

router.post('/uploads', auth.requireEditor, upload.array('files', 10), (req, res) => {
  const out = [];
  for (const f of req.files || []) {
    const mime = f.mimetype || '';
    const kind = /^image\//.test(mime) ? 'image' : /^video\//.test(mime) ? 'video' : /^audio\//.test(mime) ? 'audio' : 'file';
    const info = db.prepare('INSERT INTO assets(name,path,mime,size,owner,created_at) VALUES(?,?,?,?,?,?)')
      .run(f.originalname, `/uploads/${f.filename}`, mime, f.size, req.user.id, now());
    out.push({ id: info.lastInsertRowid, name: f.originalname, url: `/uploads/${f.filename}`, kind, mime, size: f.size });
  }
  res.json({ ok: true, files: out });
});

module.exports = router;
