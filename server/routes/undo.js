'use strict';
const express = require('express');
const { db, now } = require('../db');
const auth = require('../lib/auth');
const ctx = require('../lib/ctx');
const router = express.Router();

router.get('/undo/list', auth.requireEditor, (req, res) => {
  const rows = db.prepare('SELECT * FROM undo_log ORDER BY id DESC LIMIT 100').all();
  res.json({ items: rows });
});

router.post('/undo/:id', auth.requireEditor, (req, res) => {
  const log = db.prepare('SELECT * FROM undo_log WHERE id=?').get(req.params.id);
  if (!log) return res.status(404).json({ error: '撤回记录不存在' });
  if (log.reverted) return res.status(400).json({ error: '该操作已经撤销过' });
  const before = log.before ? JSON.parse(log.before) : null;
  const after = log.after ? JSON.parse(log.after) : null;
  try {
    switch (log.op) {
      case 'task_insert':
        if (after) {
          db.prepare('DELETE FROM tasks WHERE id=?').run(after.id);
          db.prepare('DELETE FROM completions WHERE task_id=?').run(after.id);
        }
        break;
      case 'task_update':
        if (before) db.prepare('UPDATE tasks SET title=? WHERE id=?').run(before.title, before.id);
        break;
      case 'task_delete':
        if (before) db.prepare('INSERT OR IGNORE INTO tasks(id,date,subject,title,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
          .run(before.id, before.date, before.subject, before.title, before.created_by, before.created_at, before.updated_at);
        break;
      case 'completion': {
        const t = after || {};
        const prev = before;
        const student = db.prepare('SELECT * FROM students WHERE id=?').get(t.student_id);
        // 删除当前流水与完成记录后，重新回到 before 状态
        const ex = db.prepare('SELECT * FROM completions WHERE date=? AND student_id=? AND subject=?').get(t.date, t.student_id, t.subject);
        const curSub = db.prepare('SELECT COALESCE(SUM(delta),0) s FROM ledger WHERE student_id=? AND kind=? AND subject=? AND date=? AND ref=?')
          .get(t.student_id, 'task', `sub:${t.subject}`, t.date, ex && ex.task_id ? `task:${ex.task_id}` : null).s;
        if (ex) db.prepare('DELETE FROM completions WHERE id=?').run(ex.id);
        if (prev) db.prepare('INSERT INTO completions(date,student_id,subject,task_id,done,points,recorded_by,created_at) VALUES(?,?,?,?,?,?,?,?)')
          .run(prev.date, prev.student_id, prev.subject, prev.task_id, prev.done, prev.points, prev.recorded_by, prev.created_at);
        const want = prev ? prev.points || 0 : 0;
        const delta = want - curSub;
        if (delta !== 0 && student) {
          ctx.addLedger({ student_id: t.student_id, kind: 'task', subject: `sub:${t.subject}`, delta, note: '撤回操作（更正积分）', actor: req.user.username, date: t.date });
          ctx.addLedger({ student_id: t.student_id, kind: 'task', subject: 'total', delta, note: '撤回操作（更正积分）', actor: req.user.username, date: t.date });
        }
        break;
      }
      case 'day_close':
        if (after && after.date) {
          db.prepare('DELETE FROM day_closes WHERE date=?').run(after.date);
          for (const w of after.winners || []) {
            db.prepare('DELETE FROM closing_bonuses WHERE date=? AND student_id=?').run(after.date, w.student_id);
            ctx.addLedger({ student_id: w.student_id, kind: 'bonus', subject: 'total', delta: -w.amount, note: '撤回结束当日（扣回奖励）', actor: req.user.username, date: after.date });
          }
        }
        break;
      case 'day_reopen':
        if (before && before.date) db.prepare('INSERT OR IGNORE INTO day_closes(date,closed_by,closed_at) VALUES(?,?,?)').run(before.date, before.closed_by, before.closed_at);
        break;
      case 'shop_insert':
        if (after) db.prepare('DELETE FROM shop_items WHERE id=?').run(after.id);
        break;
      case 'shop_update':
        if (before) db.prepare('UPDATE shop_items SET kind=?,name=?,description=?,price=?,stock=?,requires_use=?,sort=? WHERE id=?')
          .run(before.kind, before.name, before.description, before.price, before.stock, before.requires_use, before.sort, before.id);
        break;
      case 'shop_delete':
        if (before) db.prepare('INSERT OR IGNORE INTO shop_items(id,kind,name,description,price,stock,requires_use,active,sort,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
          .run(before.id, before.kind, before.name, before.description, before.price, before.stock, before.requires_use, before.active, before.sort, before.created_at);
        break;
      case 'shop_buy':
        if (after && after.done) {
          for (const d of after.done) {
            const p = db.prepare('SELECT * FROM purchases WHERE id=?').get(d.id);
            if (p) {
              const key = p.item_kind === 'total' ? 'total' : `sub:${p.item_kind}`;
              ctx.addLedger({ student_id: p.student_id, kind: 'buy', subject: key, delta: p.price, note: `撤回购买：${p.item_name}`, actor: req.user.username });
              db.prepare('UPDATE shop_items SET stock=stock+1 WHERE id=? AND stock IS NOT NULL').run(p.item_id);
              db.prepare('DELETE FROM purchases WHERE id=?').run(p.id);
            }
          }
        }
        break;
      case 'knowledge_insert':
        if (after) db.prepare('DELETE FROM knowledge WHERE id=?').run(after.id);
        break;
      case 'knowledge_update':
        if (before) db.prepare('UPDATE knowledge SET section=?,subject=?,book=?,title=?,category=?,content=?,sort=? WHERE id=?')
          .run(before.section, before.subject, before.book, before.title, before.category, before.content, before.sort, before.id);
        break;
      case 'knowledge_delete':
        if (before) db.prepare('INSERT OR IGNORE INTO knowledge(id,section,subject,book,title,category,content,sort,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
          .run(before.id, before.section, before.subject, before.book, before.title, before.category, before.content, before.sort, before.created_by, before.created_at, before.updated_at);
        break;
      case 'exercise_insert':
        if (after) db.prepare('DELETE FROM exercises WHERE id=?').run(after.id);
        break;
      case 'exercise_update':
        if (before) db.prepare('UPDATE exercises SET subject=?,book=?,category=?,title=?,tags=?,content=?,answer=?,difficulty=?,time_limit=?,sort=? WHERE id=?')
          .run(before.subject, before.book, before.category, before.title, before.tags, before.content, before.answer, before.difficulty, before.time_limit, before.sort, before.id);
        break;
      case 'exercise_delete':
        if (before) db.prepare('INSERT OR IGNORE INTO exercises(id,subject,book,category,title,tags,content,answer,difficulty,time_limit,sort,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(before.id, before.subject, before.book, before.category, before.title, before.tags, before.content, before.answer, before.difficulty, before.time_limit, before.sort, before.created_by, before.created_at, before.updated_at);
        break;
      case 'student_insert':
        if (after) db.prepare('DELETE FROM students WHERE id=?').run(after.id);
        break;
      case 'student_update':
        if (before) db.prepare('UPDATE students SET name=?,class_name=?,sort=? WHERE id=?').run(before.name, before.class_name, before.sort, before.id);
        break;
      case 'student_delete':
        if (before) db.prepare('INSERT OR IGNORE INTO students(id,name,class_name,sort,active,created_at) VALUES(?,?,?,?,?,?)')
          .run(before.id, before.name, before.class_name, before.sort, before.active, before.created_at);
        break;
      case 'lottery_draw':
        if (after && after.student_id) {
          ctx.addLedger({ student_id: after.student_id, kind: 'lottery', subject: 'total', delta: after.cost || 0, note: `撤回抽奖：${after.item?.name || ''}`, actor: req.user.username });
          db.prepare('UPDATE ledger SET delta=delta WHERE 0').run();
        }
        break;
      default:
        return res.status(400).json({ error: '该类型操作暂不支持撤回：' + log.op });
    }
    db.prepare('UPDATE undo_log SET reverted=1, reverted_at=?, reverted_by=? WHERE id=?').run(now(), req.user.username, log.id);
    res.json({ ok: true, label: log.label });
  } catch (e) {
    res.status(400).json({ error: '撤回失败：' + e.message });
  }
});

module.exports = router;
