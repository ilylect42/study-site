'use strict';
/* Vercel Serverless 入口：所有 /api/* 请求都进到这里，转给 Express 应用
   出错时把错误信息直接显示出来，便于排查 */
let app = null;
try {
  app = require('../server/index.js');
} catch (e) {
  app = null;
  module.exports = (req, res) => {
    res.status(500).json({ error: 'BOOT_ERROR: ' + (e && e.stack || e) });
  };
}

if (app) {
  module.exports = (req, res) => {
    try {
      return app(req, res);
    } catch (e) {
      res.status(500).json({ error: 'RUN_ERROR: ' + (e && e.stack || e) });
    }
  };
}
