'use strict';
const { db, now, nowStr, todayStr, getSetting, setSetting } = require('../db');
const ctx = require('./ctx');
const { RARITY_WEIGHTS } = require('./lotteryData');

const RARITY_ORDER = ['普通', '稀有', '史诗', '传说'];

function byId(id) { return db.prepare('SELECT * FROM lottery_items WHERE id=$1').get(id); }
function propRow(studentId, itemId) {
  return db.prepare('SELECT * FROM user_props WHERE student_id=$1 AND item_id=$2 ORDER BY id').get(studentId, itemId);
}

function drawLottery(studentId, { forceRarity = null } = {}) {
  const ticket = ctx.currentTicket(studentId);
  const paidCost = ticket <= 0 ? 50 : ctx.ticketPrice(ticket);
  const cost = ticket <= 0 ? 50 : (ticket === 1 ? 50 : ctx.ticketPrice(ticket));
  const bal = ctx.balance(studentId);
  const isFree = ticket <= 0;
  if (!isFree && bal < cost) throw new Error(`积分不足，需要 ${cost} 积分，当前 ${bal} 积分`);
  const pool = db.prepare('SELECT * FROM lottery_items WHERE active=1').all();
  if (!pool.length) throw new Error('抽奖池为空');
  let candidates = pool;
  if (forceRarity) candidates = pool.filter(p => RARITY_ORDER.indexOf(p.rarity) >= RARITY_ORDER.indexOf(forceRarity));
  if (!candidates.length) candidates = pool;
  let total = 0;
  const weights = candidates.map(p => {
    const rw = RARITY_WEIGHTS[p.rarity] || 20;
    const kw = p.kind === 'ghost' ? 20 : p.kind === 'shard' ? 30 : 50;
    const w = rw * kw;
    total += w;
    return w;
  });
  let r = Math.random() * total;
  let pick = candidates[candidates.length - 1];
  for (let i = 0; i < candidates.length; i++) {
    r -= weights[i];
    if (r <= 0) { pick = candidates[i]; break; }
  }
  return { pick, ticket, cost: isFree ? 0 : cost, fullCost: paidCost };
}

function recordDraw(studentId, draw, { cost, actor }) {
  const ts = now();
  if (cost > 0) {
    ctx.addLedger({ student_id: studentId, kind: 'lottery', subject: 'total', delta: -cost, note: `抽奖（第 ${draw.ticket} 次）`, actor, meta: { item: draw.pick.name } });
  }
  const nextTicket = draw.ticket === 0 ? 1 : draw.ticket + 1;
  setSetting(`lottery_ticket_${studentId}`, draw.ticket === 0 ? 1 : draw.ticket + 1);
  // 塞入物品
  const row = propRow(studentId, draw.pick.id);
  if (row) {
    db.prepare('UPDATE user_props SET qty=qty+1, obtained_at=$1 WHERE id=$2').run(ts, row.id);
  } else {
    db.prepare('INSERT INTO user_props(student_id,item_id,qty,obtained_at) VALUES($1,$2,1,$3) RETURNING id').run(studentId, draw.pick.id, ts);
  }
  db.prepare(`INSERT INTO lottery_logs(student_id,item_id,item_name,kind,rarity,cost,ts) VALUES($1,$2,$3,$4,$5,$6,$7)`)
    .run(studentId, draw.pick.id, draw.pick.name, draw.pick.kind, draw.pick.rarity, cost, ts);
  return nextTicket;
}

/** 消耗一个物品（返回 true/false） */
function consumeProp(studentId, itemId, qty = 1) {
  const row = propRow(studentId, itemId);
  if (!row || row.qty < qty) return false;
  if (row.qty - qty <= 0) db.prepare('DELETE FROM user_props WHERE id=$1').run(row.id);
  else db.prepare('UPDATE user_props SET qty=qty-$1 WHERE id=$2').run(qty, row.id);
  return true;
}
function addProp(studentId, itemId, qty = 1) {
  const row = propRow(studentId, itemId);
  const ts = now();
  if (row) db.prepare('UPDATE user_props SET qty=qty+$1 WHERE id=$2').run(qty, row.id);
  else db.prepare('INSERT INTO user_props(student_id,item_id,qty,obtained_at) VALUES($1,$2,$3,$4) RETURNING id').run(studentId, itemId, qty, ts);
}
function setPropState(studentId, itemId, fields) {
  const row = propRow(studentId, itemId);
  if (!row) return;
  const sets = Object.keys(fields).map(k => `${k}=?`).join(',');
  db.prepare(`UPDATE user_props SET ${sets} WHERE id=$1`).run(...Object.values(fields), row.id);
}

