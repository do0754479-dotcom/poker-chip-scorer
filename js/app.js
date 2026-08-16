'use strict';

/* ============================================================
   德州扑克计分器 — 核心逻辑
   玩法：手机平放牌桌中央，玩家点自己的座位 → 弹出面向自己的
   筹码面板 → 点筹码下注（动画飞入底池）→ 结算自动算人民币。
   ============================================================ */

/* ---------------- 工具 ---------------- */
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const uid = () => Math.random().toString(36).slice(2, 10);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtInt = n => Math.round(n).toLocaleString('zh-CN');

const PALETTE = ['#ef4444', '#3b82f6', '#22c55e', '#f59e0b', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316', '#94a3b8'];
const CHIP_COLOR_MAP = { 1: '#e2e8f0', 5: '#ef4444', 10: '#3b82f6', 25: '#22c55e', 50: '#f97316', 100: '#1f2937', 500: '#8b5cf6', 1000: '#eab308', 5000: '#0ea5e9', 10000: '#e11d48' };
const chipColor = v => CHIP_COLOR_MAP[v] || PALETTE[Math.abs(v) % PALETTE.length];
const chipLabel = v => v >= 10000 ? (v / 1000) + 'k' : String(v);

/* ---------------- 状态 ---------------- */
const STORE_KEY = 'poker-scorer-v1';
let state = null;
let currentSheetPid = null;
let settleWinners = new Set();

function defaultPlayers(n) {
  const arr = [];
  for (let i = 0; i < n; i++) {
    arr.push({ id: uid(), name: '玩家' + (i + 1), buyin: 1000, totalBuyin: 1000, stack: 1000, bet: 0, folded: false });
  }
  return arr;
}

function newState() {
  return {
    phase: 'setup', rate: 100, denoms: [10, 25, 50, 100, 500, 1000],
    players: defaultPlayers(4),
    pot: 0, potChips: [], lastBets: [],
    hand: 1, activeIndex: 0, dealerIndex: 0, rotation: 0,
    soundOn: true, demo: false
  };
}

function normalize(s) {
  if (!s || typeof s !== 'object') return null;
  if (!Array.isArray(s.players) || s.players.length < 1) return null;
  s.players.forEach(p => {
    p.totalBuyin = p.totalBuyin ?? p.buyin;
    p.stack = p.stack ?? p.buyin;
    p.bet = p.bet ?? 0;
    p.folded = !!p.folded;
    if (!p.id) p.id = uid();
  });
  s.pot = s.pot || 0;
  s.potChips = Array.isArray(s.potChips) ? s.potChips : [];
  s.lastBets = Array.isArray(s.lastBets) ? s.lastBets : [];
  s.denoms = Array.isArray(s.denoms) && s.denoms.length ? s.denoms : [10, 25, 50, 100, 500, 1000];
  s.rate = s.rate || 100;
  s.soundOn = s.soundOn !== false;
  s.hand = s.hand || 1;
  s.activeIndex = (s.activeIndex || 0) % s.players.length;
  s.dealerIndex = (s.dealerIndex || 0) % s.players.length;
  s.rotation = s.rotation || 0;
  return s;
}

function save() { try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { /* 忽略 */ } }
function load() { try { return JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { return null; } }
function resetStorage() { try { localStorage.removeItem(STORE_KEY); } catch (e) { /* 忽略 */ } }

/* ---------------- 汇率 ---------------- */
function moneyOf(chips) { return chips / state.rate; }
function fmtMoney(chips) {
  const m = moneyOf(chips);
  return '¥' + m.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

/* ---------------- 音效 ---------------- */
let actx = null;
function playTick(v) {
  if (!state || !state.soundOn) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume();
    const t = actx.currentTime;
    const f = 430 + Math.log10(1 + Math.abs(v)) * 130;
    const o = actx.createOscillator(), g = actx.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(f, t);
    o.frequency.exponentialRampToValueAtTime(f * 0.68, t + 0.06);
    g.gain.setValueAtTime(0.16, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    o.connect(g); g.connect(actx.destination);
    o.start(t); o.stop(t + 0.1);
  } catch (e) { /* 忽略 */ }
}

/* ---------------- 提示 ---------------- */
let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1700);
}

/* ---------------- 屏幕切换 ---------------- */
function showScreen(name) {
  $$('.screen').forEach(s => s.classList.toggle('active', s.id === 'screen-' + name));
}

/* ============================================================
   筹码图形与飞行动画
   ============================================================ */
function makeChipEl(v, size, showLabel = true) {
  const el = document.createElement('div');
  el.className = 'chip';
  el.style.setProperty('--c', chipColor(v));
  el.style.width = el.style.height = size + 'px';
  el.style.fontSize = Math.max(7, Math.round(size * 0.3)) + 'px';
  if (showLabel) el.textContent = chipLabel(v);
  return el;
}

/* 筹码从 fromRect 飞向 toRect（视口坐标），落地后回调 */
function flyChip(fromRect, toRect, v, cb, delay = 0) {
  const size = 40;
  const el = makeChipEl(v, size);
  el.classList.add('fx-chip');
  const fx = $('#fx-layer');
  const sx = fromRect.left + fromRect.width / 2 - size / 2;
  const sy = fromRect.top + fromRect.height / 2 - size / 2;
  const tx = toRect.left + toRect.width / 2 - size / 2;
  const ty = toRect.top + toRect.height / 2 - size / 2;
  el.style.left = sx + 'px';
  el.style.top = sy + 'px';
  fx.appendChild(el);
  const dx = tx - sx, dy = ty - sy;
  const anim = el.animate([
    { transform: 'translate(0,0) rotate(0deg) scale(1)', offset: 0 },
    { transform: `translate(${dx * 0.55}px, ${dy * 0.55 - 72}px) rotate(170deg) scale(1.14)`, offset: 0.55 },
    { transform: `translate(${dx}px, ${dy}px) rotate(360deg) scale(.92)`, offset: 1 }
  ], { duration: 520, delay, easing: 'cubic-bezier(.35,.7,.45,1)' });
  anim.onfinish = () => { el.remove(); if (cb) cb(); };
}

/* ---------------- 底池渲染 ---------------- */
function renderPot(dropLast = false) {
  const pile = $('#pot-pile');
  pile.innerHTML = '';
  const chips = state.potChips;
  const MAX = 22;
  const shown = chips.slice(-MAX);
  const extra = chips.length - shown.length;
  shown.forEach((v, i) => {
    const wrap = document.createElement('div');
    wrap.className = 'pile-chip';
    const rot = ((i * 47) % 25) - 12;
    wrap.style.transform = `translate(-50%,-50%) translateY(${-i * 2.6}px) rotate(${rot}deg)`;
    const c = makeChipEl(v, 38);
    if (dropLast && i === shown.length - 1) c.classList.add('drop');
    wrap.appendChild(c);
    pile.appendChild(wrap);
  });
  if (extra > 0) {
    const b = document.createElement('div');
    b.className = 'pile-extra';
    b.textContent = '+' + extra;
    pile.appendChild(b);
  }
  $('#pot-count').textContent = fmtInt(state.pot);
  $('#pot-money').textContent = fmtMoney(state.pot);
  $('#pot').classList.toggle('empty', state.pot === 0);
  const mini = $('#pot-mini');
  if (mini) mini.textContent = '底池 ' + fmtMoney(state.pot);
}

/* ---------------- 座位渲染 ---------------- */
function seatEl(pid) { return $('#seat-' + pid); }

function renderSeat(p, i) {
  let el = seatEl(p.id);
  if (!el) {
    el = document.createElement('button');
    el.id = 'seat-' + p.id;
    el.className = 'seat';
    el.innerHTML = `
      <span class="seat-body">
        <span class="avatar-wrap">
          <span class="avatar"></span>
          <span class="dealer-badge">D</span>
          <span class="fold-badge">✕</span>
        </span>
        <span class="seat-name"></span>
        <span class="seat-stack"><span class="mini-chips"></span><span class="stack-num"></span></span>
        <span class="seat-bet"></span>
      </span>`;
    el.addEventListener('click', ev => { ev.stopPropagation(); onSeatTap(p.id); });
    $('#seats').appendChild(el);
  }
  el.style.setProperty('--pc', PALETTE[i % PALETTE.length]);
  el.classList.toggle('active', i === state.activeIndex);
  el.classList.toggle('folded', p.folded);
  el.classList.toggle('dealer', i === state.dealerIndex);
  el.querySelector('.avatar').textContent = (p.name || '?').slice(0, 1).toUpperCase();
  el.querySelector('.seat-name').textContent = p.name;

  /* 迷你筹码堆：高度随筹码量变化（下注时可见筹码下降） */
  const mc = el.querySelector('.mini-chips');
  mc.innerHTML = '';
  const ref = Math.max(1, p.totalBuyin || p.buyin);
  const nChips = p.stack > 0 ? clamp(Math.ceil(p.stack / ref * 3), 1, 3) : 0;
  for (let k = 0; k < nChips; k++) mc.appendChild(makeChipEl(50 * (k + 1), 15, false));

  const stackNum = el.querySelector('.stack-num');
  if (el.dataset.stack !== String(p.stack)) {
    el.dataset.stack = String(p.stack);
    const pill = el.querySelector('.seat-stack');
    pill.classList.remove('pop');
    void pill.offsetWidth;
    pill.classList.add('pop');
  }
  stackNum.textContent = fmtInt(p.stack);

  const betEl = el.querySelector('.seat-bet');
  if (p.bet > 0) {
    betEl.textContent = '下注 ' + fmtInt(p.bet);
    betEl.style.display = '';
  } else {
    betEl.style.display = 'none';
  }
}

function renderAllSeats() {
  state.players.forEach((p, i) => renderSeat(p, i));
}

/* ---------------- 座位布局（环绕牌桌） ---------------- */
function layout() {
  const area = $('#table-area');
  if (!state || state.phase !== 'table') return;
  const rect = area.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;
  const cx = rect.width / 2, cy = rect.height / 2;
  const feltR = Math.max(140, Math.min(cx, cy) - 12);
  const R = feltR - 58;
  const felt = $('#felt');
  felt.style.width = felt.style.height = (feltR * 2) + 'px';
  const n = state.players.length;
  state.players.forEach((p, i) => {
    const deg = i * 360 / n - 90 + state.rotation;
    const rad = deg * Math.PI / 180;
    const x = Math.round(Math.cos(rad) * R * 10) / 10;
    const y = Math.round(Math.sin(rad) * R * 10) / 10;
    const el = seatEl(p.id);
    if (el) {
      /* 锚点已位于 felt 中心（left/top:50%），seat-body 内部再 translate(-50%,-50%) 居中 */
      el.style.transform = `translate(${x}px, ${y}px) rotate(${deg + 90}deg)`;
    }
  });
  /* 首次布局完成后才启用过渡，避免进场动画干扰 */
  const seatsBox = $('#seats');
  if (!seatsBox.classList.contains('anim-ready')) {
    requestAnimationFrame(() => requestAnimationFrame(() => seatsBox.classList.add('anim-ready')));
  }
}

/* ---------------- 牌桌整体渲染 ---------------- */
function renderTable() {
  $('#hand-no').textContent = '第 ' + state.hand + ' 手';
  $('#turn-name').textContent = state.players[state.activeIndex].name;
  $('#dealer-name').textContent = state.players[state.dealerIndex].name;
  renderAllSeats();
  renderPot();
  if (currentSheetPid) {
    const p = state.players.find(x => x.id === currentSheetPid);
    if (p) renderSheet(p);
  }
}

/* ============================================================
   座位点击 → 下注面板（自动朝向该玩家）
   ============================================================ */
function onSeatTap(pid) {
  const i = state.players.findIndex(p => p.id === pid);
  if (i < 0) return;
  state.activeIndex = i;
  currentSheetPid = pid;
  save();
  renderTable();
  openSheet();
}

function seatScreenAngle(i) {
  const n = state.players.length;
  return i * 360 / n - 90 + state.rotation;
}

function openSheet() {
  const p = state.players.find(x => x.id === currentSheetPid);
  if (!p) return;
  const i = state.players.indexOf(p);
  const a = seatScreenAngle(i);
  const r = ((a + 90) % 360 + 360) % 360;
  renderSheet(p);
  $('#sheet-inner').style.transform = 'rotate(' + r + 'deg)';
  $('#sheet').classList.add('open');
  $('#sheet-backdrop').classList.add('open');
}

function closeSheet() {
  $('#sheet').classList.remove('open');
  $('#sheet-backdrop').classList.remove('open');
  currentSheetPid = null;
}

function renderSheet(p) {
  const i = state.players.indexOf(p);
  $('#sheet-avatar').textContent = (p.name || '?').slice(0, 1).toUpperCase();
  $('#sheet-avatar').style.background = PALETTE[i % PALETTE.length];
  $('#sheet-name').textContent = p.name;
  $('#sheet-stack').textContent = '筹码 ' + fmtInt(p.stack) + ' · ' + fmtMoney(p.stack);
  $('#sheet-bet').textContent = '下注 ' + fmtInt(p.bet) + ' · ' + fmtMoney(p.bet);
  const grid = $('#chips-grid');
  grid.innerHTML = '';
  state.denoms.forEach(v => {
    const b = document.createElement('button');
    b.className = 'chip-btn';
    b.appendChild(makeChipEl(v, 54));
    const l = document.createElement('span');
    l.textContent = chipLabel(v) + ' · ' + fmtMoney(v);
    b.appendChild(l);
    b.addEventListener('click', () => doBet(p.id, v));
    grid.appendChild(b);
  });
  $('#act-fold').textContent = p.folded ? '取消弃牌' : '弃牌';
}

/* ---------------- 下注 / 撤销 / 全下 / 弃牌 / 庄家 / 补码 ---------------- */
function doBet(pid, v) {
  const p = state.players.find(x => x.id === pid);
  if (!p) return;
  if (p.folded) { toast(p.name + ' 已弃牌'); return; }
  if (v <= 0 || p.stack < v) { toast('筹码不足'); return; }
  p.stack -= v;
  p.bet += v;
  state.pot += v;
  state.potChips.push(v);
  state.lastBets.push({ pid, v });
  playTick(v);
  if (navigator.vibrate) { try { navigator.vibrate(18); } catch (e) { /* 忽略 */ } }
  const fromEl = seatEl(pid).querySelector('.avatar');
  flyChip(fromEl.getBoundingClientRect(), $('#pot').getBoundingClientRect(), v, () => {
    renderPot(true);
    renderSeat(p, state.players.indexOf(p));
    save();
  });
  renderSeat(p, state.players.indexOf(p));
  renderPot();
  renderSheet(p);
  save();
}

function undoBet(pid) {
  const p = state.players.find(x => x.id === pid);
  if (!p) return;
  const idx = state.lastBets.map(b => b.pid).lastIndexOf(pid);
  if (idx < 0) { toast('没有可撤销的下注'); return; }
  const v = state.lastBets[idx].v;
  state.lastBets.splice(idx, 1);
  p.stack += v;
  p.bet -= v;
  state.pot -= v;
  const ci = state.potChips.lastIndexOf(v);
  if (ci >= 0) state.potChips.splice(ci, 1);
  playTick(v);
  flyChip($('#pot').getBoundingClientRect(), seatEl(pid).querySelector('.avatar').getBoundingClientRect(), v, () => {
    renderPot(true);
    renderSeat(p, state.players.indexOf(p));
    save();
  });
  renderPot();
  renderSeat(p, state.players.indexOf(p));
  renderSheet(p);
  save();
}

function allIn(pid) {
  const p = state.players.find(x => x.id === pid);
  if (!p) return;
  if (p.folded) { toast(p.name + ' 已弃牌'); return; }
  if (p.stack <= 0) { toast('已全下'); return; }
  doBet(pid, p.stack);
}

function toggleFold(pid) {
  const p = state.players.find(x => x.id === pid);
  if (!p) return;
  p.folded = !p.folded;
  toast(p.folded ? p.name + ' 弃牌' : p.name + ' 恢复');
  renderSeat(p, state.players.indexOf(p));
  renderSheet(p);
  save();
}

function setDealer(pid) {
  const i = state.players.findIndex(x => x.id === pid);
  if (i < 0) return;
  state.dealerIndex = i;
  toast(state.players[i].name + ' 成为庄家');
  renderTable();
  save();
}

function rebuy(pid) {
  const p = state.players.find(x => x.id === pid);
  if (!p) return;
  const amt = p.buyin || 1000;
  p.stack += amt;
  p.totalBuyin += amt;
  playTick(amt);
  toast(p.name + ' 补码 ' + fmtInt(amt) + ' 筹码（' + fmtMoney(amt) + '）');
  renderSeat(p, state.players.indexOf(p));
  renderSheet(p);
  save();
}

/* ---------------- 行动顺序 ---------------- */
function moveTurn(dir) {
  const n = state.players.length;
  state.activeIndex = (state.activeIndex + dir + n) % n;
  renderTable();
  save();
}

/* ============================================================
   结算
   ============================================================ */
function openSettle() {
  settleWinners = new Set();
  $('#settle-hand').textContent = state.hand;
  renderSettle();
  $('#settle').classList.add('open');
  $('#settle-backdrop').classList.add('open');
}

function closeSettle() {
  $('#settle').classList.remove('open');
  $('#settle-backdrop').classList.remove('open');
}

function renderSettle() {
  const grid = $('#winner-grid');
  grid.innerHTML = '';
  const cands = state.players.filter(p => !p.folded);
  cands.forEach(p => {
    const i = state.players.indexOf(p);
    const b = document.createElement('button');
    b.className = 'winner-chip' + (settleWinners.has(p.id) ? ' on' : '');
    b.innerHTML = `<span class="avatar" style="background:${PALETTE[i % PALETTE.length]}">${esc((p.name || '?').slice(0, 1).toUpperCase())}</span><span>${esc(p.name)}</span>`;
    b.addEventListener('click', () => {
      if (settleWinners.has(p.id)) settleWinners.delete(p.id); else settleWinners.add(p.id);
      renderSettle();
    });
    grid.appendChild(b);
  });

  const w = settleWinners.size;
  let shareText;
  if (w > 0 && state.pot > 0) {
    const share = Math.floor(state.pot / w);
    const rem = state.pot - share * w;
    shareText = '每人获得 ' + fmtInt(share) + ' 筹码（' + fmtMoney(share) + '）' + (rem ? '，零头 ' + rem + ' 给第一位赢家' : '');
  } else if (w > 0) {
    shareText = '底池为空，直接开始下一手';
  } else {
    shareText = '请选择本手赢家';
  }
  $('#share-info').textContent = shareText;

  $('#settle-rows').innerHTML = state.players.map(p => {
    const i = state.players.indexOf(p);
    const net = p.stack + p.bet - p.totalBuyin;
    const cls = net > 0 ? 'pos' : net < 0 ? 'neg' : 'zero';
    const sign = net > 0 ? '+' : '';
    return `<div class="settle-row">
      <span class="dot" style="--pc:${PALETTE[i % PALETTE.length]}"></span>
      <span class="nm">${esc(p.name)}${p.folded ? '（弃牌）' : ''}</span>
      <span>${fmtMoney(p.totalBuyin)}</span>
      <span>${fmtInt(p.stack + p.bet)}</span>
      <span class="${cls}">${sign}${fmtMoney(Math.abs(net))}</span>
    </div>`;
  }).join('');

  $('#btn-settle-confirm').disabled = (w === 0);
}

function confirmSettle() {
  const winners = state.players.filter(p => settleWinners.has(p.id));
  if (!winners.length) { toast('请选择赢家'); return; }
  const total = state.pot;
  if (total > 0) {
    const share = Math.floor(total / winners.length);
    let rem = total - share * winners.length;
    winners.forEach((w, i) => { w.stack += share + (i === 0 ? rem : 0); });
    const names = winners.map(w => w.name).join('、');
    toast(names + ' 赢得底池 ' + fmtInt(total) + ' 筹码（' + fmtMoney(total) + '）' + (rem ? '，零头 ' + rem + ' 给 ' + winners[0].name : ''));
    playTick(total);
  }
  state.players.forEach(p => { p.bet = 0; p.folded = false; });
  state.pot = 0;
  state.potChips = [];
  state.lastBets = [];
  state.hand++;
  state.dealerIndex = (state.dealerIndex + 1) % state.players.length;
  state.activeIndex = state.dealerIndex;
  save();
  renderTable();
  layout();
  closeSettle();
}

function endGame() {
  state.phase = 'setup';
  save();
  closeSettle();
  showScreen('setup');
  renderSetup();
  toast('本局已结束，进度已保存');
}

function exitGame() {
  if (!confirm('退出对局？当前进度会保留，下次打开可继续。')) return;
  closeSheet();
  state.phase = 'setup';
  save();
  showScreen('setup');
  renderSetup();
}

/* ============================================================
   设置面板
   ============================================================ */
function openSettings() {
  $('#set-rate').value = state.rate;
  $('#set-denoms').value = state.denoms.join(',');
  $('#set-sound').checked = state.soundOn;
  $('#settings').classList.add('open');
  $('#settings-backdrop').classList.add('open');
}
function closeSettings() {
  $('#settings').classList.remove('open');
  $('#settings-backdrop').classList.remove('open');
}
function saveSettings() {
  const rate = parseFloat($('#set-rate').value);
  if (!(rate > 0)) { toast('请输入有效汇率'); return; }
  const denoms = $('#set-denoms').value.split(/[,，、\s]+/)
    .map(s => parseInt(s, 10)).filter(v => Number.isFinite(v) && v > 0);
  if (denoms.length < 1) { toast('至少一个筹码面额'); return; }
  state.rate = rate;
  state.denoms = [...new Set(denoms)].sort((a, b) => a - b);
  state.soundOn = $('#set-sound').checked;
  save();
  renderTable();
  if (currentSheetPid) {
    const p = state.players.find(x => x.id === currentSheetPid);
    if (p) renderSheet(p);
  }
  closeSettings();
  toast('设置已保存');
}
function resetAll() {
  if (!confirm('确定重置所有数据？对局与设置将全部清空。')) return;
  resetStorage();
  state = newState();
  closeSettings();
  closeSheet();
  showScreen('setup');
  renderSetup();
  toast('已重置');
}

/* ============================================================
   设置页
   ============================================================ */
function renderSetup() {
  const saved = load();
  const hasOld = !!(saved && saved.phase === 'table' && saved.players && saved.players.length);
  $('#btn-clear').classList.toggle('hidden', !hasOld);
  $('#rate-input').value = state.rate;

  const list = $('#player-list');
  list.innerHTML = '';
  state.players.forEach((p, i) => {
    const row = document.createElement('div');
    row.className = 'player-row';
    row.innerHTML = `
      <span class="dot" style="--pc:${PALETTE[i % PALETTE.length]}"></span>
      <input class="p-name" maxlength="8" value="${esc(p.name)}" data-i="${i}" placeholder="昵称">
      <input class="p-buyin" type="number" min="1" max="100000000" value="${p.buyin}" data-i="${i}">
      <span class="p-money" data-i="${i}"></span>
      <button class="p-del" data-i="${i}" ${state.players.length <= 2 ? 'disabled' : ''}>✕</button>`;
    list.appendChild(row);
  });
  updateMoneyPreviews();
}

function updateMoneyPreviews() {
  const rate = parseFloat($('#rate-input').value) || 100;
  $('#rate-preview').textContent =
    '即 ' + rate + ' 筹码 = ¥1 · 买入 1000 筹码 = ' +
    '¥' + (1000 / rate).toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  $$('#player-list .p-money').forEach(el => {
    const i = +el.dataset.i;
    el.textContent = fmtMoney(state.players[i].buyin);
  });
}

function setPlayerCount(n) {
  n = clamp(n, 2, 9);
  while (state.players.length < n) {
    state.players.push({ id: uid(), name: '玩家' + (state.players.length + 1), buyin: 1000, totalBuyin: 1000, stack: 1000, bet: 0, folded: false });
  }
  if (state.players.length > n) state.players.length = n;
  renderSetup();
}

function startGame() {
  const rate = parseFloat($('#rate-input').value);
  if (!(rate > 0)) { toast('请输入有效汇率'); return; }
  if (state.players.length < 2) { toast('至少需要 2 位玩家'); return; }
  state.rate = rate;
  state.players.forEach(p => {
    p.buyin = Math.max(1, Math.round(p.buyin));
    p.totalBuyin = p.buyin;
    p.stack = p.buyin;
    p.bet = 0;
    p.folded = false;
  });
  state.phase = 'table';
  state.pot = 0; state.potChips = []; state.lastBets = [];
  state.hand = 1; state.activeIndex = 0; state.dealerIndex = 0;
  state.rotation = 0; state.demo = false;
  currentSheetPid = null;
  $('#seats').innerHTML = '';
  save();
  showScreen('table');
  renderTable();
  layout();
  if (!localStorage.getItem('poker-scorer-hint')) {
    try { localStorage.setItem('poker-scorer-hint', '1'); } catch (e) { /* 忽略 */ }
    setTimeout(() => toast('点击任意座位即可下注'), 600);
  }
}

/* 示例对局（用于预览 / 演示） */
function buildDemo() {
  const s = newState();
  s.phase = 'table';
  s.demo = true;
  s.hand = 3;
  s.players = [
    { id: uid(), name: '小北', buyin: 1000, totalBuyin: 1000, stack: 640, bet: 120, folded: false },
    { id: uid(), name: '阿杰', buyin: 1000, totalBuyin: 1000, stack: 850, bet: 60, folded: false },
    { id: uid(), name: '老张', buyin: 2000, totalBuyin: 2000, stack: 1730, bet: 150, folded: false },
    { id: uid(), name: '莉莉', buyin: 1000, totalBuyin: 1000, stack: 1000, bet: 0, folded: true }
  ];
  s.pot = 330;
  s.potChips = [10, 25, 50, 100, 10, 25, 100, 10];
  s.activeIndex = 1;
  s.dealerIndex = 2;
  s.rotation = 0;
  return s;
}

function startDemo() {
  state = buildDemo();
  currentSheetPid = null;
  $('#seats').innerHTML = '';
  showScreen('table');
  renderTable();
  layout();
}

/* ============================================================
   事件绑定
   ============================================================ */
function bindEvents() {
  /* 设置页 */
  $('#btn-start').addEventListener('click', startGame);
  $('#btn-add-player').addEventListener('click', () => {
    if (state.players.length >= 9) { toast('最多 9 人'); return; }
    setPlayerCount(state.players.length + 1);
  });
  $('#btn-demo').addEventListener('click', startDemo);
  $('#btn-clear').addEventListener('click', () => {
    if (confirm('清空旧对局，开始全新设置？')) { resetStorage(); state = newState(); renderSetup(); }
  });
  $('#quick-btns').addEventListener('click', ev => {
    const b = ev.target.closest('.quick-btn');
    if (b) setPlayerCount(+b.dataset.n);
  });
  $('#player-list').addEventListener('input', ev => {
    const t = ev.target;
    if (t.classList.contains('p-name')) {
      const i = +t.dataset.i;
      state.players[i].name = t.value.trim() || ('玩家' + (i + 1));
    } else if (t.classList.contains('p-buyin')) {
      const i = +t.dataset.i;
      const v = parseInt(t.value, 10);
      if (Number.isFinite(v) && v >= 1) {
        state.players[i].buyin = v;
        updateMoneyPreviews();
      }
    }
  });
  $('#player-list').addEventListener('click', ev => {
    const b = ev.target.closest('.p-del');
    if (b && !b.disabled && state.players.length > 2) {
      state.players.splice(+b.dataset.i, 1);
      renderSetup();
    }
  });
  $('#rate-input').addEventListener('input', updateMoneyPreviews);

  /* 牌桌面 */
  $('#btn-settings').addEventListener('click', openSettings);
  $('#btn-rotate').addEventListener('click', () => {
    state.rotation = (state.rotation + 90) % 360;
    save();
    layout();
  });
  $('#btn-settle').addEventListener('click', openSettle);
  $('#btn-exit').addEventListener('click', exitGame);
  $('#prev-player').addEventListener('click', () => moveTurn(-1));
  $('#next-player').addEventListener('click', () => moveTurn(1));

  /* 下注面板 */
  $('#sheet-close').addEventListener('click', closeSheet);
  $('#sheet-backdrop').addEventListener('click', closeSheet);
  $('#act-allin').addEventListener('click', () => currentSheetPid && allIn(currentSheetPid));
  $('#act-undo').addEventListener('click', () => currentSheetPid && undoBet(currentSheetPid));
  $('#act-fold').addEventListener('click', () => currentSheetPid && toggleFold(currentSheetPid));
  $('#act-dealer').addEventListener('click', () => currentSheetPid && setDealer(currentSheetPid));
  $('#act-rebuy').addEventListener('click', () => currentSheetPid && rebuy(currentSheetPid));

  /* 结算面板 */
  $('#btn-settle-confirm').addEventListener('click', confirmSettle);
  $('#btn-settle-end').addEventListener('click', endGame);
  $('#settle-close').addEventListener('click', closeSettle);
  $('#settle-backdrop').addEventListener('click', closeSettle);
  $('#btn-settle-all').addEventListener('click', () => {
    settleWinners = new Set(state.players.filter(p => !p.folded).map(p => p.id));
    renderSettle();
  });

  /* 设置面板 */
  $('#btn-set-save').addEventListener('click', saveSettings);
  $('#btn-set-reset').addEventListener('click', resetAll);
  $('#settings-close').addEventListener('click', closeSettings);
  $('#settings-backdrop').addEventListener('click', closeSettings);
}

/* ============================================================
   初始化
   ============================================================ */
function init() {
  bindEvents();

  const qs = location.search || (location.hash ? location.hash.slice(1) : '');
  const params = new URLSearchParams(qs);
  let saved = null;
  if (params.has('demo') || params.has('sheet') || params.has('settle')) {
    state = buildDemo();
  } else {
    saved = normalize(load());
    state = saved && saved.phase === 'table' ? saved : (saved && saved.phase === 'setup' ? saved : newState());
  }

  if (state.phase === 'table') {
    showScreen('table');
    renderTable();
    layout();
    if (params.has('sheet')) {
      const idx = clamp(parseInt(params.get('sheet'), 10) || 0, 0, state.players.length - 1);
      setTimeout(() => onSeatTap(state.players[idx].id), 400);
    }
    if (params.has('settle')) setTimeout(openSettle, 400);
  } else {
    showScreen('setup');
    renderSetup();
  }

  window.addEventListener('resize', layout);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', layout);

  /* PWA：离线缓存（仅 https / localhost） */
  if ('serviceWorker' in navigator &&
      (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* 忽略 */ });
  }

  /* 调试：把布局信息写入 DOM，便于无头验证 */
  if (params.has('debug')) {
    if (params.has('bet')) {
      /* 自动触发一次下注，验证飞行动画元素 */
      setTimeout(() => { doBet(state.players[0].id, 10); }, 600);
    }
    setTimeout(() => {
      const rectOf = id => {
        const el = $(id);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
      };
      const info = {
        vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio,
        doc: [document.documentElement.scrollWidth, document.documentElement.scrollHeight],
        area: rectOf('#table-area'), felt: rectOf('#felt'), pot: rectOf('#pot'),
        fxCount: $('#fx-layer').children.length,
        potCount: $('#pot-count').textContent,
        seats: $$('.seat').map(el => {
          const r = el.getBoundingClientRect();
          const body = el.querySelector('.seat-body');
          const br = body ? body.getBoundingClientRect() : null;
          return {
            rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
            bodyRect: br ? [Math.round(br.left), Math.round(br.top), Math.round(br.width), Math.round(br.height)] : null,
            inline: el.style.transform,
            computed: getComputedStyle(el).transform
          };
        })
      };
      const d = document.createElement('pre');
      d.id = 'debug-info';
      d.textContent = JSON.stringify(info);
      document.body.appendChild(d);
    }, 900);
  }
}

init();
