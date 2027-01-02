'use strict';
/* Postgres 工作线程。
   主线程把查询写成 JSON → 放进共享内存 → Atomics.wait 等待 worker 写回结果。
   这样业务代码可以保持同步的 db.prepare(sql).get/all/run 写法，实际查询在后台线程完成。 */
const { parentPort, workerData } = require('worker_threads');
const { Pool } = require('pg');

const { sab, cfg } = workerData || {};
const i32 = new Int32Array(sab, 0, 8);   // [0]=dataLen, [1]=status, [2]=seq, [3]=free
const data = new Uint8Array(sab, 32);    // 数据区

const pool = new Pool({
  host: cfg.host,
  port: Number(cfg.port || 6543),
  user: cfg.user,
  password: cfg.password,
  database: cfg.database || 'postgres',
  ssl: { rejectUnauthorized: false },
  max: 3,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 30000
});
pool.on('error', () => {});

parentPort.on('message', (msg) => {
  const { id, sql, params, kind } = msg;
  // 查询串已经由主线程放进数据区（长度在 i32[0]）
  const len = Atomics.load(i32, 0);
  const query = Buffer.from(sab, 32, len).toString('utf8');
  (async () => {
    let payload;
    try {
      const res = await pool.query(query, params || []);
      let out;
      if (kind === 'all') out = res.rows;
      else if (kind === 'get') out = res.rows[0] || undefined;
      else if (kind === 'run') out = { changes: res.rowCount || 0, lastInsertRowid: res.rows && res.rows[0] ? res.rows[0].id : undefined };
      else out = res.rows;
      payload = { id, ok: true, result: out };
    } catch (e) {
      payload = { id, ok: false, error: e.message, code: e.code };
    }
    const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
    if (bytes.length > data.length - 64) {
      payload = { id, ok: false, error: '查询结果过大（超过共享内存上限）' };
      Buffer.from(JSON.stringify(payload), 'utf8').copy(Buffer.from(data.buffer, data.byteOffset));
      Atomics.store(i32, 0, JSON.stringify(payload).length);
    } else {
      bytes.copy(Buffer.from(data.buffer, data.byteOffset));
      Atomics.store(i32, 0, bytes.length);
    }
    Atomics.store(i32, 1, 1);
    Atomics.notify(i32, 1);
  })();
});
