'use strict';
const express = require('express');
const { db, now, todayStr } = require('../db');
const auth = require('../lib/auth');
const ctx = require('../lib/ctx');
const eng = require('../lib/lotteryEngine');
const router = express.Router();
const { memo } = require('../lib/cache');

function studentOf(req) {
  const id = Number(req.query.student_id || req.body?.student_id || req.student_id);
  return db.prepare('SELECT * FROM students WHERE id=$1').get(id);
}

router.get('/lottery/pool', (req, res) => {
  const items = db.prepare('SELECT * FROM lottery_items WHERE active=1 ORDER BY kind, rarity, name').all();
  const stats = {
    ghost: items.filter(i => i.kind === 'ghost').length,
    item: items.filter(i => i.kind === 'item').length,
    shard: items.filter(i => i.kind === 'shard').length
  };
  res.json({ items, stats });
});

router.get('/lottery/status', (req, res) => {
  const sid = Number(req.query.student_id);
  if (!sid) return res.status(400).json({ error: '缺少 student_id' });
  const ticket = ctx.currentTicket(sid);
  const cost = ticket <= 0 ? 50 : ctx.ticketPrice(ticket);
  const bal = ctx.balance(sid);
  const props = db.prepare(`SELECT p.*, i.name, i.kind AS ikind, i.rarity, i.effect, i.mechanic, i.cd_days, i.quality
    FROM user_props p JOIN lottery_items i ON i.id=p.item_id WHERE p.student_id=$1 ORDER BY i.kind, i.name`).all(sid);
  const logs = db.prepare('SELECT * FROM lottery_logs WHERE student_id=$1 ORDER BY id DESC LIMIT 50').all(sid);
  const buffs = db.prepare('SELECT * FROM buffs WHERE student_id=$1 ORDER BY id DESC LIMIT 30').all(sid);
  res.json({ ticket, cost, isFree: ticket <= 0, balance: bal, props, logs, buffs });
});