function addTempBuff(studentId, date, kind, value, days, source, note) {
  const ts = now();
  const rows = [];
  for (let i = 0; i < days; i++) {
    const d = ctx.addDays(date, i);
    rows.push(db.prepare(`INSERT INTO buffs(student_id,date,kind,value,source,created_at) VALUES($1,$2,$3,$4,$5,$6)`)
      .run(studentId, d, kind, value, source || '', ts));
  }
  return rows;
}

function addPermanentBuff(studentId, kind, value, source, meta, days = 2) {
  const ts = now();
  const date = todayStr();
  for (let i = 0; i < days; i++) {
    db.prepare(`INSERT INTO buffs(student_id,date,kind,value,source,meta,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)`)
      .run(studentId, ctx.addDays(date, i), kind, value, source || '', meta ? JSON.stringify(meta) : null, ts);
  }
}

function expireBuffs() {
  const t = now();
  db.prepare("UPDATE buffs SET expires_at=$1 WHERE kind='quiet' AND expires_at < $2").run(t, t);
}

function quietTransfer(fromStudent, toStudent, max = 7, note = '静悄悄') {
  const amount = 1 + Math.floor(Math.random() * max);
  const bal = ctx.balance(fromStudent);
  const real = Math.min(amount, bal);
  if (real > 0) {
    ctx.addLedger({ student_id: fromStudent, kind: 'transfer', subject: 'total', delta: -real, note: `${note}：被转移 ${real} 积分` });
    ctx.addLedger({ student_id: toStudent, kind: 'transfer', subject: 'total', delta: real, note: `${note}：转移获得 ${real} 积分` });
  }
  return real;
}

/**
 * 发起一次针对目标的「灵异影响」。
 * 返回 { success, transferred, target, applied, note }
 */
function attack(attackerId, targetId, { amount = 3, note = '灵异袭击', effect = 'steal', meta = {} } = {}) {
  if (!attackerId || !targetId || attackerId === targetId) {
    // 自身受到的影响
    if (targetId) handleQuiet(targetId, amount, note);
    return { success: false, note: '无法对自己发动' };
  }
  // 1. 替死：目标有正在生效的替死鬼（由外部传入 ref 判断）
  const target = db.prepare('SELECT id,name FROM students WHERE id=$1').get(targetId);
  if (!target) return { success: false, note: '目标不存在' };
  // 2. 鬼烛抵挡
  const candleItem = db.prepare("SELECT id FROM lottery_items WHERE mechanic='candle' AND active=1 LIMIT 1").get();
  const candle2 = db.prepare("SELECT id FROM lottery_items WHERE mechanic='candle3' AND active=1 LIMIT 1").get();
  let blocked = false;
  for (const ci of [candleItem, candle2]) {
    if (!ci) continue;
    const row = db.prepare("SELECT * FROM user_props WHERE student_id=$1 AND item_id=$2 AND cd_until IS NOT NULL").get(targetId, ci.id);
    // 简化：用 user_props 的 activated_until 表示鬼烛剩余次数（JSON）
    if (row && row.activated_until) {
      let st = {};
      try { st = JSON.parse(row.activated_until); } catch {}
      if (st && st.block > 0) {
        st.block -= 1;
        if (st.block <= 0) db.prepare('UPDATE user_props SET activated_until=NULL WHERE id=$1').run(row.id);
        else db.prepare('UPDATE user_props SET activated_until=$1 WHERE id=$2').run(JSON.stringify(st), row.id);
        blocked = true;
        break;
      }
    }
  }
  if (blocked) {
    // 许愿鬼规则：有鬼烛时，许愿鬼 50% 概率把严重负面施加给使用者
    if (meta.wishFrom) {
      if (Math.random() < 0.5) {
        applyWishPenalty(attackerId, '许愿鬼反噬');
      }
    }
    // 目标有「鬼笑」被动：被袭击反扣对方 1 分
    applyPassiveLaugh(targetId, attackerId);
    return { success: false, transferred: 0, blocked: true, note: `${target.name} 的鬼烛挡住了袭击` };
  }
  // 3. 成功袭击：转移积分
  const bal = ctx.balance(targetId);
  const real = Math.min(amount, Math.max(0, bal));
  if (real > 0) {
    ctx.addLedger({ student_id: targetId, kind: 'attack', subject: 'total', delta: -real, note: `${note}：被 ${meta.attackerName || '他人'} 夺走 ${real} 积分`, meta });
    ctx.addLedger({ student_id: attackerId, kind: 'attack', subject: 'total', delta: real, note: `灵异袭击：从 ${target.name} 获得 ${real} 积分`, meta });
  }
  // 4. 目标的「静悄悄」被动
  handleQuiet(targetId, 7, '静悄悄');
  // 5. 目标的「鬼笑」被动
  applyPassiveLaugh(targetId, attackerId);
  return { success: true, transferred: real, note: `袭击成功，转移 ${real} 积分` };
}

