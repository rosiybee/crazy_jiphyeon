'use strict';
// 맵별 특수 기믹 (복합기 / 로봇청소기 / 댄스플로어) - 서버 판정
const CONFIG = require('../shared/config');
const MAPS = require('../shared/maps');
const C = require('./collision');
const { moveBalloon, DIRS4 } = require('./balloon');

function createGimmick(g) {
  const type = g.map.gimmick || null; // 점심시간/회식은 특수 기믹 없음
  const cfg = type ? CONFIG.GIMMICKS[type] : null;
  const gm = { type, cfg, phase: 'idle', nextAt: 0, phaseEnd: 0, data: null, count: 0 };
  if (type === 'office') gm.printers = g.map.furniture.filter(f => f.type === 'printer');
  if (type === 'club') gm.patterns = MAPS.dancePatterns(g.map);
  return gm;
}

function startGimmick(g) {
  if (!g.gimmick.type) return;
  g.gimmick.nextAt = g.now + g.gimmick.cfg.period;
  g.gimmick.phase = 'idle';
}

function prepare(g, gm) {
  if (gm.type === 'office') {
    const pr = gm.printers[gm.count % gm.printers.length];
    gm.data = { x0: Math.max(0, pr.x - 1), y0: Math.max(0, pr.y - 1), x1: Math.min(g.W - 1, pr.x + pr.w), y1: Math.min(g.H - 1, pr.y + pr.h), px: pr.x, py: pr.y };
  } else if (gm.type === 'weekend') {
    const free = [];
    for (let y = 0; y < g.H; y++) for (let x = 0; x < g.W; x++) {
      if (!C.isSolid(g, x, y) && !g.balloonAt.has(C.key(g, x, y)) && !g.isDanger(x, y)) free.push([x, y]);
    }
    const [x, y] = free.length ? free[Math.floor(g.rng() * free.length)] : [7, 6];
    gm.data = { x, y, dir: Math.floor(g.rng() * 4), nextStep: 0 };
  } else if (gm.type === 'club') {
    gm.data = { cells: gm.patterns[gm.count % gm.patterns.length] };
    gm.cellSet = new Set(gm.data.cells.map(([x, y]) => C.key(g, x, y)));
  }
}

function vacuumStep(g, gm) {
  const v = gm.data;
  // 진행 방향 우선, 막혔으면 다른 방향 (역방향은 마지막)
  const order = [v.dir];
  const others = [0, 1, 2, 3].filter(d => d !== v.dir);
  for (let i = others.length - 1; i > 0; i--) { const j = Math.floor(g.rng() * (i + 1)); [others[i], others[j]] = [others[j], others[i]]; }
  const rev = { 0: 1, 1: 0, 2: 3, 3: 2 }[v.dir];
  others.sort((a, b) => (a === rev) - (b === rev));
  if (g.rng() < 0.15) order.length = 0; // 가끔 방향 전환
  order.push(...others);
  for (const d of order) {
    const [dx, dy] = DIRS4[d];
    const nx = v.x + dx, ny = v.y + dy;
    if (C.isSolid(g, nx, ny)) continue;
    const b = g.balloonAt.get(C.key(g, nx, ny));
    if (b) {
      const tx = nx + dx, ty = ny + dy;
      if (!C.balloonCanEnter(g, tx, ty)) continue; // 밀 수 없으면 다른 방향
      moveBalloon(g, b, tx, ty);
      g.emit({ e: 'bmove', id: b.id, from: [nx, ny], to: [tx, ty], kind: 'push' });
    }
    v.x = nx; v.y = ny; v.dir = d;
    return;
  }
}

function updateGimmick(g) {
  const gm = g.gimmick;
  const cfg = gm.cfg;
  if (!gm.type) return;
  // 위험 구역 경고가 시작되는 마지막 구간에는 새 기믹을 발동하지 않는다 (경고 표시와 혼동 방지)
  const quiet = g.timeLeft() - cfg.warn <= CONFIG.DANGER_STEPS_MS[0] + CONFIG.DANGER_WARN_MS;
  if (gm.phase === 'idle' && quiet) return;
  if (gm.phase === 'idle' && g.now >= gm.nextAt - cfg.warn) {
    gm.phase = 'warn';
    gm.phaseEnd = gm.nextAt;
    prepare(g, gm);
    g.emit({ e: 'gimmick', phase: 'warn', type: gm.type });
  } else if (gm.phase === 'warn' && g.now >= gm.phaseEnd) {
    gm.phase = 'active';
    gm.phaseEnd = g.now + cfg.duration;
    if (gm.type === 'weekend') gm.data.nextStep = g.now + cfg.stepMs;
    g.emit({ e: 'gimmick', phase: 'active', type: gm.type });
  } else if (gm.phase === 'active') {
    if (gm.type === 'weekend' && g.now >= gm.data.nextStep) {
      gm.data.nextStep += cfg.stepMs;
      vacuumStep(g, gm);
    }
    if (g.now >= gm.phaseEnd) {
      gm.phase = 'idle';
      gm.count++;
      gm.nextAt = gm.nextAt + cfg.period;
      gm.cellSet = null;
      g.emit({ e: 'gimmick', phase: 'end', type: gm.type });
    }
  }
}

// 댄스플로어 이동속도 배율
function speedBoostAt(g, x, y) {
  const gm = g.gimmick;
  if (gm.type !== 'club' || gm.phase !== 'active' || !gm.cellSet) return 1;
  return gm.cellSet.has(C.key(g, x, y)) ? gm.cfg.boost : 1;
}

function gimmickSnapshot(g) {
  const gm = g.gimmick;
  if (!gm.type) return null;
  const s = { type: gm.type, phase: gm.phase, left: Math.max(0, (gm.phase === 'idle' ? gm.nextAt - gm.cfg.warn : gm.phaseEnd) - g.now) };
  if (gm.phase !== 'idle' && gm.data) {
    if (gm.type === 'office') s.area = gm.data;
    if (gm.type === 'weekend') { s.vx = gm.data.x; s.vy = gm.data.y; s.vd = gm.data.dir; }
    if (gm.type === 'club') s.cells = gm.data.cells;
  }
  return s;
}

module.exports = { createGimmick, startGimmick, updateGimmick, speedBoostAt, gimmickSnapshot };
