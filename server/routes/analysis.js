'use strict';
const express = require('express');
const { db, todayStr } = require('../db');
const ctx = require('../lib/ctx');
const router = express.Router();
const { memo } = require('../lib/cache');

function buildReport(from, to, { studentId = null, mode = 'daily' } = {}) {
  const students = db.prepare('SELECT * FROM students WHERE active=1 ORDER BY sort, id').all();
  const dates = db.prepare('SELECT DISTINCT date FROM completions WHERE date BETWEEN $1 AND $2 ORDER BY date').all(from, to).map(r => r.date);
  // 也包含有任务但没人完成的日期
  const taskDates = db.prepare('SELECT DISTINCT date FROM tasks WHERE date BETWEEN $1 AND $2 ORDER BY date').all(from, to).map(r => r.date);
  const allDates = [...new Set([...dates, ...taskDates])].sort();
  const studentRows = students.map(s => {
    let done = 0, days = 0;
    const perSub = Object.fromEntries(ctx.SUBJECTS.map(x => [x, 0]));
    for (const d of allDates) {
      const rows = db.prepare('SELECT subject FROM completions WHERE date=$1 AND student_id=$2 AND done=1').all(d, s.id);
      if (rows.length) { days++; done += rows.length; for (const r of rows) perSub[r.subject]++; }
    }
    const totalPoints = ctx.balance(s.id);
    return { id: s.id, name: s.name, done, days, perSub, totalPoints, avg: allDates.length ? (done / allDates.length).toFixed(1) : '0.0' };
  });
  studentRows.sort((a, b) => b.done - a.done || b.totalPoints - a.totalPoints);
  const rowsPerDate = allDates.map(d => {
    const rows = db.prepare('SELECT student_id, subject FROM completions WHERE date=$1 AND done=1').all(d);
    const map = {};
    for (const r of rows) map[r.student_id] = (map[r.student_id] || 0) + 1;
    return {
      date: d, counts: students.map(s => map[s.id] || 0),
      total: rows.length
    };
  });
  return {
    from, to, dates: allDates, students: students.map(s => ({ id: s.id, name: s.name })),
    studentRows, rowsPerDate, subjects: ctx.SUBJECTS
  };
}

router.get('/analysis/report', (req, res) => {
  const to = req.query.to || todayStr();
  const from = req.query.from || ctx.addDays(to, -6);
  const report = buildReport(from, to);
  res.json(report);
});

// 自动排版器：生成纯文本块（每日完成情况 / 积分排名 / 每周 / 历史）
router.get('/analysis/auto', (req, res) => {
  const to = req.query.to || todayStr();
  const from = req.query.from || ctx.addDays(to, -6);
  const kind = req.query.kind || 'daily';
  const report = buildReport(from, to);

  if (kind === 'daily' || kind === 'date') {
    const dates = req.query.date ? [req.query.date] : report.dates;
    let out = '';
    for (const d of dates) {
      const students = db.prepare('SELECT * FROM students WHERE active=1 ORDER BY sort,id').all();
      const tasks = db.prepare('SELECT * FROM tasks WHERE date=$1').all(d);
      const rows = db.prepare('SELECT * FROM completions WHERE date=$1 AND done=1').all(d);
      const map = {};
      for (const row of rows) { map[row.student_id] = map[row.student_id] || {}; map[row.student_id][row.subject] = true; }
      out += `【${d} 每日任务完成情况】\n`;
      out += `学科任务：${tasks.map(t => `${t.subject}-${t.title}`).join('；') || '（未发布）'}\n`;
      out += '姓名\t' + ctx.SUBJECTS.join('\t') + '\t完成数\t得分\n';
      for (const s of students) {
        const done = ctx.SUBJECTS.filter(sub => map[s.id] && map[s.id][sub]);
        out += `${s.name}\t` + ctx.SUBJECTS.map(sub => (map[s.id] && map[s.id][sub] ? '√' : '×')).join('\t') + `\t${done.length}\t${ctx.actualScoreForDate(s.id, d)}\n`;
      }
      out += `统计：${students.length} 人参与，完成 ${rows.length} 人次，完成率 ${(rows.length / (students.length * 6) * 100).toFixed(1)}%\n\n`;
    }
    return res.json({ ok: true, text: out });
  }
  if (kind === 'rank' || kind === 'total') {
    let out = '【积分总排名】\n排名\t姓名\t总积分\t完成科目数\n';
    const all = db.prepare('SELECT * FROM students WHERE active=1 ORDER BY sort,id').all();
    const ranked = all.map(s => ({ s, bal: ctx.balance(s.id), done: db.prepare('SELECT COUNT(*) c FROM completions WHERE student_id=$1 AND done=1').get(s.id).c }))
      .sort((a, b) => b.bal - a.bal);
    ranked.forEach((r, i) => { out += `${i + 1}\t${r.s.name}\t${r.bal}\t${r.done}\n`; });
    return res.json({ ok: true, text: out });
  }
  // week / month / history
  let out = `【${from} ~ ${to} 学习情况汇总】\n排名\t姓名\t完成科目总数\t完成天数\t日均完成\n`;
  report.studentRows.forEach((r, i) => { out += `${i + 1}\t${r.name}\t${r.done}\t${r.days}\t${r.avg}\n`; });
  out += '\n【各科完成人次】\n姓名\t' + ctx.SUBJECTS.join('\t') + '\n';
  report.studentRows.forEach(r => { out += `${r.name}\t` + ctx.SUBJECTS.map(s => r.perSub[s]).join('\t') + '\n'; });
  out += '\n【每日完成趋势】\n日期\t' + report.students.map(s => s.name).join('\t') + '\t合计\n';
  for (const d of report.rowsPerDate) {
    out += `${d.date}\t` + d.counts.join('\t') + `\t${d.total}\n`;
  }
  return res.json({ ok: true, text: out });
});

