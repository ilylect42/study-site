'use strict';
const express = require('express');
const path = require('path');
const fs = require('fs');
const { marked } = require('marked');
const { JSDOM } = require('jsdom');
const createDOMPurify = require('dompurify');
const auth = require('../lib/auth');
const router = express.Router();

const window = new JSDOM('').window;
const DOMPurify = createDOMPurify(window);
marked.setOptions({ breaks: true, gfm: true });

function textToHtml(text, { sanitize = true } = {}) {
  // 自动识别是否是 HTML
  let html;
  if (/<[a-z][\s\S]*>/i.test(text) && /<\/[a-z]+>/i.test(text)) {
    html = text;
  } else {
    html = marked.parse(text || '');
  }
  if (sanitize) html = DOMPurify.sanitize(html, { ADD_ATTR: ['target', 'src', 'controls', 'loop', 'muted', 'playsinline', 'poster', 'alt', 'title'] });
  // 转换为站内适配：图片可点击放大、视频/音频直接可播
  html = html.replace(/<img([^>]*?)>/gi, (m, attrs) => {
    if (!/class=/.test(attrs)) return `<img${attrs} class="zoomable" loading="lazy">`;
    return `<img${attrs} loading="lazy">`;
  });
  return html;
}

router.post('/convert', (req, res) => {
  const { text, mode } = req.body || {};
  const html = textToHtml(String(text || ''));
  res.json({ ok: true, html, length: html.length });
});

// 给编辑页直接使用（无需登录也能调用转换器预览，但要先登录）
router.post('/convert/upload', auth.requireEditor, async (req, res) => {
  try {
    const { fileName, contentBase64, mime } = req.body || {};
    if (!contentBase64) return res.status(400).json({ error: '缺少文件内容' });
    const buf = Buffer.from(contentBase64, 'base64');
    const text = buf.toString('utf8');
    res.json({ ok: true, text });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

module.exports = { router, textToHtml };
