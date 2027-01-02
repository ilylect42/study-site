'use strict';
const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { db, now } = require('../db');
const auth = require('../lib/auth');
const router = express.Router();

/* 上传存储：
   - 运行在 Vercel（有 BLOB_READ_WRITE_TOKEN）→ 用 Vercel Blob（无本地磁盘）
   - 本地/普通服务器 → 存到 uploads 目录 */
const USE_BLOB = !!process.env.BLOB_READ_WRITE_TOKEN && (process.env.VERCEL || process.env.USE_BLOB === '1');
const memory = multer.memoryStorage();
const disk = multer.diskStorage({
  destination: (req, file, cb) => {
    const UP = process.env.UPLOAD_DIR || path.join(__dirname, '..', '..', 'uploads');
    fs.mkdirSync(UP, { recursive: true });
    cb(null, UP);
  },
  filename: (req, file, cb) => {
    const ext = (path.extname(file.originalname) || '').toLowerCase().slice(0, 10);
    cb(null, `${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
  }
});
const fileFilter = (req, file, cb) => {
  const ok = /^image\//.test(file.mimetype) || /^video\//.test(file.mimetype) || /^audio\//.test(file.mimetype) ||
    file.mimetype === 'application/pdf' || /^text\//.test(file.mimetype) || /\.(md|txt|csv)$/i.test(file.originalname);
  cb(ok ? null : new Error('不支持的文件类型'), ok);
};
const upload = multer({ storage: USE_BLOB ? memory : disk, limits: { fileSize: 60 * 1024 * 1024 }, fileFilter });

function kindOf(mime) {
  if (/^image\//.test(mime)) return 'image';
  if (/^video\//.test(mime)) return 'video';
  if (/^audio\//.test(mime)) return 'audio';
  return 'file';
}

router.post('/uploads', auth.requireEditor, upload.array('files', 10), async (req, res) => {
  try {
    const out = [];
    for (const f of req.files || []) {
      const mime = f.mimetype || '';
      const kind = kindOf(mime);
      let url;
      if (USE_BLOB) {
        const { put } = require('@vercel/blob');
        const ext = (path.extname(f.originalname) || '').toLowerCase().slice(0, 10);
        const name = `uploads/${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`;
        const blob = await put(name, f.buffer, { access: 'public', contentType: mime || 'application/octet-stream' });
        url = blob.url;
      } else {
        url = `/uploads/${f.filename}`;
      }
      const info = db.prepare('INSERT INTO assets(name,path,mime,size,owner,created_at) VALUES($1,$2,$3,$4,$5,$6) RETURNING id')
        .run(f.originalname, url, mime, f.size, req.user.id, now());
      out.push({ id: info.lastInsertRowid, name: f.originalname, url, kind, mime, size: f.size });
    }
    res.json({ ok: true, files: out });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

module.exports = router;