// 兼容：POST 返回排版文本
router.post('/analysis/auto', (req, res) => {
  const to = req.body?.to || todayStr();
  const from = req.body?.from || ctx.addDays(to, -6);
  const kind = req.body?.kind || 'week';
  const redirect = `/api/analysis/auto?kind=${encodeURIComponent(kind)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}${req.body?.date ? '&date=' + encodeURIComponent(req.body.date) : ''}`;
  res.json({ ok: true, url: redirect });
});


router.get('/analysis/bundle', (req, res) => {
  const kind = req.query.kind || 'daily';
  const to = req.query.to || todayStr();
  const from = req.query.from || ctx.addDays(to, -6);
  const date = req.query.date || '';
  const data = memo('bundle:analysis:' + kind + ':' + from + ':' + to + ':' + date, () => {
    // 复用 auto 逻辑：同步计算
    const report = buildReport(from, to);
    let text = '';
    if (kind === 'daily' || kind === 'date') {
      const dates = date ? [date] : report.dates;
      for (const d of dates) {
        const students = db.prepare('SELECT * FROM students WHERE active=1 ORDER BY sort,id').all();
        const tasks = db.prepare('SELECT * FROM tasks WHERE date=$1').all(d);
        const rows = db.prepare('SELECT * FROM completions WHERE date=$1 AND done=1').all(d);
        const map = {};
        for (const row of rows) { map[row.student_id] = map[row.student_id] || {}; map[row.student_id][row.subject] = true; }
        text += `【${d} 每日任务完成情况】\n`;
        text += `学科任务：${tasks.map(t => `${t.subject}-${t.title}`).join('；') || '（未发布）'}\n`;
        text += '姓名\t' + ctx.SUBJECTS.join('\t') + '\t完成数\t得分\n';
        for (const s of students) {
          const done = ctx.SUBJECTS.filter(sub => map[s.id] && map[s.id][sub]);
          text += `${s.name}\t` + ctx.SUBJECTS.map(sub => (map[s.id] && map[s.id][sub] ? '√' : '×')).join('\t') + `\t${done.length}\t${ctx.actualScoreForDate(s.id, d)}\n`;
        }
        text += `统计：${students.length} 人参与，完成 ${rows.length} 人次，完成率 ${(rows.length / (students.length * 6) * 100).toFixed(1)}%\n\n`;
      }
    } else if (kind === 'rank' || kind === 'total') {
      text = '【积分总排名】\n排名\t姓名\t总积分\t完成科目数\n';
      const all = db.prepare('SELECT * FROM students WHERE active=1 ORDER BY sort,id').all();
      const ranked = all.map(s => ({ s, bal: ctx.balance(s.id), done: db.prepare('SELECT COUNT(*) c FROM completions WHERE student_id=$1 AND done=1').get(s.id).c })).sort((a, b) => b.bal - a.bal);
      ranked.forEach((r, i) => { text += `${i + 1}\t${r.s.name}\t${r.bal}\t${r.done}\n`; });
    } else {
      text = `【${from} ~ ${to} 学习情况汇总】\n排名\t姓名\t完成科目总数\t完成天数\t日均完成\n`;
      report.studentRows.forEach((r, i) => { text += `${i + 1}\t${r.name}\t${r.done}\t${r.days}\t${r.avg}\n`; });
      text += '\n【各科完成人次】\n姓名\t' + ctx.SUBJECTS.join('\t') + '\n';
      report.studentRows.forEach(r => { text += `${r.name}\t` + ctx.SUBJECTS.map(s => r.perSub[s]).join('\t') + '\n'; });
      text += '\n【每日完成趋势】\n日期\t' + report.students.map(s => s.name).join('\t') + '\t合计\n';
      for (const d of report.rowsPerDate) text += `${d.date}\t` + d.counts.join('\t') + `\t${d.total}\n`;
    }
    return { kind, from, to, date, text };
  });
  res.json(data);
});

module.exports = { router, buildReport };
