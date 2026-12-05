'use strict';
// 아이템 생성, 획득, 사용 처리 (모두 서버 판정)
const CONFIG = require('../shared/config');
const CONST = require('../shared/constants');
const C = require('./collision');
const { moveBalloon } = require('./balloon');

function rollItem(rng) {
  const w = CONFIG.ITEM_WEIGHTS;
  let total = 0;
  for (const k in w) total += w[k];
  let r = rng() * total;
  for (const k in w) { r -= w[k]; if (r < 0) return k; }
  return 'balloon';
}

function spawnItem(g, x, y, type) {
  const k = C.key(g, x, y);
  if (g.items.has(k)) return null;
  const it = { id: ++g.seq, x, y, type, expireAt: g.now + CONFIG.ITEM_FIELD_MS };
  g.items.set(k, it);
  g.emit({ e: 'item', id: it.id, x, y, type });
  return it;
}

// 물줄기가 사라진 뒤 대기 중인 아이템 등장
function updatePendingItems(g) {
  if (!g.pendingItems.length) return;
  const rest = [];
  for (const p of g.pendingItems) {
    if (g.flames.has(p.k)) { rest.push(p); continue; }
    if (!g.isDanger(p.x, p.y)) spawnItem(g, p.x, p.y, p.type);
  }
  g.pendingItems = rest;
}

function updateItemExpiry(g) {
  for (const [k, it] of g.items) {
    if (it.expireAt <= g.now) { g.items.delete(k); g.emit({ e: 'itemGone', id: it.id, x: it.x, y: it.y }); }
  }
}

function tryPickup(g, p) {
  const x = Math.round(p.x), y = Math.round(p.y);
  const k = C.key(g, x, y);
  const it = g.items.get(k);
  if (!it) return false;
  let ok = false;
  switch (it.type) {
    case 'balloon': if (p.maxBalloons < CONFIG.BALLOONS_MAX) { p.maxBalloons++; ok = true; } break;
    case 'water': if (p.power < CONFIG.POWER_MAX) { p.power++; ok = true; } break;
    case 'coffee':
      if (p.speed < CONFIG.SPEED_MAX - 1e-9) { p.speed = Math.min(CONFIG.SPEED_MAX, p.speed + CONFIG.SPEED_STEP); ok = true; }
      break;
    case 'helmet': if (!p.helmet) { p.helmet = true; ok = true; } break;
    default: {
      const idx = p.slots.indexOf(null);
      if (idx >= 0) { p.slots[idx] = it.type; ok = true; }
      else if (g.now - (p.lastFullMsg || -1e9) > 1500) {
        p.lastFullMsg = g.now;
        g.emit({ e: 'toast', to: p.id, key: 'slotsFull' });
      }
    }
  }
  if (!ok) return false;
  g.items.delete(k); // 같은 틱 중복 획득 방지: 즉시 제거
  g.emit({ e: 'pickup', id: it.id, pid: p.id, type: it.type, x, y });
  return true;
}

function frontBalloon(g, p) {
  const d = CONST.DIRS[p.facing] || [0, 1];
  const x = Math.round(p.x) + d[0], y = Math.round(p.y) + d[1];
  if (!C.inBounds(g, x, y)) return null;
  return { b: g.balloonAt.get(C.key(g, x, y)), d };
}

function kick(g, p) {
  const fb = frontBalloon(g, p);
  if (!fb || !fb.b) return false;
  const { b, d } = fb;
  let tx = b.x, ty = b.y;
  while (C.balloonCanEnter(g, tx + d[0], ty + d[1])) { tx += d[0]; ty += d[1]; }
  if (tx === b.x && ty === b.y) return false;
  const from = [b.x, b.y];
  moveBalloon(g, b, tx, ty);
  g.emit({ e: 'bmove', id: b.id, from, to: [tx, ty], kind: 'kick' });
  return true;
}

function throwBalloon(g, p) {
  const fb = frontBalloon(g, p);
  if (!fb || !fb.b) return false;
  const { b, d } = fb;
  for (let k = CONFIG.GLOVE_RANGE; k >= 1; k--) {
    const tx = b.x + d[0] * k, ty = b.y + d[1] * k;
    if (C.balloonCanEnter(g, tx, ty)) {
      const from = [b.x, b.y];
      moveBalloon(g, b, tx, ty);
      g.emit({ e: 'bmove', id: b.id, from, to: [tx, ty], kind: 'throw' });
      return true;
    }
  }
  return false;
}

function useItem(g, p) {
  if (g.phase !== 'playing' || p.state === 'dead') return false;
  const type = p.slots[p.sel];
  let ok = false;
  if (type) {
    if (type === 'needle') {
      if (p.state === 'trapped') {
        p.state = 'alive';
        p.invUntil = Math.max(p.invUntil, g.now + CONFIG.RESCUE_INVINCIBLE_MS);
        g.emit({ e: 'escape', pid: p.id });
        ok = true;
      }
    } else if (p.state === 'alive') {
      if (type === 'shoes') ok = kick(g, p);
      else if (type === 'glove') ok = throwBalloon(g, p);
      else if (type === 'energy') { p.energyUntil = g.now + CONFIG.ENERGY_MS; ok = true; }
      else if (type === 'leave') { p.invUntil = Math.max(p.invUntil, g.now + CONFIG.LEAVE_MS); ok = true; }
    }
  }
  if (ok) {
    p.slots[p.sel] = null;
    g.emit({ e: 'use', pid: p.id, type });
  } else if (g.now - (p.lastFailMsg || -1e9) > 800) {
    p.lastFailMsg = g.now;
    g.emit({ e: 'toast', to: p.id, key: 'itemUnusable' });
  }
  return ok;
}

// 탈락 시 보유 사용형 아이템 일부를 주변 빈칸에 드롭
function dropItemsOnDeath(g, p) {
  const owned = p.slots.filter(Boolean);
  p.slots = [null, null, null];
  if (!owned.length) return;
  const n = Math.ceil(owned.length * CONFIG.DEATH_DROP_RATIO);
  const cx = Math.round(p.x), cy = Math.round(p.y);
  const cells = [];
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    const x = cx + dx, y = cy + dy;
    if (C.isSolid(g, x, y)) continue;
    const k = C.key(g, x, y);
    if (g.balloonAt.has(k) || g.items.has(k) || g.flames.has(k) || g.isDanger(x, y)) continue;
    cells.push([x, y, Math.abs(dx) + Math.abs(dy) + g.rng()]);
  }
  cells.sort((a, b) => a[2] - b[2]);
  for (let i = 0; i < n && i < cells.length; i++) spawnItem(g, cells[i][0], cells[i][1], owned[i]);
}

module.exports = { rollItem, spawnItem, updatePendingItems, updateItemExpiry, tryPickup, useItem, dropItemsOnDeath, kick, throwBalloon };