function handleQuiet(studentId, max, note) {
  const quietItem = db.prepare("SELECT id FROM lottery_items WHERE mechanic='quiet' AND active=1 LIMIT 1").get();
  if (!quietItem) return;
  const row = db.prepare("SELECT * FROM user_props WHERE student_id=$1 AND item_id=$2").get(studentId, quietItem.id);
  const buff = db.prepare("SELECT * FROM buffs WHERE student_id=$1 AND kind='quiet' AND expires_at > $2 ORDER BY id DESC LIMIT 1").get(studentId, now());
  if (!buff) return;
  // 对该学生进行转移（随机找一名其他同学）
  const others = db.prepare('SELECT id FROM students WHERE id!=$1 AND active=1').all(studentId);
  if (!others.length) return;
  const other = others[Math.floor(Math.random() * others.length)];
  quietTransfer(other.id, studentId, Math.min(7, max), `静悄悄（${note}）`);
}

function applyPassiveLaugh(targetId, attackerId) {
  const laughItem = db.prepare("SELECT id FROM lottery_items WHERE mechanic='laugh' AND active=1 LIMIT 1").get();
  if (!laughItem) return;
  const row = db.prepare("SELECT * FROM user_props WHERE student_id=$1 AND item_id=$2").get(targetId, laughItem.id);
  if (!row) return;
  const bal = ctx.balance(attackerId);
  const real = Math.min(1, Math.max(0, bal));
  if (real > 0) {
    ctx.addLedger({ student_id: attackerId, kind: 'attack', subject: 'total', delta: -real, note: '鬼笑：袭击者损失 1 积分' });
  }
}

function applyWishPenalty(studentId, source = '许愿鬼') {
  const roll = Math.random();
  let msg = '';
  const bal = ctx.balance(studentId);
  if (roll < 0.4) {
    // 严重：扣除全部积分（40%）
    if (bal > 0) {
      ctx.addLedger({ student_id: studentId, kind: 'penalty', subject: 'total', delta: -bal, note: `${source}反噬：扣除全部积分` });
      msg = '扣除全部积分';
    } else msg = '扣除全部积分（当前为 0）';
  } else if (roll < 0.7) {
    // 中度：接下来 2 天积分倍率 0.5
    addTempBuff(studentId, todayStr(), 'multiplier', 0.5, 2, source);
    msg = '接下来 2 天积分获取倍率变为 0.5 倍';
  } else if (roll < 0.9) {
    // 轻中度：扣除当前积分的 1/4
    const cut = Math.floor(bal / 4);
    if (cut > 0) ctx.addLedger({ student_id: studentId, kind: 'penalty', subject: 'total', delta: -cut, note: `${source}反噬：扣除当前积分的 1/4` });
    msg = `扣除当前积分的 1/4（${cut} 分）`;
  } else {
    // 轻度：随机失去一件物品
    const rows = db.prepare('SELECT * FROM user_props WHERE student_id=$1 AND qty>0').all(studentId);
    if (rows.length) {
      const r = rows[Math.floor(Math.random() * rows.length)];
      const it = byId(r.item_id);
      db.prepare('UPDATE user_props SET qty=qty-1 WHERE id=$1').run(r);
      db.prepare('DELETE FROM user_props WHERE id=$1 AND qty<=0').run(r);
      msg = `随机失去一件物品：${it ? it.name : '未知物品'}`;
    } else msg = '随机失去一件物品（没有物品可失去）';
  }
  db.prepare(`INSERT INTO buffs(student_id,date,kind,value,source,meta,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)`)
    .run(studentId, todayStr(), 'wish_penalty', 0, source, JSON.stringify({ msg }), now());
  return msg;
}

module.exports = { drawLottery, recordDraw, consumeProp, addProp, setPropState, addTempBuff, addPermanentBuff, expireBuffs, attack, quietTransfer, applyWishPenalty, handleQuiet, propRow, byId };
