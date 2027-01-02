'use strict';
/* Vercel Serverless 入口：所有 /api/* 请求都进到这里，转给 Express 应用 */
const app = require('../server/index.js');

module.exports = (req, res) => {
  // Express app 是一个 (req,res) 处理函数
  return app(req, res);
};
