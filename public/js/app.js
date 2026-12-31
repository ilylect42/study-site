/* 星光学习站 - 前端单页应用（原生 JS，无构建） */
(() => {
'use strict';

/* ---------------- 基础工具 ---------------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = {
  user: null, site: {}, students: [], view: null,
  subjects: ['语文', '数学', '英语', '物理', '化学', '生物'],
  collectSubjects: ['语文', '数学', '物理', '化学', '生物'],
  date: todayStr(), pending: 0,
};

function todayStr() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}
function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function isAdmin() { return state.user && state.user.role === 'admin'; }
function isEditor() { return state.user && state.user.role !== 'guest' && (state.user.role === 'admin' || state.user.can_edit); }
function isGuest() { return !state.user || state.user.role === 'guest'; }

function toast(msg, type = 'info') {
  const root = $('#toast-root');
  const el = h(`<div class="toast ${type}">${esc(msg)}</div>`);
  root.appendChild(el);
  setTimeout(() => el.classList.add('show'), 10);
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 300); }, 2600);
}

const _api = api;
async function api(path, opts = {}) {
  const method = (opts.method || 'GET').toUpperCase();
  const track = method !== 'GET';
  if (track) state.pending = (state.pending || 0) + 1;
  try { return await _realApi(path, opts); }
  finally {
    if (track) {
      state.pending = Math.max(0, (state.pending || 1) - 1);
      if (state.pending === 0 && state.onBusyDone) state.onBusyDone();
    }
  }
}
async function _realApi(path, opts = {}) {
  const method = (opts.method || 'GET').toUpperCase();
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (state.token) headers.Authorization = 'Bearer ' + state.token;
  const res = await fetch('/api' + path, {
    method: opts.method || 'GET', headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    credentials: 'include'
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { if (typeof window !== 'undefined') window.__lastErr = `${method} ${path} ${res.status} ${data.error || ''}`; throw new Error(data.error || `请求失败 (${res.status})`); }
  return data;
}

/* 弹窗 */
async function ensureIdle() {
  let n = 0;
  while (state.pending > 0 && n++ < 40) await new Promise(r => setTimeout(r, 60));
  await new Promise(r => setTimeout(r, 30));
}
function openModal(title, bodyHtml, { width = 560, onMount, actions = [] } = {}) {
  const root = $('#modal-root');
  const wrap = h(`<div class="modal-mask"><div class="modal" style="max-width:${width}px">
    <div class="modal-head"><h3>${esc(title)}</h3><button class="icon-btn modal-close">✕</button></div>
    <div class="modal-body">${bodyHtml}</div>
    <div class="modal-foot"></div>
  </div></div>`);
  root.appendChild(wrap);
  const close = () => wrap.remove();
  const closeAndSync = async () => { close(); await ensureIdle(); const rt = parseRoute(); renderView(rt.path, rt.query); };
  $('.modal-close', wrap).onclick = closeAndSync;
  wrap.addEventListener('mousedown', e => { if (e.target === wrap) close(); });
  const foot = $('.modal-foot', wrap);
  wrap.addEventListener('click', (e) => { const b = e.target.closest('.modal-foot .btn'); if (b && !b.dataset.act) { setTimeout(() => { if (!wrap.isConnected) { const rt = parseRoute(); if (!rt.path.includes('/tasks')) renderView(rt.path, rt.query); } }, 400); } });
  actions.forEach(a => {
    const b = h(`<button class="btn ${a.cls || ''}">${esc(a.label)}</button>`);
    b.onclick = async () => {
      try {
        const r = await a.onClick?.(wrap);
        if (r !== false) {
          close();
          const rt = parseRoute();
          if (!rt.path.split('/')[1] || true) renderView(rt.path, rt.query);
        }
      } catch (e) { window.__lastErr = 'modal:' + e.message; toast(e.message, 'error'); }
    };
    foot.appendChild(b);
  });
  onMount && onMount(wrap, close);
  return { el: wrap, close };
}

/* 图片查看器 */
function lightbox(src) {
  const root = $('#modal-root');
  const w = h(`<div class="lightbox"><img src="${esc(src)}" alt=""><button class="icon-btn lightbox-close">✕</button></div>`);
  root.appendChild(w);
  const close = () => w.remove();
  w.addEventListener('click', close);
  return close;
}
// 全局：点击图片放大
document.addEventListener('click', (e) => {
  const img = e.target.closest('img.zoomable');
  if (img) { lightbox(img.src); }
  const vid = e.target.closest('.media-video');
  if (vid && vid.requestFullscreen) { vid.requestFullscreen().catch(() => {}); }
});

/* 简单 Markdown 渲染（先按行解析，图片/视频/音频自动适配） */
function mdToHtml(text) {
  if (!text) return '';
  if (/<[a-z][\s\S]*<\/[a-z]+>/i.test(text)) return sanitizeHtml(text);
  const lines = String(text).replace(/\r/g, '').split('\n');
  let html = '';
  let inUl = false, inOl = false, inCode = false, codeBuf = [], inTable = false, tableRows = [];
  const flushList = () => { if (inUl) { html += '</ul>'; inUl = false; } if (inOl) { html += '</ol>'; inOl = false; } };
  const flushTable = () => {
    if (!inTable) return;
    const rows = tableRows;
    if (rows.length >= 2) {
      const head = splitTable(rows[0]);
      html += '<table class="md-table"><thead><tr>' + head.map(c => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>';
      for (let i = 2; i < rows.length; i++) html += '<tr>' + splitTable(rows[i]).map(c => `<td>${inline(c)}</td>`).join('') + '</tr>';
      html += '</tbody></table>';
    }
    tableRows = []; inTable = false;
  };
  for (const line of lines) {
    if (/^```/.test(line)) {
      if (inCode) { html += `<pre class="code"><code>${esc(codeBuf.join('\n'))}</code></pre>`; codeBuf = []; inCode = false; }
      else { flushList(); flushTable(); inCode = true; }
      continue;
    }
    if (inCode) { codeBuf.push(line); continue; }
    if (/^\|.*\|$/.test(line.trim())) { flushList(); inTable = true; tableRows.push(line.trim()); continue; }
    else flushTable();
    if (/^\s*$/.test(line)) { flushList(); continue; }
    let m;
    if ((m = line.match(/^\s*#{1,6}\s+(.*)$/))) { flushList(); const lvl = Math.min(6, m[0].match(/#/g).length); html += `<h${lvl}>${inline(m[1])}</h${lvl}>`; continue; }
    if ((m = line.match(/^\s*>\s?(.*)$/))) { flushList(); html += `<blockquote>${inline(m[1])}</blockquote>`; continue; }
    if ((m = line.match(/^\s*[-*+]\s+(.*)$/))) { if (inOl) { html += '</ol>'; inOl = false; } if (!inUl) { html += '<ul>'; inUl = true; } html += `<li>${inline(m[1])}</li>`; continue; }
    if ((m = line.match(/^\s*\d+[.、]\s+(.*)$/))) { if (inUl) { html += '</ul>'; inUl = false; } if (!inOl) { html += '<ol>'; inOl = true; } html += `<li>${inline(m[1])}</li>`; continue; }
    html += `<p>${inline(line)}</p>`;
  }
  if (inCode) html += `<pre class="code"><code>${esc(codeBuf.join('\n'))}</code></pre>`;
  flushList(); flushTable();
  return sanitizeHtml(html);
}
function splitTable(line) {
  return line.replace(/^\||\|$/g, '').split('|').map(s => s.trim());
}
function inline(s) {
  let x = esc(s);
  x = x.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (m, alt, url) => mediaTag(url, alt, 'img', ''));
  x = x.replace(/\[(视频|video|video:[^\]]*)\]\(([^)]+)\)/gi, (m, a, url) => mediaTag(url, a, 'video', ''));
  x = x.replace(/\[(音频|audio)[^\]]*\]\(([^)]+)\)/gi, (m, a, url) => mediaTag(url, a, 'audio', ''));
  x = x.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  x = x.replace(/\[([^\]]+)\]\((\/[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  x = x.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  x = x.replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
  return x;
}
function mediaTag(url, alt, kind, extra = '') {
  const u = esc(url);
  if (kind === 'video') return `<video class="media-video" controls preload="metadata" ${extra}><source src="${u}"></video>`;
  if (kind === 'audio') return `<audio controls preload="metadata" style="width:100%"><source src="${u}"></audio>`;
  return `<img src="${u}" alt="${esc(alt || '')}" class="zoomable" loading="lazy" ${extra}>`;
}
function sanitizeHtml(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  // 移除脚本/危险属性
  $$('script, iframe, object, embed, form', tpl.content).forEach(n => n.remove());
  $$('*', tpl.content).forEach(el => {
    [...el.attributes].forEach(a => {
      if (/^on/i.test(a.name) || /javascript:/i.test(a.value)) el.removeAttribute(a.name);
    });
  });
  $$('img', tpl.content).forEach(img => { img.classList.add('zoomable'); img.loading = 'lazy'; });
  return tpl.innerHTML;
}

/* ---------------- 路由 ---------------- */
function parseRoute() {
  const hash = location.hash.replace(/^#/, '') || '/dashboard';
  const [path, qs] = hash.split('?');
  return { path, query: Object.fromEntries(new URLSearchParams(qs || '')) };
}
function navigate(path, query) {
  const qs = query ? '?' + new URLSearchParams(query).toString() : '';
  location.hash = path + qs;
}

/* ---------------- 主题与背景 ---------------- */
function applySite() {
  const site = state.site || {};
  document.documentElement.dataset.theme = site.theme || 'dark';
  document.title = `${site.name || '星光学习站'} · ${site.slogan || ''}`;
  const body = document.body;
  body.dataset.bg = site.background || 'aurora';
  if (site.custom_bg) body.style.backgroundImage = `url("${site.custom_bg}")`;
  else body.style.backgroundImage = '';
}

async function loadSite() {
  try {
    const r = await api('/settings');
    state.site = r.site || {};
  } catch (e) { /* ignore */ }
  applySite();
}

/* ---------------- 登录 ---------------- */
function renderLogin() {
  const app = $('#app');
  app.innerHTML = `
  <div class="login-page">
    <div class="login-card">
      <div class="login-logo">✨</div>
      <h1>${esc(state.site.name || '星光学习站')}</h1>
      <p class="login-sub">${esc(state.site.slogan || '高一上学期期末冲刺 · 每一分努力都算数')}</p>
      <form id="login-form" class="login-form">
        <div class="field"><label>账号</label><input id="login-username" autocomplete="username" placeholder="学科名称 / 管理员账号" required></div>
        <div class="field"><label>密码</label><input id="login-password" type="password" autocomplete="current-password" placeholder="请输入密码" required></div>
        <button class="btn primary big" type="submit">登 录</button>
      </form>
      <button class="btn ghost big" id="guest-login">以游客身份浏览</button>
      <div class="login-tips">
        <p>该网站由ilyparadise个人制作，最终解释权归ilyparadise所有。</p>
        <p class="tiny">习题库部分内容版权归三河市一衡高级中学所有</p>
      </div>
      <div class="login-accounts tiny">支持账号：语文 / 数学 / 英语 / 物理 / 化学 / 生物 / ilyparadise</div>
    </div>
  </div>`;
  $('#login-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api('/auth/login', { method: 'POST', body: { username: $('#login-username').value.trim(), password: $('#login-password').value } });
      state.token = r.token; state.user = r.user;
      localStorage.setItem('study_token', r.token);
      await enterApp();
    } catch (err) { toast(err.message, 'error'); }
  };
  $('#guest-login').onclick = async () => {
    try {
      const r = await api('/auth/guest', { method: 'POST' });
      state.token = r.token; state.user = r.user;
      localStorage.setItem('study_token', r.token);
      await enterApp();
    } catch (err) { toast(err.message, 'error'); }
  };
}

/* ---------------- 主框架 ---------------- */
const NAV = [
  { id: 'dashboard', label: '首页', icon: '🏠' },
  { id: 'tasks', label: '每日任务', icon: '📅' },
  { id: 'shop', label: '积分商城', icon: '🛒' },
  { id: 'knowledge', label: '知识库', icon: '📚' },
  { id: 'exercises', label: '习题库', icon: '📝' },
  { id: 'lottery', label: '灵异抽奖', icon: '🎲' },
  { id: 'ranking', label: '排行榜', icon: '🏆' },
  { id: 'me', label: '个人中心', icon: '👤' },
  { id: 'analysis', label: '自动排版', icon: '📊' },
  { id: 'undo', label: '撤回记录', icon: '↩️', roles: ['admin', 'subject'] },
  { id: 'settings', label: '设置', icon: '⚙️', roles: ['admin'] }
];

function shell() {
  const app = $('#app');
  const site = state.site;
  const user = state.user || {};
  const roleTxt = user.role === 'admin' ? '管理员' : user.role === 'guest' ? '游客' : `${user.subject || ''}老师`;
  const nav = NAV.filter(n => !n.roles || n.roles.includes(user.role) || (user.role === 'subject' && n.roles.includes('subject')));
  app.innerHTML = `
  <div class="layout">
    <aside class="sidebar">
      <div class="brand"><span class="brand-logo">✨</span><div><div class="brand-name">${esc(site.name || '星光学习站')}</div><div class="brand-class">${esc(site.class_name || '')}</div></div></div>
      <nav class="nav">${nav.map(n => `<a class="nav-item" data-nav="${n.id}" href="#/${n.id}"><span class="nav-icon">${n.icon}</span><span>${n.label}</span></a>`).join('')}</nav>
      <div class="sidebar-foot">
        <div class="user-chip"><span class="avatar">${esc((user.display_name || '?').slice(0, 1))}</span>
          <div><div class="user-name">${esc(user.display_name || '')}</div><div class="user-role">${esc(roleTxt)}</div></div></div>
        <button class="btn ghost small" id="logout-btn">退出登录</button>
      </div>
    </aside>
    <div class="main-wrap">
      <header class="topbar">
        <button class="icon-btn" id="menu-btn">☰</button>
        <div class="topbar-title" id="topbar-title"></div>
        <div class="topbar-right">
          <span class="today-chip">${todayStr()}</span>
          <button class="icon-btn" id="theme-btn" title="切换主题">🌓</button>
        </div>
      </header>
      <main class="main" id="view"></main>
    </div>
  </div>`;
  $('#logout-btn').onclick = async () => { try { await api('/auth/logout', { method: 'POST' }); } catch {} state.user = null; state.token = null; localStorage.removeItem('study_token'); navigate('/login'); render(); };
  $('#theme-btn').onclick = async () => {
    const cur = state.site.theme === 'dark' ? 'light' : 'dark';
    state.site.theme = cur; applySite();
    if (isAdmin()) { try { await api('/settings', { method: 'PUT', body: { theme: cur } }); } catch (e) { toast(e.message, 'error'); } }
    else toast('主题已切换（仅本机生效）');
  };
  $('#menu-btn').onclick = () => $('.sidebar').classList.toggle('open');
  $$('.nav-item').forEach(a => a.onclick = () => $('.sidebar').classList.remove('open'));
}

let renderSeq = 0;
const currentSeq = () => renderSeq;

const VIEWS = {};
const dataCache = new Map();
const CACHE_TTL = 30000;
function cacheGet(key) {
  const c = dataCache.get(key);
  if (c && c.exp > Date.now()) return c.data;
  return null;
}
function cacheSet(key, data) {
  dataCache.set(key, { exp: Date.now() + CACHE_TTL, data, at: Date.now() });
  if (dataCache.size > 40) { const first = dataCache.keys().next().value; dataCache.delete(first); }
  return data;
}
/* 带缓存的请求：命中缓存则先返回旧数据，并在后台刷新（SWR） */
function fetchJson(key, url) {
  const hit = cacheGet(key);
  if (hit) {
    const p = { value: hit };
    return { then(onFulfilled, onRejected) { return Promise.resolve(hit).then(onFulfilled, onRejected); },
             catch(f) { return Promise.resolve(hit).catch(f); },
             finally(f) { return Promise.resolve(hit).finally(f); },
             hit: true };
  }
  return api(url).then(d => { cacheSet(key, d); return d; });
}
function invalidation() { dataCache.clear(); }
/* 由 state.pending 追踪异步写入完成后自动清缓存 */
state.onBusyDone = () => { dataCache.clear(); };
/* 让"切换板块"立即生效：保留旧视图内容，加载完成后替换，避免白屏 */
function renderView(path, query) {
  const name = path.replace(/^\//, '').split('/')[0] || 'dashboard';
  const fn = VIEWS[name] || VIEWS.dashboard;
  const active = $('.nav-item.active'); if (active) active.classList.remove('active');
  const link = $(`.nav-item[data-nav="${name}"]`); if (link) link.classList.add('active');
  const titleMap = { dashboard: '首页', tasks: '每日任务', shop: '积分商城', knowledge: '知识库', exercises: '习题库', lottery: '灵异抽奖', ranking: '排行榜', me: '个人中心', analysis: '自动排版器', undo: '撤回记录', settings: '系统设置' };
  $('#topbar-title').textContent = titleMap[name] || '';
  const view = $('#view');
  if (!view.innerHTML.trim()) view.innerHTML = '<div class="loading">加载中…</div>';
  const seq = ++renderSeq;
  try { fn(view, query, path, seq); } catch (e) { view.innerHTML = `<div class="empty">出错了：${esc(e.message)}</div>`; }
}
function render() {
  const { path, query } = parseRoute();
  if (path === '/login' || !state.user) { if (path !== '/login' && !state.user) { renderLogin(); return; } }
  if (!state.user) { renderLogin(); return; }
  if (!state.shellReady || !$('.layout')) { state.shellReady = true; shell(); }
  // 立刻更新导航高亮与标题，不等待接口
  const name = path.replace(/^\//, '').split('/')[0] || 'dashboard';
  const active = $('.nav-item.active'); if (active) active.classList.remove('active');
  const link = $(`.nav-item[data-nav="${name}"]`); if (link) link.classList.add('active');
  if (!state.students.length) loadStudents().then(() => renderView(path, query)).catch(() => renderView(path, query));
  else renderView(path, query);
  state.students = state.students || [];
}

async function loadStudents() {
  const r = await api('/students');
  state.students = r.students;
  state.className = r.class_name;
}

/* ---------------- 视图：首页 ---------------- */
VIEWS.dashboard = async (view, query, _p, seq) => {
  const date = state.date;
  let d = cacheGet('dash:' + date + ':0');
  if (!d) d = await fetchJson('dash:' + date + ':0', `/tasks/bundle?date=${date}`);
  if (seq !== undefined && seq !== currentSeq()) return;
  const comp = { students: d.students, tasks: d.tasks, closed: d.closed };
  const lb = d.rank ? d.rank : null;
  const rankRows = lb || (d.students || []).slice().sort((a, b) => (b.score || 0) - (a.score || 0)).map((x, i) => ({ rank: i + 1, name: x.name, value: x.score || 0 }));
  const totalDone = comp.students.reduce((a, s) => a + s.done_count, 0);
  view.innerHTML = `
  <div class="hero">
    <div>
      <h2>${esc(state.site.slogan || '高一上学期期末冲刺')}</h2>
      <p class="muted">${esc(state.site.class_name || '')} · 今天是 ${date}，一起把今天的 6 个任务拿下！</p>
    </div>
    <div class="hero-stats">
      <div class="stat"><b>${totalDone}</b><span>今日完成人次</span></div>
      <div class="stat"><b>${comp.students.length}</b><span>参与同学</span></div>
      <div class="stat"><b>${comp.students.length ? Math.round(totalDone / (comp.students.length * 6) * 100) : 0}%</b><span>今日完成率</span></div>
    </div>
  </div>
  <div class="grid-2">
    <section class="card">
      <div class="card-head"><h3>今日任务速览</h3><a class="link" href="#/tasks">去勾选 →</a></div>
      <div class="task-list">${state.subjects.map(s => {
        const t = comp.tasks.find(x => x.subject === s); const done = comp.students.filter(x => x.done.includes(s)).length;
        return `<div class="task-line"><span class="sub-badge sub-${subColor(s)}">${s}</span><div class="task-title">${t ? esc(t.title) : '<span class="muted">未发布任务</span>'}</div><div class="task-count">${done}/${comp.students.length}</div></div>`;
      }).join('')}</div>
    </section>
    <section class="card">
      <div class="card-head"><h3>积分排行榜（总积分）</h3><a class="link" href="#/ranking">查看全部 →</a></div>
      <div class="rank-list">${rankRows.slice(0, 5).map(r => `<div class="rank-line"><span class="rank-no rank-${r.rank}">${r.rank}</span><span class="rank-name">${esc(r.name)}</span><span class="rank-val">${r.value} 分</span></div>`).join('') || '<div class="empty">暂无数据</div>'}</div>
      <div class="card-head" style="margin-top:18px"><h3>今日完成排行</h3></div>
      <div class="rank-list">${comp.students.slice(0, 5).map((s, i) => `<div class="rank-line"><span class="rank-no rank-${i + 1}">${i + 1}</span><span class="rank-name">${esc(s.name)}</span><span class="rank-val">${s.done_count}/6 科</span></div>`).join('')}</div>
    </section>
  </div>
  <div class="grid-2">
    <a class="feature-card" href="#/tasks"><span class="fc-icon">📅</span><div><b>每日任务</b><p>六科任务发布、同学勾选、结束当日与补录</p></div></a>
    <a class="feature-card" href="#/shop"><span class="fc-icon">🛒</span><div><b>积分商城</b><p>六科积分 + 总积分，随时兑换奖品</p></div></a>
    <a class="feature-card" href="#/knowledge"><span class="fc-icon">📚</span><div><b>知识库</b><p>必修一知识点 + 题型做题模板</p></div></a>
    <a class="feature-card" href="#/lottery"><span class="fc-icon">🎲</span><div><b>灵异抽奖</b><p>50 积分一次，厉鬼、道具与拼图</p></div></a>
  </div>`;
};

function subColor(s) { return { 语文: 'cn', 数学: 'math', 英语: 'en', 物理: 'phy', 化学: 'chem', 生物: 'bio' }[s] || 'cn'; }

/* ---------------- 视图：每日任务 ---------------- */
VIEWS.tasks = async (view, query, _path, seq) => {
  const date = query.date || state.date;
  state.date = date;
  let comp, analysis;
  const cached = cacheGet('tasks:' + date);
  if (cached) { comp = cached.comp; analysis = cached.analysis; }
  else {
    const b = await fetchJson('tasks:' + date, `/tasks/bundle?date=${date}`);
    comp = { date: b.date, subjects: b.subjects, students: b.students, closed: b.closed, tasks: b.tasks };
    analysis = b.analysis;
  }
  if (seq !== undefined && seq !== currentSeq()) return;
  const closed = comp.closed;
  const students = comp.students;
  view.innerHTML = `
  <div class="toolbar">
    <div class="date-nav">
      <button class="btn ghost small" id="prev-day">◀ 前一天</button>
      <input type="date" id="date-picker" value="${date}">
      <button class="btn ghost small" id="next-day">后一天 ▶</button>
      <button class="btn ghost small" id="today-btn">今天</button>
    </div>
    <div class="toolbar-right">
      ${closed ? `<span class="pill warn">🔒 已结束（${esc(closed.closed_by)} 于 ${esc((closed.closed_at || '').slice(0, 19).replace('T', ' '))}）</span>` : ''}
      ${isEditor() && !closed ? `<button class="btn primary" id="close-day">结束当日学习</button>` : ''}
      ${isAdmin() && closed ? `<button class="btn warn" id="reopen-day">解除锁定（管理员）</button>` : ''}
      ${isEditor() ? `<button class="btn ghost" id="new-task-btn">＋ 发布/修改任务</button>` : ''}
      ${isAdmin() ? `<button class="btn ghost" id="supplement-btn">补录</button>` : ''}
    </div>
  </div>
  ${closed ? `<div class="callout warn">🔒 本日已完成「结束当日」：名单与完成情况已固定，${isAdmin() ? '管理员可通过「补录」调整，' : '如需补录请找管理员，'}防止刷积分的重复加分已自动拦截。</div>` : ''}
  <div class="card">
    <div class="card-head"><h3>${date} 每日任务完成表</h3><span class="muted">点击同学的单元格可勾选/取消（每科 1 积分，全科完成者当日额外 +1 分）</span></div>
    <div class="table-wrap">
    <table class="table task-table">
      <thead><tr><th>同学</th>${state.subjects.map(s => {
        const t = comp.tasks.find(x => x.subject === s);
        return `<th><div class="sub-th"><span class="sub-badge sub-${subColor(s)}">${s}</span></div><div class="task-th" title="${esc(t ? t.title : '')}">${t ? esc(t.title) : '<span class="muted">未发布</span>'}</div></th>`;
      }).join('')}<th>完成数</th><th>得分</th></tr></thead>
      <tbody>
      ${students.map(s => `<tr data-sid="${s.id}">
        <td class="stu-cell"><a href="#/me?student=${s.id}">${esc(s.name)}</a></td>
        ${state.subjects.map(sub => {
          const done = s.done.includes(sub);
          const disabled = (closed && !isAdmin()) || !isEditor();
          return `<td class="chk-cell"><button class="chk ${done ? 'on' : ''}" data-sub="${sub}" ${disabled ? 'disabled' : ''}>${done ? '✓' : ''}</button></td>`;
        }).join('')}
        <td><b>${s.done_count}</b>/6</td>
        <td class="score-cell">${s.score}${s.bonus ? ` <span class="pill">+${s.bonus.amount}奖励</span>` : ''}</td>
      </tr>`).join('')}
      </tbody>
    </table>
    </div>
  </div>
  <div class="card">
    <div class="card-head"><h3>日分析（表格）</h3><span class="muted">${date}</span></div>
    <div class="grid-2">
      <div>
        <h4 class="sub-title">各学科完成率</h4>
        <table class="table"><thead><tr><th>学科</th><th>完成</th><th>完成率</th></tr></thead>
        <tbody>${analysis.perSubject.map(p => `<tr><td><span class="sub-badge sub-${subColor(p.subject)}">${p.subject}</span></td><td>${p.done}/${p.total}</td><td><div class="bar"><i style="width:${p.rate}%"></i></div>${p.rate}%</td></tr>`).join('')}</tbody></table>
      </div>
      <div>
        <h4 class="sub-title">同学完成情况</h4>
        <table class="table"><thead><tr><th>姓名</th>${state.subjects.map(s => `<th>${s}</th>`).join('')}<th>完成率</th></tr></thead>
        <tbody>${analysis.table.map(r => `<tr><td>${esc(r.name)}</td>${state.subjects.map(s => `<td class="${r.subjects[s] ? 'ok' : 'no'}">${r.subjects[s] ? '✓' : '–'}</td>`).join('')}<td>${r.rate}%</td></tr>`).join('')}</tbody></table>
      </div>
    </div>
  </div>`;

  $('#prev-day').onclick = () => navigate('/tasks', { date: addDays(date, -1) });
  $('#next-day').onclick = () => navigate('/tasks', { date: addDays(date, 1) });
  $('#today-btn').onclick = () => navigate('/tasks', { date: todayStr() });
  $('#date-picker').onchange = (e) => navigate('/tasks', { date: e.target.value });
  $('#new-task-btn') && ($('#new-task-btn').onclick = () => taskModal(date, comp.tasks));
  $('#close-day') && ($('#close-day').onclick = closeDay);
  $('#reopen-day') && ($('#reopen-day').onclick = reopenDay);
  $('#supplement-btn') && ($('#supplement-btn').onclick = () => supplementModal(date, comp.tasks));

  $$('.chk-cell .chk').forEach(btn => {
    btn.onclick = async () => {
      const tr = btn.closest('tr'); const sid = tr.dataset.sid; const sub = btn.dataset.sub;
      const done = !btn.classList.contains('on');
      btn.disabled = true;
      try {
        await api('/completions', { method: 'POST', body: { date, student_id: Number(sid), subject: sub, done } });
        dataCache.delete('tasks:' + date);
        renderView('/tasks', { date });
      } catch (e) { toast(e.message, 'error'); btn.disabled = false; }
    };
  });
};

function taskModal(date, tasks) {
  const rows = state.subjects.map(s => {
    const t = tasks.find(x => x.subject === s);
    return `<div class="field"><label><span class="sub-badge sub-${subColor(s)}">${s}</span> 任务</label>
      <div class="row"><input class="task-input" data-sub="${s}" value="${esc(t ? t.title : '')}" placeholder="例如：必修一 1.1 课后练习" style="flex:1">${t ? `<button class="btn ghost small task-del" data-id="${t.id}">删除</button>` : ''}</div></div>`;
  }).join('');
  const modal = openModal(`发布 / 修改 ${date} 的任务`, rows, {
    width: 620,
    actions: [{ label: '保存', cls: 'primary', onClick: async (wrap) => {
      for (const inp of $$('.task-input', wrap)) {
        const sub = inp.dataset.sub; const title = inp.value.trim();
        if (title) await api('/tasks', { method: 'POST', body: { date, subject: sub, title } });
      }
      toast('任务已保存');
      renderView('/tasks', { date });
    } }]
  });
  $$('.task-del', modal.el).forEach(b => b.onclick = async () => {
    if (!confirm('确定删除该任务？删除后该科当日完成记录会被清除')) return;
    try { await api('/tasks/' + b.dataset.id, { method: 'DELETE' }); toast('已删除'); modal.close(); renderView('/tasks', { date }); }
    catch (e) { toast(e.message, 'error'); }
  });
}

function closeDay() {
  openModal('结束当日学习', `<p>结束 <b>${state.date}</b> 后，当日名单与完成情况将被固定，老师无法再修改；当日完成最多（最多 6 科）的同学将额外获得 <b>1 积分</b>。管理员仍可通过「补录」调整。</p>
    <p class="muted">是否确认结束当日？</p>`, {
    actions: [
      { label: '取消' },
      { label: '确认结束当日', cls: 'primary', onClick: async () => {
        try {
          const r = await api('/tasks/day/close', { method: 'POST', body: { date: state.date } });
          toast(r.winners?.length ? `当日已结束，额外奖励已发放给 ${r.winners.length} 位同学` : '当日已结束', 'success');
          renderView('/tasks', { date: state.date });
        } catch (e) { toast(e.message, 'error'); }
      } }
    ]
  });
}
function reopenDay() {
  if (!confirm('解除锁定后，当日将重新开放给老师修改，确定吗？')) return;
  api('/tasks/day/reopen', { method: 'POST', body: { date: state.date } }).then(() => { toast('已解除锁定'); renderView('/tasks', { date: state.date }); }).catch(e => toast(e.message, 'error'));
}

/* 补录弹窗：从历史/今日补录未完成的任务 */
async function supplementModal(date, tasks) {
  const data = await api(`/completions?date=${date}`);
  const html = `
    <input id="supp-date" type="date" value="${date}" style="margin-bottom:10px">
    <p class="muted">选择日期与同学，勾选要补录完成的学科（仅管理员可用，重复补录不会重复加分）。</p>
    <div id="supp-body">加载中…</div>`;
  const modal = openModal('补录完成情况', html, { width: 680, actions: [{ label: '关闭' }] });
  const load = async (d) => {
    const c = await api(`/completions?date=${d}`);
    const body = $('#supp-body', modal.el);
    body.innerHTML = c.students.map(s => `<div class="supp-row"><b>${esc(s.name)}</b>
      ${state.subjects.map(sub => `<label class="supp-chk"><input type="checkbox" data-sid="${s.id}" data-sub="${sub}" ${s.done.includes(sub) ? 'checked disabled' : ''}><span class="sub-badge sub-${subColor(sub)}">${sub}</span>${s.done.includes(sub) ? '已完成' : ''}</label>`).join('')}
      </div>`).join('');
    $$('#supp-body input[type=checkbox]', modal.el).forEach(cb => cb.onchange = async () => {
      if (!cb.checked) return;
      cb.disabled = true;
      try {
        await api('/completions', { method: 'POST', body: { date: $('#supp-date', modal.el).value, student_id: Number(cb.dataset.sid), subject: cb.dataset.sub, done: true } });
        toast('已补录');
      } catch (e) { toast(e.message, 'error'); cb.checked = false; cb.disabled = false; }
    });
  };
  load(date);
  $('#supp-date', modal.el).onchange = (e) => load(e.target.value);
}

/* ---------------- 视图：积分商城 ---------------- */
VIEWS.shop = async (view, query, _p, seq) => {
  await ensureIdle();
  const kind = query.kind || 'total';
  const kinds = [...state.subjects, 'total'];
  let bundle = cacheGet('shop');
  if (!bundle) bundle = await fetchJson('shop', '/shop/bundle');
  if (seq !== undefined && seq !== currentSeq()) return;
  const items = bundle.items.filter(i => i.kind === kind);
  const purchases = bundle.purchases;
  view.innerHTML = `
  <div class="toolbar">
    <div class="tabs">${kinds.map(k => `<button class="tab ${k === kind ? 'active' : ''}" data-kind="${k}">${k === 'total' ? '总积分' : k + '积分'}</button>`).join('')}</div>
    ${isEditor() ? `<button class="btn primary" id="add-item">＋ 新增兑换物</button>` : ''}
  </div>
  <div class="shop-grid">
    ${items.map(it => {
      const stockTxt = it.stock === null ? '不限量' : `库存 ${it.stock}`;
      return `<div class="shop-item card">
        <div class="shop-item-head"><h4>${esc(it.name)}</h4>${it.requires_use ? '<span class="pill">需手动使用</span>' : ''}</div>
        <p class="muted small">${esc(it.description || '')}</p>
        <div class="shop-item-foot"><span class="price">${it.price} <i>积分</i></span><span class="muted small">${stockTxt}</span></div>
        <div class="shop-item-actions">
          ${isEditor() ? `<button class="btn ghost small edit-item" data-id="${it.id}">编辑</button><button class="btn ghost small del-item" data-id="${it.id}">删除</button>` : ''}
          ${isEditor() ? `<button class="btn primary small buy-item" data-id="${it.id}" ${it.stock !== null && it.stock <= 0 ? 'disabled' : ''}>购买</button>` : `<span class="muted small">仅老师/管理员可操作</span>`}
        </div>
      </div>`;
    }).join('') || '<div class="empty">该积分商城还没有兑换物</div>'}
  </div>
  <div class="card">
    <div class="card-head"><h3>最近兑换记录</h3><span class="muted">共 ${purchases.length} 条</span></div>
    <div class="table-wrap"><table class="table">
      <thead><tr><th>时间</th><th>同学</th><th>物品</th><th>积分</th><th>状态</th>${isAdmin() ? '<th>操作</th>' : ''}</tr></thead>
      <tbody>${purchases.slice(0, 40).map(p => `<tr><td>${esc((p.ts || '').slice(0, 16).replace('T', ' '))}</td><td>${esc(p.student_name)}</td><td>${esc(p.item_name)}</td><td>${p.price}</td>
        <td>${p.item_kind === 'total' ? '总积分' : p.item_kind}</td><td>${p.used ? '✅ 已使用' : '⏳ 未使用'}</td>
        ${isAdmin() ? `<td>${p.used ? `<button class="btn ghost small unuse-p" data-id="${p.id}">标记未用</button>` : `<button class="btn small use-p" data-id="${p.id}">标记已用</button>`}</td>` : ''}</tr>`).join('') || '<tr><td colspan="7" class="empty">暂无记录</td></tr>'}</tbody>
    </table></div>
  </div>`;
  $$('.tab', view).forEach(t => t.onclick = () => navigate('/shop', { kind: t.dataset.kind }));
  $('#add-item') && ($('#add-item').onclick = () => itemModal(null, kind));
  $$('.edit-item', view).forEach(b => b.onclick = () => itemModal(shop.items.find(i => i.id == b.dataset.id), kind));
  $$('.del-item', view).forEach(b => b.onclick = async () => {
    if (!confirm('确定删除该兑换物？')) return;
    try { await api('/shop/items/' + b.dataset.id, { method: 'DELETE' }); invalidation(); toast('已删除'); renderView('/shop', { kind }); } catch (e) { toast(e.message, 'error'); }
  });
  $$('.buy-item', view).forEach(b => b.onclick = () => buyModal(shop.items.find(i => i.id == b.dataset.id)));
  $$('.use-p', view).forEach(b => b.onclick = async () => { await api(`/shop/purchases/${b.dataset.id}/use`, { method: 'POST', body: { used: true } }); renderView('/shop', { kind }); });
  $$('.unuse-p', view).forEach(b => b.onclick = async () => { await api(`/shop/purchases/${b.dataset.id}/use`, { method: 'POST', body: { used: false } }); renderView('/shop', { kind }); });
};

function itemModal(item, kind) {
  const isNew = !item;
  const html = `
    <div class="field"><label>积分类型</label><select id="it-kind">${[...state.subjects, 'total'].map(k => `<option value="${k}" ${((item && item.kind) || kind) === k ? 'selected' : ''}>${k === 'total' ? '总积分' : k}</option>`).join('')}</select></div>
    <div class="field"><label>名称</label><input id="it-name" value="${esc(item?.name || '')}"></div>
    <div class="field"><label>描述</label><textarea id="it-desc" rows="2">${esc(item?.description || '')}</textarea></div>
    <div class="row"><div class="field" style="flex:1"><label>价格（积分）</label><input id="it-price" type="number" min="0" value="${item?.price ?? 5}"></div>
    <div class="field" style="flex:1"><label>库存（留空=不限）</label><input id="it-stock" type="number" min="0" value="${item?.stock ?? ''}"></div></div>
    <label class="check"><input id="it-use" type="checkbox" ${item?.requires_use ? 'checked' : ''}> 需要手动使用</label>`;
  openModal(isNew ? '新增兑换物' : '编辑兑换物', html, {
    actions: [{ label: '保存', cls: 'primary', onClick: async (wrap) => {
      const body = { kind: $('#it-kind', wrap).value, name: $('#it-name', wrap).value.trim(), description: $('#it-desc', wrap).value, price: Number($('#it-price', wrap).value), stock: $('#it-stock', wrap).value === '' ? null : Number($('#it-stock', wrap).value), requires_use: $('#it-use', wrap).checked };
      if (!body.name) throw new Error('请填写名称');
      if (isNew) await api('/shop/items', { method: 'POST', body });
      else await api('/shop/items/' + item.id, { method: 'PUT', body });
      toast('已保存'); invalidation(); renderView('/shop', { kind: body.kind });
    } }]
  });
}

function buyModal(item) {
  const html = `<p>物品：<b>${esc(item.name)}</b> · 价格 <b>${item.price}</b> ${item.kind === 'total' ? '总积分' : item.kind + '积分'}</p>
    <div class="field"><label>选择购买的同學（可多选）</label><div class="student-checks">${state.students.map(s => `<label class="check"><input type="checkbox" value="${s.id}"> ${esc(s.name)} <span class="muted small">(总 ${s.balance} / ${item.kind === 'total' ? '' : item.kind + ' ' + (s.subjects[item.kind] || 0)})</span></label>`).join('')}</div></div>
    <div class="field"><label>备注（可选）</label><input id="buy-note" placeholder="如：兑换奖品"></div>`;
  openModal('购买兑换物', html, { width: 520, actions: [{ label: '确认购买', cls: 'primary', onClick: async (wrap) => {
    const ids = $$('.student-checks input:checked', wrap).map(c => Number(c.value));
    if (!ids.length) throw new Error('请至少选择一名同学');
    const r = await api('/shop/buy', { method: 'POST', body: { item_id: item.id, student_ids: ids, note: $('#buy-note', wrap).value } });
    invalidation();
    toast(`购买成功 ${r.done.length} 人${r.failed.length ? `，失败 ${r.failed.length} 人：` + r.failed.map(f => f.name + f.error).join('；') : ''}`, r.failed.length ? 'warn' : 'success');
    renderView('/shop', { kind: item.kind });
  } }] });
}

/* ---------------- 视图：知识库 ---------------- */
VIEWS.knowledge = async (view, query, _p, seq) => {
  const section = query.section || 'knowledge';
  const subject = query.subject || '';
  const key = 'kb:' + section + ':' + subject;
  let r = cacheGet(key);
  if (!r) r = await fetchJson(key, `/knowledge/bundle?section=${section}${subject ? '&subject=' + encodeURIComponent(subject) : ''}`);
  if (seq !== undefined && seq !== currentSeq()) return;
  view.innerHTML = `
  <div class="toolbar">
    <div class="tabs">
      <button class="tab ${section === 'knowledge' ? 'active' : ''}" data-sec="knowledge">📖 考试会考的知识点</button>
      <button class="tab ${section === 'method' ? 'active' : ''}" data-sec="method">🧩 做题模板与技巧</button>
      <button class="tab ${section === 'extra' ? 'active' : ''}" data-sec="extra">📎 补充资料</button>
    </div>
    ${isEditor() ? `<div class="toolbar-right"><button class="btn ghost" id="tool-convert">🔄 内容转换器</button><button class="btn primary" id="add-k">＋ 新增内容</button></div>` : ''}
  </div>
  <div class="subjects-row">${state.collectSubjects.map(s => `<button class="pill-btn ${subject === s ? 'active' : ''}" data-subject="${s}">${s}</button>`).join('')}<button class="pill-btn ${subject === '' ? 'active' : ''}" data-subject="">全部</button></div>
  <div class="toc-layout">
    <div class="card">
      <div class="card-head"><h3>${section === 'knowledge' ? '考试会考的知识点' : section === 'method' ? '做题模板与技巧' : '补充资料'}</h3><span class="muted">${r.items.length} 条</span></div>
      <div class="content-body md">${r.items.map(it => `<details class="knowledge-item" ${r.items.length <= 12 ? 'open' : ''}>
        <summary><span class="ci-title">${esc(it.title)}</span><span class="muted small">${esc(it.subject)}${it.category ? ' · ' + esc(it.category) : ''}</span>
        ${isEditor() ? `<span class="ci-actions"><a class="btn ghost small" data-edit-k="${it.id}" href="javascript:void(0)">编辑</a><a class="btn ghost small" data-del-k="${it.id}" href="javascript:void(0)">删除</a></span>` : ''}</summary>
        <div class="ci-body">${mdToHtml(it.content)}</div>
      </details>`).join('') || '<div class="empty">暂无内容</div>'}</div>
    </div>
  </div>`;
  $$('.tabs .tab', view).forEach(t => t.onclick = () => navigate('/knowledge', { section: t.dataset.sec, subject }));
  $$('.pill-btn', view).forEach(b => b.onclick = () => navigate('/knowledge', { section, subject: b.dataset.subject }));
  $('#add-k') && ($('#add-k').onclick = () => knowledgeModal({ subject: subject || '语文', section }));
  $('#tool-convert') && ($('#tool-convert').onclick = () => converterModal());
  $$('[data-edit-k]', view).forEach(b => b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); knowledgeModal(r.items.find(i => i.id == b.dataset.editK)); });
  $$('[data-del-k]', view).forEach(b => b.onclick = async (e) => {
    e.preventDefault(); e.stopPropagation();
    if (!confirm('确定删除该内容？')) return;
    try { await api('/knowledge/' + b.dataset.delK, { method: 'DELETE' }); invalidation(); toast('已删除'); renderView('/knowledge', { section, subject }); } catch (err) { toast(err.message, 'error'); }
  });
  loadToc();
};

/* 左侧目录（按学科） */
async function loadToc() {}

function knowledgeModal(item, defaults = {}) {
  const isNew = !item;
  const v = item || { section: defaults.section || 'knowledge', subject: defaults.subject || '语文', title: '', category: '', content: '' };
  const html = `
    <div class="row">
      <div class="field" style="flex:1"><label>学科</label><select id="k-subject">${state.collectSubjects.map(s => `<option ${v.subject === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
      <div class="field" style="flex:1"><label>板块</label><select id="k-section"><option value="knowledge" ${v.section === 'knowledge' ? 'selected' : ''}>考试会考的知识点</option><option value="method" ${v.section === 'method' ? 'selected' : ''}>做题模板与技巧</option><option value="extra" ${v.section === 'extra' ? 'selected' : ''}>补充资料</option></select></div>
    </div>
    <div class="field"><label>标题</label><input id="k-title" value="${esc(v.title)}"></div>
    <div class="field"><label>分类/标签（可选）</label><input id="k-category" value="${esc(v.category || '')}" placeholder="如：受力分析 / 计算题模板"></div>
    <div class="field"><label>正文（支持 Markdown 与图片/视频/音频链接）</label>
      <textarea id="k-content" rows="10" class="mono" placeholder="## 标题&#10;1. 要点&#10;![图片](https://...)&#10;[视频](https://...mp4)">${esc(v.content || '')}</textarea></div>
    <div class="row"><button class="btn ghost small" id="k-upload">📎 上传图片/视频插入</button></div>`;
  openModal(isNew ? '新增知识库内容' : '编辑知识库内容', html, { width: 720, actions: [{ label: '保存', cls: 'primary', onClick: async (wrap) => {
    const body = { subject: $('#k-subject', wrap).value, section: $('#k-section', wrap).value, title: $('#k-title', wrap).value.trim(), category: $('#k-category', wrap).value, content: $('#k-content', wrap).value };
    if (!body.title) throw new Error('请填写标题');
    if (isNew) await api('/knowledge', { method: 'POST', body }); else await api('/knowledge/' + item.id, { method: 'PUT', body });
    toast('已保存'); invalidation(); renderView('/knowledge', { section: body.section });
  } }] });
}

/* ---------------- 视图：习题库 ---------------- */
VIEWS.exercises = async (view, query, _p, seq) => {
  const subject = query.subject || '数学';
  const category = query.category || '';
  const book = query.book || '必修一';
  const key = 'ex:' + subject + ':' + book + ':' + category;
  let r = cacheGet(key);
  if (!r) r = await fetchJson(key, `/exercises/bundle?subject=${encodeURIComponent(subject)}&book=${encodeURIComponent(book)}${category ? '&category=' + encodeURIComponent(category) : ''}`);
  if (seq !== undefined && seq !== currentSeq()) return;
  view.innerHTML = `
  <div class="toolbar">
    <div class="tabs">${state.collectSubjects.map(s => `<button class="tab ${s === subject ? 'active' : ''}" data-subject="${s}">${s}</button>`).join('')}</div>
    ${isEditor() ? `<button class="btn primary" id="add-ex">＋ 新增习题</button>` : ''}
  </div>
  <div class="subjects-row">${['必修一', '必修二', '必修三'].map(b => `<button class="pill-btn ${b === book ? 'active' : ''}" data-book="${b}">${b}</button>`).join('')}<span class="muted small">（目前仅内置必修一）</span></div>
  <div class="subjects-row">${['', '考试卷', '限时练', '自助餐', '原创题', '杂题'].map(c => `<button class="pill-btn ${c === category ? 'active' : ''}" data-cat="${c}">${c || '全部'}</button>`).join('')}</div>
  <div class="grid-2">
    ${r.items.map(it => `<div class="card ex-card">
      <div class="card-head"><h4>${esc(it.title)}</h4><span class="pill">${esc(it.category)}</span></div>
      <div class="muted small">${esc(it.subject)} · ${esc(it.book)}${it.time_limit ? ` · 限时 ${it.time_limit} 分钟` : ''}${it.tags ? ` · ${esc(it.tags)}` : ''}</div>
      <div class="md ex-content">${mdToHtml(it.content)}</div>
      <details class="answer"><summary>查看答案/解析</summary><div class="md">${mdToHtml(it.answer)}</div></details>
      ${isEditor() ? `<div class="row"><button class="btn ghost small edit-ex" data-id="${it.id}">编辑</button><button class="btn ghost small del-ex" data-id="${it.id}">删除</button></div>` : ''}
    </div>`).join('') || '<div class="empty">暂无习题</div>'}
  </div>`;
  $$('.tabs .tab', view).forEach(t => t.onclick = () => navigate('/exercises', { subject: t.dataset.subject, book }));
  $$('[data-book]', view).forEach(b => b.onclick = () => navigate('/exercises', { subject, book: b.dataset.book, category }));
  $$('[data-cat]', view).forEach(b => b.onclick = () => navigate('/exercises', { subject, book, category: b.dataset.cat }));
  $('#add-ex') && ($('#add-ex').onclick = () => exerciseModal({ subject, book, category }));
  $$('.edit-ex', view).forEach(b => b.onclick = () => exerciseModal(r.items.find(i => i.id == b.dataset.id)));
  $$('.del-ex', view).forEach(b => b.onclick = async () => {
    if (!confirm('确定删除该习题？')) return;
    try { await api('/exercises/' + b.dataset.id, { method: 'DELETE' }); invalidation(); toast('已删除'); renderView('/exercises', { subject, book, category }); } catch (e) { toast(e.message, 'error'); }
  });
};

function exerciseModal(item, defaults = {}) {
  const isNew = !item;
  const v = item || { subject: defaults.subject || '数学', book: defaults.book || '必修一', category: defaults.category || '考试卷', title: '', tags: '', content: '', answer: '', difficulty: 2, time_limit: 0 };
  const html = `
    <div class="row">
      <div class="field" style="flex:1"><label>学科</label><select id="e-subject">${state.collectSubjects.map(s => `<option ${v.subject === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
      <div class="field" style="flex:1"><label>册别</label><select id="e-book">${['必修一', '必修二', '必修三'].map(b => `<option ${v.book === b ? 'selected' : ''}>${b}</option>`).join('')}</select></div>
      <div class="field" style="flex:1"><label>分类</label><select id="e-category">${['考试卷', '限时练', '自助餐', '原创题', '杂题'].map(c => `<option ${v.category === c ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
    </div>
    <div class="field"><label>标题</label><input id="e-title" value="${esc(v.title)}"></div>
    <div class="row"><div class="field" style="flex:1"><label>限时（分钟，可空）</label><input id="e-time" type="number" value="${v.time_limit || ''}"></div>
    <div class="field" style="flex:1"><label>难度（1-5）</label><input id="e-diff" type="number" min="1" max="5" value="${v.difficulty || 2}"></div></div>
    <div class="field"><label>标签</label><input id="e-tags" value="${esc(v.tags || '')}" placeholder="如：函数 单调性 压轴"></div>
    <div class="field"><label>题目内容</label><textarea id="e-content" rows="8" class="mono">${esc(v.content || '')}</textarea></div>
    <div class="field"><label>答案 / 解析</label><textarea id="e-answer" rows="5" class="mono">${esc(v.answer || '')}</textarea></div>
    <button class="btn ghost small" id="e-upload">📎 上传图片/视频插入</button>`;
  openModal(isNew ? '新增习题' : '编辑习题', html, { width: 760, actions: [{ label: '保存', cls: 'primary', onClick: async (wrap) => {
    const body = { subject: $('#e-subject', wrap).value, book: $('#e-book', wrap).value, category: $('#e-category', wrap).value, title: $('#e-title', wrap).value.trim(), tags: $('#e-tags', wrap).value, content: $('#e-content', wrap).value, answer: $('#e-answer', wrap).value, difficulty: Number($('#e-diff', wrap).value) || 2, time_limit: Number($('#e-time', wrap).value) || 0 };
    if (!body.title) throw new Error('请填写标题');
    if (isNew) await api('/exercises', { method: 'POST', body }); else await api('/exercises/' + item.id, { method: 'PUT', body });
    toast('已保存'); invalidation(); renderView('/exercises', { subject: body.subject, book: body.book, category: body.category });
  } }] });
}

/* 上传文件插入编辑器（知识库/习题） */
function pickAndInsert(textareaSel) {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*,video/*,audio/*'; inp.multiple = true;
  inp.onchange = async () => {
    const fd = new FormData();
    [...inp.files].forEach(f => fd.append('files', f));
    const r = await fetch('/api/uploads', { method: 'POST', body: fd, headers: state.token ? { Authorization: 'Bearer ' + state.token } : {}, credentials: 'include' });
    const data = await r.json();
    if (!r.ok) return toast(data.error || '上传失败', 'error');
    const ta = $(textareaSel);
    if (!ta) return;
    const md = data.files.map(f => f.kind === 'image' ? `![${f.name}](${f.url})` : f.kind === 'video' ? `[视频](${f.url})` : f.kind === 'audio' ? `[音频](${f.url})` : `[${f.name}](${f.url})`).join('\n');
    ta.value += (ta.value ? '\n' : '') + md;
    ta.dispatchEvent(new Event('input'));
    toast('已插入 ' + data.files.length + ' 个文件');
  };
  inp.click();
}
document.addEventListener('click', (e) => {
  if (e.target.id === 'k-upload') pickAndInsert('#k-content');
  if (e.target.id === 'e-upload') pickAndInsert('#e-content');
});

/* 内容转换器 */
function converterModal() {
  const html = `
    <div class="field"><label>粘贴文本内容（支持 Markdown / 纯文本 / HTML）</label><textarea id="cv-text" rows="8" class="mono" placeholder="## 标题&#10;1. 内容&#10;![图片](https://...)"></textarea></div>
    <div class="row"><button class="btn ghost small" id="cv-upload">📎 上传图片/视频/音频转链接</button><button class="btn ghost small" id="cv-convert">转换为站内适配内容</button></div>
    <div class="field"><label>预览</label><div id="cv-preview" class="md preview-box"></div></div>
    <div class="field"><label>转换后的 HTML（可复制）</label><textarea id="cv-out" rows="5" class="mono"></textarea></div>`;
  const modal = openModal('内容转换器', html, { width: 760, actions: [{ label: '关闭' }] });
  $('#cv-convert', modal.el).onclick = async () => {
    const text = $('#cv-text', modal.el).value;
    try {
      const r = await api('/convert', { method: 'POST', body: { text } });
      $('#cv-preview', modal.el).innerHTML = r.html;
      $('#cv-out', modal.el).value = r.html;
      toast('转换完成');
    } catch (e) { toast(e.message, 'error'); }
  };
  $('#cv-upload', modal.el).onclick = () => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*,video/*,audio/*'; inp.multiple = true;
    inp.onchange = async () => {
      const fd = new FormData(); [...inp.files].forEach(f => fd.append('files', f));
      const r = await fetch('/api/uploads', { method: 'POST', body: fd, headers: state.token ? { Authorization: 'Bearer ' + state.token } : {} });
      const data = await r.json();
      if (!r.ok) return toast(data.error || '上传失败', 'error');
      const md = data.files.map(f => f.kind === 'image' ? `![${f.name}](${f.url})` : f.kind === 'video' ? `[视频](${f.url})` : `[音频](${f.url})`).join('\n');
      $('#cv-text', modal.el).value += (($('#cv-text', modal.el).value ? '\n' : '') + md);
      toast('已插入链接');
    }; inp.click();
  };
}

/* ---------------- 视图：灵异抽奖 ---------------- */
VIEWS.lottery = async (view, query, _p, seq) => {
  const sid = Number(query.student || (state.students[0] && state.students[0].id));
  let b = cacheGet('lottery:' + sid);
  if (!b) b = await fetchJson('lottery:' + sid, `/lottery/bundle?student_id=${sid}`);
  if (seq !== undefined && seq !== currentSeq()) return;
  const pool = b.pool, status = b.status;
  const stuList = b.students;
  const s = stuList.find(x => x.id === sid) || stuList[0];
  view.innerHTML = `
  <div class="toolbar">
    <div class="row"><span class="muted">选择同学：</span><select id="lot-student">${stuList.map(x => `<option value="${x.id}" ${x.id === sid ? 'selected' : ''}>${esc(x.name)}（总积分 ${x.balance}）</option>`).join('')}</select></div>
    ${isEditor() ? `<button class="btn primary" id="draw-btn">🎲 抽奖（${status ? (status.isFree ? '免费' : status.cost + ' 积分') : ''}）</button>` : ''}
  </div>
  <div class="lottery-hero">
    <div><h2>🌙 神秘复苏 · 灵异抽奖</h2><p class="muted">每次抽奖 50 积分起，第 n 次价格 = 50 × 2^(n-1)；抽到厉鬼、灵异道具或厉鬼拼图。第一次 50，第二次 100，第三次 200……</p></div>
    ${status ? `<div class="lottery-balance"><b>${status.balance}</b><span>可用积分</span></div>` : ''}
  </div>
  ${status ? `
  <div class="grid-2">
    <div class="card">
      <div class="card-head"><h3>${esc(s?.name || '')} 的灵异物品</h3><span class="muted">${status.props.length} 种</span></div>
      <div class="props-list">
        ${status.props.map(p => `<div class="prop-row"><div><span class="rarity rarity-${rarityClass(p.rarity)}">${esc(p.rarity)}</span> <b>${esc(p.name)}</b> <span class="muted small">×${p.qty}${p.ikind === 'shard' ? ' · 拼图：' + esc(p.quality || '') : ''}</span>
          <div class="muted small">${esc(p.effect || '')}</div>${p.cd_until && p.cd_until > new Date().toISOString() ? `<div class="small warn-text">冷却至 ${esc(p.cd_until.slice(0, 10))}</div>` : ''}</div>
          ${isEditor() ? `<button class="btn ghost small use-prop" data-iid="${p.item_id}" data-mech="${esc(p.mechanic || '')}">使用</button>` : ''}</div>`).join('') || '<div class="empty">还没有灵异物品，快去抽奖吧</div>'}
      </div>
    </div>
    <div class="card">
      <div class="card-head"><h3>抽奖记录</h3></div>
      <div class="logs-list">${status.logs.map(l => `<div class="log-row"><span class="rarity rarity-${rarityClass(l.rarity)}">${esc(l.rarity)}</span> <b>${esc(l.item_name)}</b> <span class="muted small">${esc((l.ts || '').slice(0, 16).replace('T', ' '))} · 花费 ${l.cost}</span></div>`).join('') || '<div class="empty">暂无记录</div>'}</div>
    </div>
  </div>` : ''}
  <div class="card">
    <div class="card-head"><h3>抽奖池</h3><span class="muted">厉鬼 ${pool.stats.ghost} 种 · 灵异道具 ${pool.stats.item} 种 · 厉鬼拼图 ${pool.stats.shard} 种</span></div>
    <div class="pool-grid">${pool.items.map(it => `<div class="pool-item"><span class="rarity rarity-${rarityClass(it.rarity)}">${esc(it.rarity)}</span> <b>${esc(it.name)}</b> <span class="muted small">${it.kind === 'ghost' ? '厉鬼' : it.kind === 'item' ? '灵异道具' : '拼图·' + esc(it.quality || '')}</span>
      <div class="muted small">${esc(it.effect || '')}</div></div>`).join('')}</div>
  </div>`;
  $('#lot-student').onchange = (e) => navigate('/lottery', { student: e.target.value });
  $('#draw-btn') && ($('#draw-btn').onclick = () => drawModal(sid, s));
  $$('.use-prop', view).forEach(b => b.onclick = () => usePropModal(sid, Number(b.dataset.iid), b.dataset.mech, status));
};

function rarityClass(r) { return { '普通': 'common', '稀有': 'rare', '史诗': 'epic', '传说': 'legend' }[r] || 'common'; }

function drawModal(sid, s) {
  openModal('确认抽奖', `<p>同学：<b>${esc(s.name)}</b>，本次抽奖将消耗 <b>${s.ticket <= 0 ? '0（免费券）' : ''}${s.ticket <= 1 ? 50 : 50 * Math.pow(2, (s.ticket || 1) - 1)} 积分</b>（第 ${s.ticket || 1} 次）。</p><p class="muted">抽奖结果不可撤回（管理员可在撤回记录中操作）。是否开始？</p>`, {
    actions: [{ label: '取消' }, { label: '开始抽奖', cls: 'primary', onClick: async () => {
      try {
        const r = await api('/lottery/draw', { method: 'POST', body: { student_id: sid } });
        showDrawResult(r);
        invalidation();
        renderView('/lottery', { student: sid });
      } catch (e) { toast(e.message, 'error'); }
    } }]
  });
}
function showDrawResult(r) {
  const it = r.item;
  openModal('抽奖结果', `<div class="draw-result rarity-bg-${rarityClass(it.rarity)}">
      <div class="draw-rarity rarity-${rarityClass(it.rarity)}">${esc(it.rarity)}</div>
      <h2>${esc(it.name)}</h2>
      <div class="draw-kind">${it.kind === 'ghost' ? '完整厉鬼' : it.kind === 'item' ? '灵异道具' : '厉鬼拼图 · ' + esc(it.quality || '')}</div>
      <p>${esc(it.effect || '')}</p>
      <p class="muted">花费 ${r.cost} 积分 · 下次抽奖 ${r.next_cost} 积分</p>
    </div>`, { width: 460, actions: [{ label: '好的' }] });
}

function usePropModal(sid, iid, mech, status) {
  if (mech === 'ghost_eye') {
    openModal('鬼眼·全盛状态', '<p>集齐 2 颗鬼眼可开启【全盛状态】：当日积分倍率 5 倍，冷却 30 天。是否开启？</p>', {
      actions: [{ label: '取消' }, { label: '开启全盛状态', cls: 'primary', onClick: async () => {
        try { const r = await api('/lottery/ghost-eye', { method: 'POST', body: { student_id: sid } }); invalidation(); toast(r.msg, 'success'); renderView('/lottery', { student: sid }); } catch (e) { toast(e.message, 'error'); }
      } }]
    });
    return;
  }
  if (mech === 'substitute') return substituteModal(sid);
  if (mech === 'wish') return wishModal(sid);
  const needTarget = ['list', 'tablet', 'ruler', 'scissors', 'bell', 'ancient_mirror', 'phone'].includes(mech);
  const html = `${needTarget ? `<div class="field"><label>选择目标同学</label><select id="use-target">${state.students.filter(x => x.id !== sid).map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select></div>` : ''}
    <p class="muted">确定使用该物品吗？</p>`;
  openModal('使用灵异物品', html, { actions: [{ label: '取消' }, { label: '使用', cls: 'primary', onClick: async (wrap) => {
    const target = $('#use-target', wrap)?.value;
    try { const r = await api('/lottery/use', { method: 'POST', body: { student_id: sid, item_id: iid, target_student_id: target ? Number(target) : undefined } }); invalidation(); toast(r.msg || '已使用', 'success'); renderView('/lottery', { student: sid }); } catch (e) { toast(e.message, 'error'); }
  } }] });
}
async function substituteModal(sid) {
  const purchases = (await api('/shop/purchases')).purchases.filter(p => p.student_id !== sid).slice(0, 60);
  const html = `<div class="field"><label>选择要代付的消费记录（15 积分限度内）</label><select id="sub-pid">${purchases.map(p => `<option value="${p.id}">${esc(p.student_name)} · ${esc(p.item_name)} · ${p.price} 积分</option>`).join('') || '<option value="">暂无可代付记录</option>'}</select></div>`;
  openModal('替死鬼 · 主动使用', html, { actions: [{ label: '取消' }, { label: '发动替死鬼', cls: 'primary', onClick: async (wrap) => {
    const pid = Number($('#sub-pid', wrap).value);
    if (!pid) throw new Error('请先选择消费记录');
    const r = await api('/lottery/substitute', { method: 'POST', body: { student_id: sid, purchase_id: pid, limit: 15 } });
    invalidation(); toast(r.msg, 'success'); renderView('/lottery', { student: sid });
  } }] });
}
async function wishModal(sid) {
  const purchases = (await api('/shop/purchases')).purchases.slice(0, 80);
  const html = `<div class="field"><label>选择要抵消的消费记录（金额不限）</label><select id="wish-pid">${purchases.map(p => `<option value="${p.id}">${esc(p.student_name)} · ${esc(p.item_name)} · ${p.price} 积分</option>`).join('') || '<option value="">暂无消费记录</option>'}</select></div>
    <p class="callout warn">使用后你将随机承受严重的负面效果：扣除全部积分 / 接下来 2 天倍率 0.5 / 随机失去一件物品 / 扣除当前积分的 1/4。若目标拥有鬼烛，有 50% 概率负面效果落到你身上。</p>`;
  openModal('许愿鬼 · 主动使用', html, { actions: [{ label: '取消' }, { label: '许愿', cls: 'primary', onClick: async (wrap) => {
    const pid = Number($('#wish-pid', wrap).value);
    if (!pid) throw new Error('请先选择消费记录');
    const r = await api('/lottery/wish', { method: 'POST', body: { student_id: sid, purchase_id: pid } });
    invalidation(); toast(`${r.msg}；${r.penalty}`, 'warn'); renderView('/lottery', { student: sid });
  } }] });
}

/* ---------------- 视图：排行榜 ---------------- */
VIEWS.ranking = async (view, query, _p, seq) => {
  const period = query.period || 'total';
  let r = cacheGet('rank:' + period);
  if (!r) r = await fetchJson('rank:' + period, `/leaderboard?period=${period}`);
  if (seq !== undefined && seq !== currentSeq()) return;
  view.innerHTML = `
  <div class="toolbar"><div class="tabs">${[['total', '总积分榜'], ['today', '今日完成榜'], ['week', '本周榜']].map(([k, l]) => `<button class="tab ${period === k ? 'active' : ''}" data-p="k">${l}</button>`.replace('data-p="k"', `data-p="${k}"`)).join('')}</div></div>
  <div class="card"><div class="rank-list big">${r.rows.map(x => `<div class="rank-line"><span class="rank-no rank-${x.rank}">${x.rank}</span><span class="rank-name">${esc(x.name)}</span><span class="rank-val">${x.value} ${period === 'today' ? '分' : '积分'}</span></div>`).join('')}</div></div>`;
  $$('.tab', view).forEach(t => t.onclick = () => navigate('/ranking', { period: t.dataset.p }));
};

/* ---------------- 视图：个人中心 ---------------- */
VIEWS.me = async (view, query, _p, seq) => {
  const sid = Number(query.student || (state.students[0] && state.students[0].id));
  let o = cacheGet('me:' + sid);
  if (!o) o = await fetchJson('me:' + sid, `/students/${sid}/bundle`);
  if (seq !== undefined && seq !== currentSeq()) return;
  const s = o.student;
  view.innerHTML = `
  <div class="toolbar">
    <div class="row"><span class="muted">查看同学：</span><select id="me-student">${state.students.map(x => `<option value="${x.id}" ${x.id === sid ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>
    <button class="btn ghost small" id="me-pwd">🔑 修改我的账号密码</button>
  </div>
  <div class="hero small">
    <div class="me-head"><span class="avatar big">${esc(s.name.slice(0, 1))}</span><div><h2>${esc(s.name)}</h2><p class="muted">${esc(s.class_name || '')} · 累计完成 ${o.totalDone} 科次</p></div></div>
    <div class="hero-stats"><div class="stat"><b>${o.balance}</b><span>总积分</span></div><div class="stat"><b>${o.days.length}</b><span>学习天数</span></div><div class="stat"><b>${o.ticket <= 0 ? '免费' : 50 * Math.pow(2, (o.ticket || 1) - 1)}</b><span>下次抽奖</span></div></div>
  </div>
  <div class="grid-2">
    <div class="card"><div class="card-head"><h3>各科积分</h3></div>
      <div class="subj-points">${state.subjects.map(sub => `<div class="sp-item"><span class="sub-badge sub-${subColor(sub)}">${sub}</span><b>${o.subjects[sub]}</b></div>`).join('')}</div>
    </div>
    <div class="card"><div class="card-head"><h3>每日完成情况</h3></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>日期</th><th>完成科目</th></tr></thead>
      <tbody>${o.days.slice().reverse().slice(0, 60).map(d => `<tr><td>${d.date}</td><td>${d.done} 科</td></tr>`).join('') || '<tr><td colspan="2" class="empty">暂无</td></tr>'}</tbody></table></div>
    </div>
  </div>
  <div class="card"><div class="card-head"><h3>兑换过的物品</h3></div>
    <div class="table-wrap"><table class="table"><thead><tr><th>时间</th><th>物品</th><th>积分</th><th>状态</th></tr></thead>
    <tbody>${o.purchases.map(p => `<tr><td>${esc((p.ts || '').slice(0, 16).replace('T', ' '))}</td><td>${esc(p.item_name)}</td><td>${p.price}</td><td>${p.used ? '✅ 已使用' : '⏳ 未使用（需手动使用）'}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">暂无</td></tr>'}</tbody></table></div>
  </div>
  <div class="card"><div class="card-head"><h3>灵异物品</h3></div>
    <div class="props-list">${o.props.map(p => `<div class="prop-row"><div><span class="rarity rarity-${rarityClass(p.rarity)}">${esc(p.rarity)}</span> <b>${esc(p.name)}</b> ×${p.qty}<div class="muted small">${esc(p.effect || '')}</div></div></div>`).join('') || '<div class="empty">暂无</div>'}</div>
  </div>
  <div class="card"><div class="card-head"><h3>积分流水</h3><span class="muted">最近 100 条</span></div>
    <div class="table-wrap"><table class="table"><thead><tr><th>时间</th><th>类型</th><th>学科</th><th>变动</th><th>说明</th></tr></thead>
    <tbody>${o.ledger.map(l => `<tr><td>${esc((l.ts || '').slice(0, 16).replace('T', ' '))}</td><td>${esc(l.kind)}</td><td>${esc(l.subject || '')}</td><td class="${l.delta >= 0 ? 'ok' : 'no'}">${l.delta >= 0 ? '+' : ''}${l.delta}</td><td>${esc(l.note || '')}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">暂无</td></tr>'}</tbody></table></div>
  </div>`;
  $('#me-student').onchange = (e) => navigate('/me', { student: e.target.value });
  $('#me-pwd').onclick = () => {
    openModal('修改我的账号密码', `<div class="field"><label>原密码</label><input id="cp-old" type="password"></div><div class="field"><label>新密码（至少 6 位）</label><input id="cp-new" type="password"></div>`, {
      actions: [{ label: '保存', cls: 'primary', onClick: async (wrap) => {
        await api('/auth/change-password', { method: 'POST', body: { old_password: $('#cp-old', wrap).value, new_password: $('#cp-new', wrap).value } });
        toast('密码已修改', 'success');
      } }]
    });
  };
};

/* ---------------- 视图：自动排版器 ---------------- */
VIEWS.analysis = async (view, query, _p, seq) => {
  const kind = query.kind || 'daily';
  const to = query.to || todayStr();
  const from = query.from || addDays(to, -6);
  const key = 'an:' + kind + ':' + from + ':' + to + ':' + (query.date || '');
  let r = cacheGet(key);
  if (!r) r = await fetchJson(key, `/analysis/bundle?kind=${kind}&from=${from}&to=${to}${query.date ? '&date=' + query.date : ''}`);
  if (seq !== undefined && seq !== currentSeq()) return;
  view.innerHTML = `
  <div class="toolbar">
    <div class="tabs">${[['daily', '每日完成情况'], ['rank', '积分排名'], ['week', '本周汇总'], ['month', '本月汇总'], ['history', '历史汇总']].map(([k, l]) => `<button class="tab ${kind === k ? 'active' : ''}" data-kind="${k}">${l}</button>`).join('')}</div>
    <div class="toolbar-right"><button class="btn ghost" id="gen-btn">生成排版</button><button class="btn ghost" id="copy-btn">📋 复制</button></div>
  </div>
  <div class="card">
    <div class="card-head"><h3>自动排版结果</h3><span class="muted">${from} ~ ${to}</span></div>
    <pre class="auto-output" id="auto-output">${esc(r.text)}</pre>
    ${kind !== 'daily' && kind !== 'rank' ? `<div class="muted small">说明：本周 = 近 7 天，本月 = 本月 1 日至今，历史 = 全部记录。可在 URL 参数 from/to 指定区间。</div>` : ''}
  </div>`;
  $$('.tab', view).forEach(t => t.onclick = () => {
    const k = t.dataset.kind;
    if (k === 'month') navigate('/analysis', { kind: 'week', from: todayStr().slice(0, 8) + '01', to: todayStr() });
    else navigate('/analysis', { kind: k, from, to });
  });
  $('#copy-btn').onclick = async () => {
    try { await navigator.clipboard.writeText(r.text); toast('已复制'); } catch { toast('复制失败，请手动选择复制', 'error'); }
  };
  $('#gen-btn').onclick = () => renderView('/analysis', { kind, from, to });
};

/* ---------------- 视图：撤回记录 ---------------- */
VIEWS.undo = async (view) => {
  const r = await api('/undo/list');
  view.innerHTML = `
  <div class="card"><div class="card-head"><h3>撤回记录</h3><span class="muted">最近 100 条操作</span></div>
    <div class="table-wrap"><table class="table"><thead><tr><th>时间</th><th>操作人</th><th>内容</th><th>类型</th><th>状态</th><th>操作</th></tr></thead>
    <tbody>${r.items.map(l => `<tr><td>${esc(l.ts.slice(0, 16).replace('T', ' '))}</td><td>${esc(l.actor)}</td><td>${esc(l.label)}</td><td>${esc(l.op)}</td>
      <td>${l.reverted ? '已撤回' : '可撤回'}</td><td>${l.reverted ? '' : `<button class="btn ghost small undo-btn" data-id="${l.id}">撤回</button>`}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">暂无记录</td></tr>'}</tbody></table></div>
  </div>`;
  $$('.undo-btn', view).forEach(b => b.onclick = async () => {
    if (!confirm('确定撤回该操作？')) return;
    try { const res = await api('/undo/' + b.dataset.id, { method: 'POST' }); toast('已撤回：' + res.label, 'success'); renderView('/undo', {}); } catch (e) { toast(e.message, 'error'); }
  });
};

/* ---------------- 视图：设置 ---------------- */
VIEWS.settings = async (view) => {
  const [settings, accounts] = await Promise.all([api('/settings'), api('/accounts')]);
  const site = settings.site;
  view.innerHTML = `
  <div class="settings-list">
    <section class="card">
      <div class="card-head"><h3>🎨 主题与背景</h3></div>
      <div class="settings-grid">
        <div class="field"><label>主题</label>
          <div class="row"><button class="btn ${site.theme !== 'light' ? 'primary' : 'ghost'}" data-theme="dark">🌙 深色主题</button><button class="btn ${site.theme === 'light' ? 'primary' : 'ghost'}" data-theme="light">☀️ 浅色主题</button></div></div>
        <div class="field"><label>网站背景</label>
          <select id="set-bg">${[['aurora', '极光渐变'], ['stars', '星空'], ['plain', '纯色'], ['custom', '自定义图片']].map(([k, l]) => `<option value="${k}" ${site.background === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <input id="set-bg-url" value="${esc(site.custom_bg || '')}" placeholder="自定义背景图片 URL">
          <button class="btn ghost small" id="set-bg-upload">上传背景图片</button></div>
        <div class="field"><label>网站名称</label><input id="set-name" value="${esc(site.name || '')}"></div>
        <div class="field"><label>网站标语</label><input id="set-slogan" value="${esc(site.slogan || '')}"></div>
        <div class="field"><label>班级名称</label><input id="set-class" value="${esc(site.class_name || '')}"></div>
        <div class="field"><label>学科该日完成任务是否限制</label><input value="已启用：每科每日最多 1 个任务" disabled></div>
      </div>
      <button class="btn primary" id="save-site">保存网站设置</button>
    </section>

    <section class="card">
      <div class="card-head"><h3>👨‍🎓 同学名单</h3><button class="btn primary small" id="add-stu">＋ 添加同学</button></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>姓名</th><th>班级</th><th>排序</th><th>操作</th></tr></thead>
      <tbody>${state.students.map(s => `<tr><td><input class="stu-name" data-id="${s.id}" value="${esc(s.name)}"></td><td>${esc(s.class_name)}</td><td>${s.sort}</td><td><button class="btn ghost small del-stu" data-id="${s.id}">删除</button></td></tr>`).join('')}</tbody></table></div>
      <button class="btn ghost" id="save-stus">保存同学修改</button>
    </section>

    <section class="card">
      <div class="card-head"><h3>🔐 账号管理</h3><button class="btn primary small" id="add-acc">＋ 添加账号</button></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>账号</th><th>名称</th><th>角色</th><th>学科</th><th>可编辑</th><th>状态</th><th>操作</th></tr></thead>
      <tbody>${accounts.accounts.map(a => `<tr>
        <td><b>${esc(a.username)}</b>${a.protected ? ' <span class="pill">受保护</span>' : ''}</td><td>${esc(a.display_name)}</td><td>${a.role}</td><td>${esc(a.subject || '')}</td>
        <td><input type="checkbox" class="acc-edit" data-id="${a.id}" ${a.can_edit ? 'checked' : ''}></td>
        <td><input type="checkbox" class="acc-active" data-id="${a.id}" ${a.active ? 'checked' : ''} ${a.protected ? 'disabled' : ''}></td>
        <td><button class="btn ghost small acc-pwd" data-id="${a.id}">重置密码</button>${a.protected ? '' : `<button class="btn ghost small acc-del" data-id="${a.id}">删除</button>`}</td>
      </tr>`).join('')}</tbody></table></div>
      <p class="muted small">提示：学科老师账号默认密码 ilyparadise42；游客登录无需账号。</p>
    </section>
  </div>`;

  $$('[data-theme]', view).forEach(b => b.onclick = async () => { state.site.theme = b.dataset.theme; applySite(); await api('/settings', { method: 'PUT', body: { theme: b.dataset.theme } }); renderView('/settings', {}); });
  $('#save-site').onclick = async () => {
    try {
      const body = { name: $('#set-name').value, slogan: $('#set-slogan').value, class_name: $('#set-class').value, background: $('#set-bg').value, custom_bg: $('#set-bg-url').value };
      const r = await api('/settings', { method: 'PUT', body });
      state.site = r.site; applySite(); toast('设置已保存', 'success');
    } catch (e) { toast(e.message, 'error'); }
  };
  $('#set-bg-upload').onclick = () => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*';
    inp.onchange = async () => {
      const fd = new FormData(); fd.append('files', inp.files[0]);
      const r = await fetch('/api/uploads', { method: 'POST', body: fd, headers: { Authorization: 'Bearer ' + state.token } });
      const data = await r.json();
      if (!r.ok) return toast(data.error || '上传失败', 'error');
      $('#set-bg-url').value = data.files[0].url;
      toast('已上传，记得保存设置');
    }; inp.click();
  };
  $('#add-stu').onclick = () => {
    openModal('添加同学', `<div class="field"><label>姓名</label><input id="ns-name"></div>`, { actions: [{ label: '添加', cls: 'primary', onClick: async (wrap) => {
      await api('/students', { method: 'POST', body: { name: $('#ns-name', wrap).value.trim() } });
      await loadStudents(); toast('已添加'); renderView('/settings', {});
    } }] });
  };
  $('#save-stus').onclick = async () => {
    for (const inp of $$('.stu-name', view)) {
      const s = state.students.find(x => x.id == inp.dataset.id);
      if (s && s.name !== inp.value.trim()) await api('/students/' + s.id, { method: 'PUT', body: { name: inp.value.trim() } });
    }
    await loadStudents(); toast('已保存'); renderView('/settings', {});
  };
  $$('.del-stu', view).forEach(b => b.onclick = async () => {
    if (!confirm('删除该同学将同时删除其全部完成记录与积分，确定吗？')) return;
    try { await api('/students/' + b.dataset.id, { method: 'DELETE' }); await loadStudents(); toast('已删除'); renderView('/settings', {}); } catch (e) { toast(e.message, 'error'); }
  });
  $('#add-acc').onclick = () => {
    openModal('添加账号', `<div class="field"><label>账号</label><input id="na-user"></div><div class="field"><label>密码</label><input id="na-pass" type="password"></div>
      <div class="field"><label>显示名称</label><input id="na-name"></div><div class="field"><label>角色</label><select id="na-role"><option value="subject">学科老师</option><option value="admin">管理员</option></select></div>
      <div class="field"><label>学科（老师账号）</label><select id="na-subject">${state.subjects.map(s => `<option>${s}</option>`).join('')}</select></div>`, {
      actions: [{ label: '添加', cls: 'primary', onClick: async (wrap) => {
        await api('/accounts', { method: 'POST', body: { username: $('#na-user', wrap).value.trim(), password: $('#na-pass', wrap).value, display_name: $('#na-name', wrap).value.trim(), role: $('#na-role', wrap).value, subject: $('#na-subject', wrap).value } });
        toast('已添加'); renderView('/settings', {});
      } }] });
  };
  $$('.acc-edit', view).forEach(c => c.onchange = async () => { await api('/accounts/' + c.dataset.id, { method: 'PUT', body: { can_edit: c.checked } }); toast('已更新'); });
  $$('.acc-active', view).forEach(c => c.onchange = async () => { await api('/accounts/' + c.dataset.id, { method: 'PUT', body: { active: c.checked } }); toast('已更新'); });
  $$('.acc-pwd', view).forEach(b => b.onclick = () => {
    openModal('重置密码', `<div class="field"><label>新密码</label><input id="rp-pass" value="ilyparadise42"></div>`, { actions: [{ label: '重置', cls: 'primary', onClick: async (wrap) => {
      await api(`/accounts/${b.dataset.id}/reset-password`, { method: 'POST', body: { password: $('#rp-pass', wrap).value } }); toast('密码已重置');
    } }] });
  });
  $$('.acc-del', view).forEach(b => b.onclick = async () => {
    if (!confirm('确定删除该账号？')) return;
    try { await api('/accounts/' + b.dataset.id, { method: 'DELETE' }); toast('已删除'); renderView('/settings', {}); } catch (e) { toast(e.message, 'error'); }
  });
};

/* ---------------- 启动 ---------------- */
async function enterApp() {
  state.shellReady = false;
  await loadSite();
  if (!state.students.length) await loadStudents();
  navigate('/dashboard');
  render();
}

async function boot() {
  state.token = localStorage.getItem('study_token') || '';
  await loadSite();
  if (state.token) {
    try {
      const me = await api('/auth/me');
      if (me.user) { state.user = me.user; }
    } catch { state.user = null; }
  }
  window.addEventListener('hashchange', () => render());
  if (state.user) {
    state.shellReady = false;
    if (!state.students.length) await loadStudents();
    if (!location.hash || location.hash === '#/login') navigate('/dashboard');
    render();
  } else renderLogin();
}
boot();

})();
