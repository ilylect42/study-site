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
  const log = db.prepare('SELECT * FROM undo_log WHERE id=$1').get(req.params.id);
  if (!log) return res.status(404).json({ error: '撤回记录不存在' });
  if (log.reverted) return res.status(400).json({ error: '该操作已经撤销过' });
  const before = log.before ? JSON.parse(log.before) : null;
  const after = log.after ? JSON.parse(log.after) : null;
  try {
    switch (log.op) {
      case 'task_insert':
        if (after) {
          db.prepare('DELETE FROM tasks WHERE id=$1').run(after.id);
          db.prepare('DELETE FROM completions WHERE task_id=$1').run(after.id);
        }
        break;
      case 'task_update':
        if (before) db.prepare('UPDATE tasks SET title=$1 WHERE id=$2').run(before.title, before.id);
        break;
      case 'task_delete':
        if (before) db.prepare('INSERT INTO tasks(id,date,subject,title,created_by,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING')
          .run(before.id, before.date, before.subject, before.title, before.created_by, before.created_at, before.updated_at);
        break;
      case 'completion': {
        const t = after || {};
        const prev = before;
        const student = db.prepare('SELECT * FROM students WHERE id=$1').get(t.student_id);
        // 删除当前流水与完成记录后，重新回到 before 状态
        const ex = db.prepare('SELECT * FROM completions WHERE date=$1 AND student_id=$2 AND subject=$3').get(t.date, t.student_id, t.subject);
        const curSub = db.prepare('SELECT COALESCE(SUM(delta),0) s FROM ledger WHERE student_id=$1 AND kind=$2 AND subject=$3 AND date=$4 AND ref=$5')
          .get(t.student_id, 'task', `sub:${t.subject}`, t.date, ex && ex.task_id ? `task:${ex.task_id}` : null).s;
        if (ex) db.prepare('DELETE FROM completions WHERE id=$1').run(ex.id);
        if (prev) db.prepare('INSERT INTO completions(date,student_id,subject,task_id,done,points,recorded_by,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING')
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
          db.prepare('DELETE FROM day_closes WHERE date=$1').run(after.date);
          for (const w of after.winners || []) {
            db.prepare('DELETE FROM closing_bonuses WHERE date=$1 AND student_id=$2').run(after.date, w.student_id);
            ctx.addLedger({ student_id: w.student_id, kind: 'bonus', subject: 'total', delta: -w.amount, note: '撤回结束当日（扣回奖励）', actor: req.user.username, date: after.date });
          }
        }
        break;
      case 'day_reopen':
        if (before && before.date) db.prepare('INSERT INTO day_closes(date,closed_by,closed_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING').run(before.date, before.closed_by, before.closed_at);
        break;
      case 'shop_insert':
        if (after) db.prepare('DELETE FROM shop_items WHERE id=$1').run(after.id);
        break;
      case 'shop_update':
        if (before) db.prepare('UPDATE shop_items SET kind=$1,name=$2,description=$3,price=$4,stock=$5,requires_use=$6,sort=$7 WHERE id=$8')
          .run(before.kind, before.name, before.description, before.price, before.stock, before.requires_use, before.sort, before.id);
        break;
      case 'shop_delete':
        if (before) db.prepare('INSERT INTO shop_items(id,kind,name,description,price,stock,requires_use,active,sort,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING')
          .run(before.id, before.kind, before.name, before.description, before.price, before.stock, before.requires_use, before.active, before.sort, before.created_at);
        break;
      case 'shop_buy':
        if (after && after.done) {
          for (const d of after.done) {
            const p = db.prepare('SELECT * FROM purchases WHERE id=$1').get(d.id);
            if (p) {
              const key = p.item_kind === 'total' ? 'total' : `sub:${p.item_kind}`;
              ctx.addLedger({ student_id: p.student_id, kind: 'buy', subject: key, delta: p.price, note: `撤回购买：${p.item_name}`, actor: req.user.username });
              db.prepare('UPDATE shop_items SET stock=stock+1 WHERE id=$1 AND stock IS NOT NULL').run(p.item_id);
              db.prepare('DELETE FROM purchases WHERE id=$1').run(p.id);
            }
          }
        }
        break;
      case 'knowledge_insert':
        if (after) db.prepare('DELETE FROM knowledge WHERE id=$1').run(after.id);
        break;
      case 'knowledge_update':
        if (before) db.prepare('UPDATE knowledge SET section=$1,subject=$2,book=$3,title=$4,category=$5,content=$6,sort=$7 WHERE id=$8')
          .run(before.section, before.subject, before.book, before.title, before.category, before.content, before.sort, before.id);
        break;
      case 'knowledge_delete':
        if (before) db.prepare('INSERT INTO knowledge(id,section,subject,book,title,category,content,sort,created_by,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING')
          .run(before.id, before.section, before.subject, before.book, before.title, before.category, before.content, before.sort, before.created_by, before.created_at, before.updated_at);
        break;
      case 'exercise_insert':
        if (after) db.prepare('DELETE FROM exercises WHERE id=$1').run(after.id);
        break;
      case 'exercise_update':
        if (before) db.prepare('UPDATE exercises SET subject=$1,book=$2,category=$3,title=$4,tags=$5,content=$6,answer=$7,difficulty=$8,time_limit=$9,sort=$10 WHERE id=$11')
          .run(before.subject, before.book, before.category, before.title, before.tags, before.content, before.answer, before.difficulty, before.time_limit, before.sort, before.id);
        break;
      case 'exercise_delete':
        if (before) db.prepare('INSERT INTO exercises(id,subject,book,category,title,tags,content,answer,difficulty,time_limit,sort,created_by,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT DO NOTHING')
          .run(before.id, before.subject, before.book, before.category, before.title, before.tags, before.content, before.answer, before.difficulty, before.time_limit, before.sort, before.created_by, before.created_at, before.updated_at);
        break;
      case 'student_insert':
        if (after) db.prepare('DELETE FROM students WHERE id=$1').run(after.id);
        break;
      case 'student_update':
        if (before) db.prepare('UPDATE students SET name=$1,class_name=$2,sort=$3 WHERE id=$4').run(before.name, before.class_name, before.sort, before.id);
        break;
      case 'student_delete':
        if (before) db.prepare('INSERT INTO students(id,name,class_name,sort,active,created_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING')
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
    db.prepare('UPDATE undo_log SET reverted=1, reverted_at=$1, reverted_by=$2 WHERE id=$3').run(now(), req.user.username, log.id);
    res.json({ ok: true, label: log.label });
  } catch (e) {
    res.status(400).json({ error: '撤回失败：' + e.message });
  }
});

module.exports = router;