router.post('/lottery/draw', auth.requireEditor, (req, res) => {
  const sid = Number(req.body?.student_id);
  const student = db.prepare('SELECT * FROM students WHERE id=$1').get(sid);
  if (!student) return res.status(404).json({ error: '同学不存在' });
  try {
    let forceRarity = null;
    const lake = db.prepare("SELECT * FROM lottery_items WHERE mechanic='lake' AND active=1 LIMIT 1").get();
    if (lake) {
      const row = db.prepare("SELECT * FROM user_props WHERE student_id=$1 AND item_id=$2 AND cd_until IS NULL").get(sid, lake.id);
      if (row && row.qty > 0) {
        forceRarity = '史诗';
        eng.consumeProp(sid, lake.id, 1);
        db.prepare("UPDATE user_props SET cd_until=NULL WHERE student_id=$1 AND item_id=$2").run(sid, lake.id);
      }
    }
    const draw = eng.drawLottery(sid, { forceRarity });
    const cost = draw.cost;
    const nextTick = eng.recordDraw(sid, draw, { cost, actor: req.user.username });
    ctx.logUndo({ label: `抽奖 ${student.name} 获得 ${draw.pick.name}`, op: 'lottery_draw', target: String(draw.pick.id), before: null, after: { student_id: sid, item: draw.pick, cost }, account: req.user, actor: req.user.username });
    res.json({
      ok: true, item: { name: draw.pick.name, kind: draw.pick.kind, rarity: draw.pick.rarity, effect: draw.pick.effect, quality: draw.pick.quality },
      cost, next_ticket: nextTick, next_cost: nextTick <= 0 ? 50 : ctx.ticketPrice(nextTick), balance: ctx.balance(sid)
    });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// 物品列表（全部）
router.get('/lottery/items', auth.requireAdmin, (req, res) => {
  res.json({ items: db.prepare('SELECT * FROM lottery_items ORDER BY kind, rarity, id').all() });
});
router.post('/lottery/items', auth.requireAdmin, (req, res) => {
  const { kind, name, rarity, quality, effect, cd_days, mechanic } = req.body || {};
  if (!['ghost', 'item', 'shard'].includes(kind) || !name) return res.status(400).json({ error: '参数错误' });
  const info = db.prepare('INSERT INTO lottery_items(kind,name,rarity,quality,effect,cd_days,mechanic,active) VALUES($1,$2,$3,$4,$5,$6,$7,1) RETURNING id')
    .run(kind, name, rarity || '普通', quality || '', effect || '', Number(cd_days) || 0, mechanic || '');
  res.json({ ok: true, item: db.prepare('SELECT * FROM lottery_items WHERE id=$1').get(info.lastInsertRowid) });
});
router.put('/lottery/items/:id', auth.requireAdmin, (req, res) => {
  const it = db.prepare('SELECT * FROM lottery_items WHERE id=$1').get(req.params.id);
  if (!it) return res.status(404).json({ error: '不存在' });
  const b = req.body || {};
  db.prepare('UPDATE lottery_items SET name=$1,rarity=$2,quality=$3,effect=$4,cd_days=$5,mechanic=$6,active=$7 WHERE id=$8')
    .run(b.name ?? it.name, b.rarity ?? it.rarity, b.quality ?? it.quality, b.effect ?? it.effect, b.cd_days ?? it.cd_days, b.mechanic ?? it.mechanic, b.active !== undefined ? (b.active ? 1 : 0) : it.active, it.id);
  res.json({ ok: true, item: db.prepare('SELECT * FROM lottery_items WHERE id=$1').get(it.id) });
});
router.delete('/lottery/items/:id', auth.requireAdmin, (req, res) => {
  db.prepare('DELETE FROM lottery_items WHERE id=$1').run(req.params.id);
  res.json({ ok: true });
});

// 使用道具
router.post('/lottery/use', auth.requireEditor, (req, res) => {
  const { student_id, item_id, target_student_id, mechanic } = req.body || {};
  const sid = Number(student_id);
  const iid = Number(item_id);
  const prop = eng.propRow(sid, iid);
  const item = eng.byId(iid);
  if (!prop || !item) return res.status(400).json({ error: '你没有这件物品' });
  const student = db.prepare('SELECT * FROM students WHERE id=$1').get(sid);
  const target = target_student_id ? db.prepare('SELECT * FROM students WHERE id=$1').get(Number(target_student_id)) : null;
  const mech = item.mechanic || '';
  const today = todayStr();
  const cdCheck = () => prop.cd_until && prop.cd_until > now();
  if (cdCheck() && mech !== 'ghost_eye') return res.status(400).json({ error: '该物品冷却中，冷却结束时间 ' + ctx.localDateStr(prop.cd_until) });
  let msg = '';
  let payExtra = null;
  try {
    switch (mech) {
      case 'musicbox':
        eng.addTempBuff(sid, today, 'multiplier', 1.5, 2, '八音盒CD');
        eng.setPropState(sid, iid, { cd_until: new Date(Date.now() + 7 * 86400000).toISOString() });
        msg = '八音盒CD 使用成功：接下来 2 天每份积分倍率 1.5 倍（冷却 7 天）';
        break;
      case 'hairpin':
        eng.addTempBuff(sid, today, 'multiplier', 1.1, 1, '红蝶发卡');
        eng.setPropState(sid, iid, { cd_until: new Date(Date.now() + 3 * 86400000).toISOString() });
        msg = '佩戴红蝶发卡：1 天内积分倍率 +10%';
        break;
      case 'radio':
        eng.addPermanentBuff(sid, 'quiet', 0, '灵异收音机', { active: true });
        msg = '灵异收音机已激活';
        break;
      case 'list':
        if (!target) throw new Error('请选择目标同学');
        ctx.addLedger({ student_id: target.id, kind: 'buff', subject: 'total', delta: 0, note: `血字名单：下次抽奖费用 +50`, meta: { ticketExtra: 50 } });
        msg = `已对 ${target.name} 施加血字名单`;
        break;
      case 'tablet':
        if (!target) throw new Error('请选择目标同学');
        eng.addTempBuff(target.id, today, 'zero', 0, 1, '灵位牌');
        eng.setPropState(sid, iid, { cd_until: new Date(Date.now() + 10 * 86400000).toISOString() });
        msg = `${target.name} 今日无法获得新积分`;
        break;
      case 'eyestone':
        eng.addProp(sid, iid, 1);
        msg = '获得 1 颗鬼眼石';
        break;
      case 'photo':
        msg = '已随机查看一位同学的个人中心（见弹窗）';
        break;
      case 'fire':
        ctx.addLedger({ student_id: sid, kind: 'prop', subject: 'total', delta: 2, note: '鬼火：获得 2 积分' });
        msg = '鬼火燃烧，获得 2 积分';
        break;
      case 'ruler':
        if (!target) throw new Error('请选择目标同学');
        eng.addTempBuff(target.id, today, 'multiplier', 0.9, 1, '鬼尺');
        msg = `${target.name} 今日积分倍率 -10%`;
        break;
      case 'ingot':
        ctx.addLedger({ student_id: sid, kind: 'prop', subject: 'total', delta: 5, note: '灵异金元宝：获得 5 积分' });
        msg = '变卖金元宝，获得 5 积分';
        break;
      case 'mansion': {
        const rand = db.prepare("SELECT * FROM lottery_items WHERE kind='item' AND active=1 ORDER BY RANDOM() LIMIT 1").get();
        if (rand) eng.addProp(sid, rand.id, 1);
        msg = `鬼屋模型开启：获得 ${rand ? rand.name : '空'}`;
        break;
      }
      case 'talisman':
        eng.setPropState(sid, iid, { activated_until: JSON.stringify({ block: 1 }) });
        msg = '鬼符生效：抵消下一次灵异袭击';
        break;
      case 'scissors':
        if (!target) throw new Error('请选择目标同学');
        db.prepare("DELETE FROM buffs WHERE student_id=$1 AND date=$2 AND kind='multiplier'").run(target.id, today);
        msg = `剪断 ${target.name} 今日的 buff`;
        break;
      case 'mask':
        eng.addTempBuff(sid, today, 'multiplier', 0.9, 1, '鬼脸');
        msg = '鬼脸：本日倍率 -10%';
        break;
      case 'candle3':
        eng.setPropState(sid, iid, { activated_until: JSON.stringify({ block: 3 }) });
        msg = '血色蜡烛点燃：可抵消 3 次灵异袭击';
        break;
      case 'ancient_mirror': {
        if (!target) throw new Error('请选择目标同学');
        const rows = db.prepare('SELECT * FROM user_props WHERE student_id=$1 AND qty>0 ORDER BY RANDOM() LIMIT 1').all(target.id);
        if (rows.length) { eng.addProp(sid, rows[0].item_id, 1); msg = `复制了 ${target.name} 的一件物品`; }
        else msg = '对方没有可复制的物品';
        break;
      }
      case 'bell':
        if (!target) throw new Error('请选择目标同学');
        msg = eng.attack(sid, target.id, { amount: 1 + Math.floor(Math.random() * 2), note: '鬼铃', meta: { attackerName: student.name } }).note;
        break;
      case 'phone': {
        if (!target) throw new Error('请选择目标同学');
        const r = db.prepare('SELECT * FROM lottery_logs WHERE student_id=$1 ORDER BY id DESC LIMIT 1').get(target.id);
        msg = r ? `${target.name} 最近一次抽到：${r.item_name}` : '对方还没有抽奖记录';
        break;
      }
      case 'eyestone_special': msg = '鬼眼石已获得'; break;
      default: throw new Error('该物品暂不支持主动使用（被动/自动生效）');
    }
    if (['list', 'tablet', 'ruler', 'scissors', 'bell', 'ancient_mirror', 'phone'].includes(mech)) {
      eng.consumeProp(sid, iid, 1);
    }
    ctx.logUndo({ label: `使用 ${item.name}（${student.name}）`, op: 'prop_use', target: String(iid), before: null, after: { student_id: sid, item: item.name, msg }, account: req.user, actor: req.user.username });
    res.json({ ok: true, msg, target });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// 鬼眼（完整厉鬼）：主动使用两颗鬼眼开启全盛状态，5 倍，冷却 30 天
router.post('/lottery/ghost-eye', auth.requireEditor, (req, res) => {
  const sid = Number(req.body?.student_id);
  const gy = db.prepare("SELECT * FROM lottery_items WHERE mechanic='ghost_eye' AND active=1 LIMIT 1").get();
  if (!gy) return res.status(404).json({ error: '鬼眼未配置' });
  const prop = eng.propRow(sid, gy.id);
  if (!prop || prop.qty < 2) return res.status(400).json({ error: `需要 2 颗鬼眼才能开启全盛状态（当前 ${prop ? prop.qty : 0} 颗）` });
  if (prop.cd_until && prop.cd_until > now()) return res.status(400).json({ error: '鬼眼冷却中，冷却结束：' + ctx.localDateStr(prop.cd_until) });
  eng.addTempBuff(sid, todayStr(), 'multiplier', 5, 1, '鬼眼·全盛状态');
  eng.setPropState(sid, gy.id, { cd_until: new Date(Date.now() + 30 * 86400000).toISOString() });
  res.json({ ok: true, msg: '全盛状态开启：今日积分倍率 5 倍，冷却 30 天' });
});

// 替死鬼：主动使用，在 15 积分限度内替他人支付一次购买消费
router.post('/lottery/substitute', auth.requireEditor, (req, res) => {
  const { student_id, purchase_id, limit } = req.body || {};
  const sid = Number(student_id);
  const tg = db.prepare("SELECT * FROM lottery_items WHERE mechanic='substitute' AND active=1 LIMIT 1").get();
  if (!tg) return res.status(404).json({ error: '替死鬼未配置' });
  const prop = eng.propRow(sid, tg.id);
  if (!prop) return res.status(400).json({ error: '你没有替死鬼' });
  if (prop.cd_until && prop.cd_until > now()) return res.status(400).json({ error: '替死鬼冷却中：' + ctx.localDateStr(prop.cd_until) });
  const p = db.prepare('SELECT * FROM purchases WHERE id=$1').get(purchase_id);
  if (!p) return res.status(404).json({ error: '购买记录不存在' });
  const maxPay = Math.min(Number(limit) || 15, 15);
  const amount = Math.min(p.price, maxPay);
  // 从多人随机消耗积分来支付
  const others = db.prepare('SELECT id FROM students WHERE id!=$1 AND active=1').all(p.student_id);
  let remaining = amount;
  const used = [];
  while (remaining > 0 && others.length) {
    const r = others[Math.floor(Math.random() * others.length)];
    const bal = ctx.balance(r.id);
    const take = Math.min(bal, remaining, 1 + Math.floor(Math.random() * 3));
    if (take > 0) {
      ctx.addLedger({ student_id: r.id, kind: 'substitute', subject: 'total', delta: -take, note: `替死鬼：代 ${p.item_name} 支付` });
      remaining -= take;
      used.push(r.id);
    }
    if (used.length > 20) break;
  }
  if (remaining === amount) return res.status(400).json({ error: '其他人的积分不足' });
  ctx.addLedger({ student_id: p.student_id, kind: 'substitute', subject: 'total', delta: remaining, note: `替死鬼：${p.item_name} 消费由他人代付` });
  eng.setPropState(sid, tg.id, { cd_until: new Date(Date.now() + 7 * 86400000).toISOString() });
  res.json({ ok: true, msg: `替死鬼发动：代付 ${amount} 积分（随机消耗了 ${used.length} 位同学的积分）` });
});

// 许愿鬼：抵消任一次消费
router.post('/lottery/wish', auth.requireEditor, (req, res) => {
  const { student_id, purchase_id, target_student_id } = req.body || {};
  const sid = Number(student_id);
  const wg = db.prepare("SELECT * FROM lottery_items WHERE mechanic='wish' AND active=1 LIMIT 1").get();
  if (!wg) return res.status(404).json({ error: '许愿鬼未配置' });
  const prop = eng.propRow(sid, wg.id);
  if (!prop) return res.status(400).json({ error: '你没有许愿鬼' });
  const p = purchase_id ? db.prepare('SELECT * FROM purchases WHERE id=$1').get(purchase_id) : null;
  if (!p) return res.status(400).json({ error: '请选择要抵消的消费记录' });
  // 抵消消费：退回积分
  const key = p.item_kind === 'total' ? 'total' : `sub:${p.item_kind}`;
  const refund = p.price;
  const res2 = eng.attack(sid, p.student_id, { amount: 0, note: '许愿鬼', meta: { attackerName: '许愿鬼', wishFrom: true } });
  ctx.addLedger({ student_id: p.student_id, kind: 'wish', subject: key, delta: refund, note: `许愿鬼：抵消 ${p.item_name} 的消费` });
  ctx.addLedger({ student_id: p.student_id, kind: 'wish', subject: 'total', delta: refund, note: `许愿鬼：抵消 ${p.item_name} 的消费` });
  let penalty = '抵消成功，无负面效果';
  if (res2 && res2.blocked) {
    if (!res2.wishApplied) penalty = eng.applyWishPenalty(sid, '许愿鬼');
  } else if (!res2.blocked) {
    penalty = eng.applyWishPenalty(sid, '许愿鬼');
  }
  eng.consumeProp(sid, wg.id, 1);
  res.json({ ok: true, msg: `许愿鬼抵消了 ${p.item_name} 的 ${refund} 积分消费`, penalty });
});

// 积分流水
router.get('/ledger', (req, res) => {
  const sid = Number(req.query.student_id);
  if (!sid) return res.status(400).json({ error: '缺少 student_id' });
  const rows = db.prepare('SELECT * FROM ledger WHERE student_id=$1 ORDER BY id DESC LIMIT 300').all(sid);
  res.json({
    ledger: rows, balance: ctx.balance(sid),
    subjects: Object.fromEntries(ctx.SUBJECTS.map(s => [s, ctx.subjectBalance(sid, s)]))
  });
});


router.get('/lottery/bundle', (req, res) => {
  const sid = Number(req.query.student_id) || 0;
  const data = memo('bundle:lottery:' + sid, () => {
    const items = db.prepare('SELECT * FROM lottery_items WHERE active=1 ORDER BY kind, rarity, name').all();
    const stats = { ghost: items.filter(i => i.kind === 'ghost').length, item: items.filter(i => i.kind === 'item').length, shard: items.filter(i => i.kind === 'shard').length };
    const pool = { items, stats };
    let status = null;
    if (sid) {
      const ticket = ctx.currentTicket(sid);
      const cost = ticket <= 0 ? 50 : ctx.ticketPrice(ticket);
      const bal = ctx.balance(sid);
      const props = db.prepare(`SELECT p.*, i.name, i.kind AS ikind, i.rarity, i.effect, i.mechanic, i.cd_days, i.quality FROM user_props p JOIN lottery_items i ON i.id=p.item_id WHERE p.student_id=$1 ORDER BY i.kind, i.name`).all(sid);
      const logs = db.prepare('SELECT * FROM lottery_logs WHERE student_id=$1 ORDER BY id DESC LIMIT 50').all(sid);
      const buffs = db.prepare('SELECT * FROM buffs WHERE student_id=$1 ORDER BY id DESC LIMIT 30').all(sid);
      status = { ticket, cost, isFree: ticket <= 0, balance: bal, props, logs, buffs };
    }
    const students = db.prepare('SELECT * FROM students WHERE active=1 ORDER BY sort, id').all().map(s => ({ id: s.id, name: s.name, balance: ctx.balance(s.id), ticket: ctx.currentTicket(s.id) }));
    return { pool, status, sid, students };
  });
  res.json(data);
});

module.exports = router;
