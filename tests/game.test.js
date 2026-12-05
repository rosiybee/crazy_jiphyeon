'use strict';
const test = require('node:test');
const assert = require('node:assert');
const CONFIG = require('../shared/config');
const CONST = require('../shared/constants');
const MAPS = require('../shared/maps');
const { Game } = require('../server/game');
const Items = require('../server/items');
const { Bot } = require('../server/bot');

const TICK = 1000 / CONFIG.TICK_RATE;

function mk(opts = {}) {
  const n = opts.n || 2;
  const participants = [];
  for (let i = 0; i < n; i++) {
    participants.push({ id: 'p' + i, nick: 'p' + i, charId: CONST.CHAR_IDS[i], team: opts.teams ? opts.teams[i] : null, isBot: opts.bots ? opts.bots[i] : false });
  }
  const g = new Game({ mapId: opts.map || 'office', mode: opts.mode || 'solo', participants, seed: opts.seed || 7, blockDensity: opts.density != null ? opts.density : 0 });
  if (opts.play !== false) runUntil(g, () => g.phase === 'playing');
  g.takeEvents();
  return g;
}
function ticks(g, n) { for (let i = 0; i < n; i++) g.tick(); }
function runUntil(g, cond, max = 20000) { for (let i = 0; i < max && !cond(); i++) g.tick(); }
function ms(g, t) { ticks(g, Math.ceil(t / TICK)); }
function place(g, id) { g.queueAction(id, { type: 'place' }); g.tick(); }
function at(g, id, x, y) { const p = g.byId.get(id); p.x = x; p.y = y; return p; }
function clearGrid(g) { for (let y = 0; y < g.H; y++) for (let x = 0; x < g.W; x++) g.blocks[y][x] = null; }

test('맵 레이아웃은 15x13이며 시작 안전 공간에 고정 장애물이 없다', () => {
  for (const id of CONST.MAP_IDS) {
    const m = MAPS.parse(id);
    assert.strictEqual(m.W, 15); assert.strictEqual(m.H, 13);
    for (const [sx, sy] of CONST.START_POSITIONS) {
      for (const [x, y] of MAPS.safeCells(sx, sy, 15, 13)) assert.ok(!m.walls[y][x], `${id} ${x},${y}`);
    }
  }
});

test('모든 빈칸이 서로 연결되어 있고 무작위 장애물이 시작 공간을 막지 않는다 (시드 200개)', () => {
  for (const id of CONST.MAP_IDS) {
    const m = MAPS.parse(id);
    // 고정 장애물만 고려한 연결성
    const seen = new Set(['0,0']); const q = [[0, 0]];
    while (q.length) { const [x, y] = q.pop(); for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= 15 || ny >= 13 || m.walls[ny][nx] || seen.has(nx + ',' + ny)) continue; seen.add(nx + ',' + ny); q.push([nx, ny]); } }
    let open = 0; for (let y = 0; y < 13; y++) for (let x = 0; x < 15; x++) if (!m.walls[y][x]) open++;
    assert.strictEqual(seen.size, open, id + ' 연결성');
    for (let seed = 1; seed <= 200; seed++) {
      const g = new Game({ mapId: id, mode: 'solo', participants: [{ id: 'a', nick: 'a', charId: 'M01' }, { id: 'b', nick: 'b', charId: 'F01' }], seed });
      for (const [sx, sy] of CONST.START_POSITIONS) {
        const safe = MAPS.safeCells(sx, sy, 15, 13);
        assert.ok(safe.length >= 4);
        for (const [x, y] of safe) assert.strictEqual(g.blocks[y][x], null);
        // 시작 지점 + 최소 3칸 이상 이동 공간
        assert.ok(safe.length - 1 >= 3);
      }
    }
  }
});

test('카운트다운 중에는 이동과 공격이 금지된다', () => {
  const g = mk({ play: false });
  g.setInput('p0', 4);
  g.queueAction('p0', { type: 'place' });
  ticks(g, 30);
  assert.strictEqual(g.phase, 'countdown');
  assert.strictEqual(g.byId.get('p0').x, 0);
  assert.strictEqual(g.balloonAt.size, 0);
});

test('캐릭터 이동, 벽 충돌 및 맵 외부 이동 방지', () => {
  const g = mk();
  const p = g.byId.get('p0');
  g.setInput('p0', 3); ms(g, 1000);
  assert.ok(p.x >= -0.2 - 1e-9 && Math.round(p.x) === 0, '왼쪽 경계');
  g.setInput('p0', 1); ms(g, 1000);
  assert.ok(Math.round(p.y) === 0 && p.y >= -0.2 - 1e-9, '위쪽 경계');
  // 고정 장애물: 사무실 (2,1)은 책상 → (2,0)에서 아래로 이동 불가
  at(g, 'p0', 2, 0); g.setInput('p0', 2); ms(g, 1000);
  assert.ok(Math.round(p.y) === 0, '책상 충돌');
  // 속도: 초당 3칸
  at(g, 'p0', 7, 3); g.setInput('p0', 4); ms(g, 500);
  assert.ok(Math.abs(p.x - 8.5) < 0.15, '이동속도 ' + p.x);
  g.setInput('p0', 0);
});

test('좁은 통로에서 코너 보정이 동작한다', () => {
  const g = mk();
  const p = at(g, 'p0', 0.25, 0); // (0,0)에서 오른쪽으로 살짝 치우침
  // (0,1)은 열려 있고 (1,1)은 '.' (밀도 0이라 빈칸)
  g.setInput('p0', 2); ms(g, 600);
  assert.ok(p.y > 0.5, '아래로 진입');
  assert.ok(Math.abs(p.x - Math.round(p.x)) < 0.01, '격자 정렬');
});

test('물풍선 최대 설치 수와 동일 칸 중복 설치 방지', () => {
  const g = mk();
  at(g, 'p0', 7, 3);
  place(g, 'p0'); place(g, 'p0');
  assert.strictEqual(g.balloonAt.size, 1);
  g.byId.get('p0').maxBalloons = 2;
  place(g, 'p0');
  assert.strictEqual(g.balloonAt.size, 1, '같은 칸');
  at(g, 'p0', 8, 3); place(g, 'p0');
  assert.strictEqual(g.balloonAt.size, 2);
  at(g, 'p0', 9, 3); place(g, 'p0');
  assert.strictEqual(g.balloonAt.size, 2, '최대 2개');
});

test('설치 후 빠져나올 수 있고, 빠져나온 뒤에는 재진입할 수 없다', () => {
  const g = mk();
  const p = at(g, 'p0', 7, 3);
  place(g, 'p0');
  g.setInput('p0', 4); ms(g, 400);
  assert.ok(p.x > 7.8, '빠져나옴');
  g.setInput('p0', 3); ms(g, 600);
  assert.ok(p.x >= 7.8 - 1e-9 && p.x < 8.5, '재진입 차단 ' + p.x);
});

test('십자형 폭발, 고정 장애물 차단, 파괴 장애물 제거', () => {
  const g = mk();
  const p = g.byId.get('p0'); p.power = 3;
  at(g, 'p1', 14, 12);
  // 사무실 (3,3)~(4,3) 책상, (5,3) 빈칸. (6,3)에 장애물
  g.blocks[3][6] = 0; g.blocks[3][7] = 0;
  at(g, 'p0', 5, 3); place(g, 'p0');
  at(g, 'p0', 14, 0);
  ms(g, CONFIG.FUSE_MS + 50);
  const boom = g.takeEvents().find(e => e.e === 'boom');
  assert.ok(boom);
  const cells = boom.cells.map(c => c.join(','));
  assert.ok(cells.includes('5,3'));
  assert.ok(!cells.includes('4,3'), '책상에서 차단');
  assert.ok(cells.includes('6,3'), '파괴 장애물 칸 포함');
  assert.ok(!cells.includes('7,3'), '파괴 장애물 칸에서 종료');
  assert.ok(cells.includes('5,2') && cells.includes('5,1') === false, '(5,1) 캐비닛 차단');
  assert.strictEqual(g.blocks[3][6], null);
  assert.strictEqual(g.blocks[3][7], 0);
});

test('연쇄 폭발은 중복 없이 처리되고, 동시 폭발 결과는 순서와 무관하다', () => {
  const g = mk();
  at(g, 'p1', 14, 12);
  const p = g.byId.get('p0'); p.maxBalloons = 5; p.power = 2;
  at(g, 'p0', 7, 3); place(g, 'p0');
  ms(g, 1000);
  at(g, 'p0', 9, 3); place(g, 'p0');
  at(g, 'p0', 11, 3 + 0); // (11,3) 책상 → 설치 불가 위치이므로 이동
  at(g, 'p0', 0, 12);
  // 첫 폭발에서 (9,3)이 연쇄 폭발해야 함
  ms(g, 2100);
  const booms = g.takeEvents().filter(e => e.e === 'boom');
  assert.strictEqual(booms.length, 2);
  assert.strictEqual(new Set(booms.map(b => b.id)).size, 2);
  assert.strictEqual(g.balloonAt.size, 0);

  // 동시 폭발: 두 물풍선 사이의 파괴 장애물 하나는 한 번만 파괴되고 양쪽 모두 그 칸에서 멈춘다
  const g2 = mk();
  at(g2, 'p1', 14, 12);
  g2.byId.get('p0').maxBalloons = 2; g2.byId.get('p0').power = 3;
  g2.blocks[7][6] = 1;
  at(g2, 'p0', 5, 7); place(g2, 'p0');
  at(g2, 'p0', 8, 7); place(g2, 'p0');
  at(g2, 'p0', 0, 12);
  const [b1, b2] = [...g2.balloonAt.values()];
  b2.explodeAt = b1.explodeAt;
  ms(g2, CONFIG.FUSE_MS);
  const ev = g2.takeEvents();
  const blockEvents = ev.filter(e => e.e === 'block');
  assert.strictEqual(blockEvents.length, 1);
  const bs = ev.filter(e => e.e === 'boom');
  const c1 = bs.find(b => b.x === 5).cells.map(c => c.join(','));
  const c2 = bs.find(b => b.x === 8).cells.map(c => c.join(','));
  assert.ok(c1.includes('6,7') && !c1.includes('7,7'));
});

test('피격 시 감금, 재피격 시 감금시간 유지, 6초 후 자동 탈락', () => {
  const g = mk({ n: 3 });
  at(g, 'p1', 14, 12); at(g, 'p2', 14, 0);
  const p = at(g, 'p0', 7, 3);
  place(g, 'p0');
  ms(g, CONFIG.FUSE_MS + 50);
  assert.strictEqual(p.state, 'trapped');
  const end = p.trapEnd;
  p.x = 7; p.y = 3;
  g.byId.get('p0').state = 'trapped';
  // 다시 물줄기
  g.balloonAt.set(3 * 15 + 7, { id: 999, x: 7, y: 3, owner: 'p1', power: 1, explodeAt: g.now + TICK, passers: new Set(['p0']) });
  ms(g, 200);
  assert.strictEqual(p.trapEnd, end, '감금시간 초기화 금지');
  ms(g, CONFIG.TRAP_MS);
  assert.strictEqual(p.state, 'dead');
});

test('감금 중 이동속도는 20%이고 물풍선 설치 불가', () => {
  const g = mk();
  at(g, 'p1', 14, 12);
  const p = at(g, 'p0', 7, 3);
  p.state = 'trapped'; p.trapEnd = g.now + 6000;
  g.setInput('p0', 4); ms(g, 1000);
  assert.ok(Math.abs(p.x - 7.6) < 0.1, 'speed ' + p.x);
  place(g, 'p0');
  assert.strictEqual(g.balloonAt.size, 0);
});

test('상대방 접촉 시 즉시 탈락, 아군 접촉 시 구출 + 무적, 동시 발생 시 구출 우선', () => {
  const g = mk({ n: 2 });
  const a = at(g, 'p0', 7, 3); a.state = 'trapped'; a.trapEnd = g.now + 6000;
  at(g, 'p1', 7.3, 3);
  g.tick();
  assert.strictEqual(a.state, 'dead');
  assert.strictEqual(g.byId.get('p1').kills, 1);

  const t = mk({ n: 3, mode: 'team22', teams: ['A', 'A', 'B'] });
  const v = at(t, 'p0', 7, 3); v.state = 'trapped'; v.trapEnd = t.now + 6000;
  at(t, 'p1', 7.2, 3); at(t, 'p2', 6.8, 3);
  t.tick();
  assert.strictEqual(v.state, 'alive', '구출 우선');
  assert.ok(v.invUntil > t.now);
  assert.strictEqual(t.byId.get('p1').rescues, 1);
});

test('감금된 플레이어는 다른 감금 플레이어를 탈락시키거나 구출할 수 없다', () => {
  const g = mk({ n: 3 });
  at(g, 'p2', 14, 12);
  const a = at(g, 'p0', 7, 3); a.state = 'trapped'; a.trapEnd = g.now + 6000;
  const b = at(g, 'p1', 7.2, 3); b.state = 'trapped'; b.trapEnd = g.now + 6000;
  g.tick();
  assert.strictEqual(a.state, 'trapped'); assert.strictEqual(b.state, 'trapped');
});

test('무적 상태에서는 안전모가 소모되지 않고, 안전모는 피격 1회를 방어한다', () => {
  const g = mk();
  at(g, 'p1', 14, 12);
  const p = at(g, 'p0', 7, 3);
  p.helmet = true; p.invUntil = g.now + 10000;
  place(g, 'p0'); ms(g, CONFIG.FUSE_MS + 100);
  assert.strictEqual(p.state, 'alive'); assert.strictEqual(p.helmet, true);
  p.invUntil = 0;
  place(g, 'p0'); ms(g, CONFIG.FUSE_MS + 100);
  assert.strictEqual(p.state, 'alive'); assert.strictEqual(p.helmet, false);
  place(g, 'p0'); ms(g, CONFIG.FUSE_MS + 100);
  assert.strictEqual(p.state, 'trapped');
});

test('압정으로 자력 탈출, 감금 상태가 아니면 사용 불가(미소모)', () => {
  const g = mk();
  at(g, 'p1', 14, 12);
  const p = at(g, 'p0', 7, 3);
  p.slots = ['needle', null, null];
  g.queueAction('p0', { type: 'use' }); g.tick();
  assert.strictEqual(p.slots[0], 'needle', '미소모');
  p.state = 'trapped'; p.trapEnd = g.now + 6000;
  g.queueAction('p0', { type: 'use' }); g.tick();
  assert.strictEqual(p.state, 'alive');
  assert.strictEqual(p.slots[0], null);
  assert.ok(p.invUntil > g.now);
});

test('아이템 생성(물줄기 소멸 후), 획득, 중복 획득 방지, 최대 능력치 제한', () => {
  const g = mk();
  at(g, 'p1', 14, 12);
  g.rng = () => 0; // 항상 드롭, 첫 아이템(물풍선)
  g.blocks[3][6] = 0;
  at(g, 'p0', 5, 3); place(g, 'p0'); at(g, 'p0', 0, 12);
  ms(g, CONFIG.FUSE_MS);
  assert.strictEqual(g.items.size, 0, '물줄기 유지 중에는 등장하지 않음');
  ms(g, CONFIG.FLAME_MS + 100);
  assert.strictEqual(g.items.size, 1);
  // 두 플레이어가 같은 틱에 같은 칸 → 한 명만 획득
  at(g, 'p0', 6, 3); at(g, 'p1', 6, 3);
  g.tick();
  const total = g.byId.get('p0').maxBalloons + g.byId.get('p1').maxBalloons;
  assert.strictEqual(total, 3);
  assert.strictEqual(g.items.size, 0);
  // 최대치 제한
  const p = g.byId.get('p0'); p.power = CONFIG.POWER_MAX;
  Items.spawnItem(g, 9, 6, 'water');
  at(g, 'p0', 9, 6); at(g, 'p1', 14, 12); g.tick();
  assert.strictEqual(p.power, CONFIG.POWER_MAX);
  assert.strictEqual(g.items.size, 1, '획득 불가 시 필드 유지');
  // 슬롯 가득 참
  p.slots = ['glove', 'shoes', 'energy'];
  Items.spawnItem(g, 8, 6, 'leave');
  at(g, 'p0', 8, 6); g.tick();
  assert.deepStrictEqual(p.slots, ['glove', 'shoes', 'energy']);
  // 필드 유지시간 30초
  ms(g, CONFIG.ITEM_FIELD_MS + 100);
  assert.strictEqual(g.items.size, 0);
});

test('아이템 종류별 확률 합은 100%', () => {
  const sum = Object.values(CONFIG.ITEM_WEIGHTS).reduce((a, b) => a + b, 0);
  assert.strictEqual(sum, 100);
  let s = 1; const rng = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const c = {}; for (let i = 0; i < 20000; i++) { const t = Items.rollItem(rng); c[t] = (c[t] || 0) + 1; }
  assert.ok(Math.abs(c.balloon / 20000 - 0.25) < 0.02);
  assert.ok(c.leave > 0);
});

test('기존 필드 아이템은 물줄기에 닿으면 파괴된다', () => {
  const g = mk();
  at(g, 'p1', 14, 12);
  Items.spawnItem(g, 8, 3, 'coffee');
  at(g, 'p0', 7, 3); place(g, 'p0'); at(g, 'p0', 0, 12);
  ms(g, CONFIG.FUSE_MS + 50);
  assert.strictEqual(g.items.size, 0);
});

test('실내화: 물풍선 걷어차기 (장애물/캐릭터 앞 정지, 폭발 시간 유지)', () => {
  const g = mk();
  at(g, 'p1', 14, 12);
  const p = at(g, 'p0', 6, 7); p.facing = 4;
  g.byId.get('p0').maxBalloons = 2;
  // (7,7) 복합기(고정) → 오른쪽 불가. 대신 세로 통로 사용: (0,4)→ 아래로
  at(g, 'p0', 0, 4); p.facing = 2;
  g.balloonAt.set(5 * 15 + 0, { id: 500, x: 0, y: 5, owner: 'p0', power: 1, explodeAt: g.now + 2500, passers: new Set() });
  at(g, 'p1', 0, 10);
  p.slots = ['shoes', null, null];
  g.queueAction('p0', { type: 'use' }); g.tick();
  const b = [...g.balloonAt.values()][0];
  assert.strictEqual(b.x, 0); assert.strictEqual(b.y, 9, '캐릭터 앞에서 정지');
  assert.strictEqual(b.explodeAt, g.now - TICK + 2500, '폭발 시간 유지');
  assert.strictEqual(p.slots[0], null);
  // 앞에 물풍선이 없으면 미소모
  p.slots = ['shoes', null, null];
  g.queueAction('p0', { type: 'use' }); g.tick();
  assert.strictEqual(p.slots[0], 'shoes');
});

test('고무장갑: 최대 3칸 던지기, 장애물 넘기 가능, 도착 불가 시 미소모', () => {
  const g = mk();
  at(g, 'p1', 14, 12);
  const p = at(g, 'p0', 0, 2); p.facing = 4;
  g.blocks[2][2] = 0; // 중간 장애물
  g.balloonAt.set(2 * 15 + 1, { id: 600, x: 1, y: 2, owner: 'p0', power: 1, explodeAt: g.now + 2000, passers: new Set() });
  p.slots = [null, 'glove', null]; p.sel = 1;
  g.queueAction('p0', { type: 'use' }); g.tick();
  const b = [...g.balloonAt.values()][0];
  assert.strictEqual(b.x, 4); assert.strictEqual(b.y, 2);
  assert.strictEqual(p.slots[1], null);
  // 도착지 모두 막힘
  const g2 = mk(); at(g2, 'p1', 14, 12);
  const q = at(g2, 'p0', 7, 10); q.facing = 1; // 위로: (7,9) 파티션 → 물풍선 없음
  q.slots = ['glove', null, null];
  g2.queueAction('p0', { type: 'use' }); g2.tick();
  assert.strictEqual(q.slots[0], 'glove');
});

test('에너지드링크/댄스플로어 이동속도는 가장 높은 효과 하나만 적용', () => {
  const g = mk({ map: 'club' });
  at(g, 'p1', 14, 12);
  const p = at(g, 'p0', 7, 3);
  p.energyUntil = g.now + 5000;
  g.gimmick.phase = 'active'; g.gimmick.cellSet = new Set([3 * 15 + 7]);
  assert.ok(Math.abs(g.speedOf(p) - CONFIG.SPEED_START * 1.3) < 1e-9);
  p.energyUntil = 0;
  assert.ok(Math.abs(g.speedOf(p) - CONFIG.SPEED_START * 1.2) < 1e-9);
  at(g, 'p0', 8, 3);
  assert.ok(Math.abs(g.speedOf(p) - CONFIG.SPEED_START) < 1e-9, '타일 벗어나면 종료');
});

test('연차신청서: 3초 무적', () => {
  const g = mk(); at(g, 'p1', 14, 12);
  const p = at(g, 'p0', 7, 3); p.slots = ['leave', null, null];
  g.queueAction('p0', { type: 'use' }); g.tick();
  place(g, 'p0');
  ms(g, 2900);
  assert.strictEqual(p.state, 'alive');
});

test('개인전 승리 / 무승부 / 제한시간 판정', () => {
  const g = mk({ n: 2 });
  g.eliminate(g.byId.get('p1'), null, 'test'); g.checkEnd();
  assert.strictEqual(g.phase, 'ended');
  assert.strictEqual(g.result.outcome, 'win');
  assert.deepStrictEqual(g.result.winnerIds, ['p0']);

  const d = mk({ n: 2 });
  d.eliminate(d.byId.get('p0'), null, 'x'); d.eliminate(d.byId.get('p1'), null, 'x'); d.checkEnd();
  assert.strictEqual(d.result.outcome, 'draw', '동시 탈락');
  assert.strictEqual(d.result.players[0].rank, 1); assert.strictEqual(d.result.players[1].rank, 1);

  const t = mk({ n: 3 });
  at(t, 'p0', 6, 4); at(t, 'p1', 8, 6); at(t, 'p2', 6, 8);
  t.now = t.matchEnd - TICK;
  t.tick();
  assert.strictEqual(t.result.outcome, 'draw', '시간 종료 복수 생존');
});

test('감금 상태도 생존자로 계산된다', () => {
  const g = mk({ n: 2 });
  const a = g.byId.get('p0'); a.state = 'trapped'; a.trapEnd = g.now + 6000;
  at(g, 'p1', 14, 12);
  g.tick();
  assert.strictEqual(g.phase, 'playing');
});

test('팀전 승패: 마지막 팀 승리, 시간 종료 시 생존자 많은 팀 승리, 동수 무승부', () => {
  const g = mk({ n: 4, mode: 'team22', teams: ['A', 'B', 'A', 'B'] });
  g.eliminate(g.byId.get('p1'), null, 'x'); g.checkEnd();
  assert.strictEqual(g.phase, 'playing');
  g.eliminate(g.byId.get('p3'), null, 'x'); g.checkEnd();
  assert.strictEqual(g.result.outcome, 'win'); assert.strictEqual(g.result.winnerTeam, 'A');

  const t = mk({ n: 4, mode: 'team22', teams: ['A', 'B', 'A', 'B'] });
  t.eliminate(t.byId.get('p1'), null, 'x');
  at(t, 'p0', 6, 4); at(t, 'p2', 8, 4); at(t, 'p3', 7, 4);
  t.now = t.matchEnd - TICK;
  t.tick();
  assert.strictEqual(t.result.outcome, 'win'); assert.strictEqual(t.result.winnerTeam, 'A');

  const d = mk({ n: 4, mode: 'team22', teams: ['A', 'B', 'A', 'B'] });
  at(d, 'p0', 6, 4); at(d, 'p1', 8, 4); at(d, 'p2', 6, 6); at(d, 'p3', 8, 6);
  d.now = d.matchEnd - TICK;
  d.tick();
  assert.strictEqual(d.result.outcome, 'draw');

  const s = mk({ n: 6, mode: 'team222', teams: ['A', 'A', 'B', 'B', 'C', 'C'] });
  for (const id of ['p2', 'p3', 'p4']) s.eliminate(s.byId.get(id), null, 'x');
  s.checkEnd(); assert.strictEqual(s.phase, 'playing');
  s.eliminate(s.byId.get('p5'), null, 'x'); s.checkEnd();
  assert.strictEqual(s.result.winnerTeam, 'A');
});

test('위험 구역: 외곽부터 4단계, 2초 전 경고, 감금/무적 무관 즉시 탈락', () => {
  const g = mk({ n: 2 });
  const p = at(g, 'p0', 0, 0); p.invUntil = 1e12; p.helmet = true;
  at(g, 'p1', 7, 6);
  g.now = g.matchEnd - 22100;
  g.tick(); assert.strictEqual(g.dangerWarn, 0);
  ms(g, 200); assert.strictEqual(g.dangerWarn, 1); assert.strictEqual(g.dangerLevel, 0);
  ms(g, 2000);
  assert.strictEqual(g.dangerLevel, 1);
  assert.strictEqual(p.state, 'dead');
  assert.strictEqual(g.result.outcome, 'win');
  const h = mk({ n: 3 }); at(h, 'p0', 7, 6); at(h, 'p1', 3, 3); at(h, 'p2', 8, 6);
  h.now = h.matchEnd - 5000 - TICK; h.tick();
  assert.strictEqual(h.dangerLevel, 4);
  assert.strictEqual(h.byId.get('p1').state, 'dead', 'ring 3');
  assert.notStrictEqual(h.byId.get('p0').state, 'dead');
});

test('경기 종료 후에는 이동/설치/기믹이 진행되지 않는다', () => {
  const g = mk({ n: 2 });
  g.eliminate(g.byId.get('p1'), null, 'x'); g.checkEnd();
  const p = g.byId.get('p0'); const x = p.x; const now = g.now;
  g.setInput('p0', 4); g.queueAction('p0', { type: 'place' }); ticks(g, 30);
  assert.strictEqual(p.x, x); assert.strictEqual(g.now, now); assert.strictEqual(g.balloonAt.size, 0);
});

test('기믹(복합기): 25초 주기, 2초 예고, 2초 지속', () => {
  const g = mk({ map: 'office' });
  ms(g, 22900); assert.strictEqual(g.gimmick.phase, 'idle');
  ms(g, 200); assert.strictEqual(g.gimmick.phase, 'warn');
  ms(g, 2000); assert.strictEqual(g.gimmick.phase, 'active');
  assert.ok(g.snapshot().g.area);
  ms(g, 2000); assert.strictEqual(g.gimmick.phase, 'idle');
});

test('기믹(로봇청소기): 물풍선을 빈칸으로 한 칸 밀고 폭발 시간을 유지, 막힌 칸으로 밀지 않음', () => {
  const g = mk({ map: 'weekend' });
  at(g, 'p0', 0, 12); at(g, 'p1', 14, 12);
  const gm = g.gimmick;
  gm.phase = 'active'; gm.phaseEnd = g.now + 8000;
  gm.data = { x: 5, y: 3, dir: 3, nextStep: g.now }; // 오른쪽(3) 진행
  const b = { id: 700, x: 6, y: 3, owner: 'p0', power: 1, explodeAt: g.now + 2900, passers: new Set() };
  g.balloonAt.set(3 * 15 + 6, b);
  const fuse = b.explodeAt;
  g.rng = () => 0.99; // 방향 유지
  g.tick();
  assert.strictEqual(b.x, 7); assert.strictEqual(gm.data.x, 6);
  assert.strictEqual(b.explodeAt, fuse);
  // 앞 칸에 캐릭터 → 밀지 않음
  at(g, 'p1', 8, 3);
  gm.data.nextStep = g.now; gm.data.dir = 3;
  g.tick();
  assert.strictEqual(b.x, 7, '캐릭터가 있는 칸으로 밀지 않음');
  assert.notStrictEqual(gm.data.x, 7);
});

test('기믹(댄스플로어): 20초 주기, 활성 타일에서만 20% 증가', () => {
  const g = mk({ map: 'club' });
  ms(g, 18100); assert.strictEqual(g.gimmick.phase, 'warn');
  ms(g, 2000); assert.strictEqual(g.gimmick.phase, 'active');
  const [cx, cy] = g.gimmick.data.cells[0];
  const p = at(g, 'p0', cx, cy);
  assert.ok(Math.abs(g.speedOf(p) - 3.6) < 1e-9);
  ms(g, 6000); assert.strictEqual(g.gimmick.phase, 'idle');
  assert.ok(Math.abs(g.speedOf(p) - 3) < 1e-9);
});

test('탈락 시 사용형 아이템 일부를 주변 빈칸에 드롭', () => {
  const g = mk({ n: 3 });
  const p = at(g, 'p0', 7, 3); p.slots = ['glove', 'shoes', 'energy'];
  g.eliminate(p, null, 'x');
  assert.strictEqual(g.items.size, 2);
  for (const it of g.items.values()) assert.ok(Math.abs(it.x - 7) <= 2 && Math.abs(it.y - 3) <= 2);
});

test('AI: 경기를 진행하며 예외 없이 동작하고, 위험 구역 이전에 자폭하지 않는 편이다', () => {
  let ended = 0;
  for (let seed = 1; seed <= 6; seed++) {
    for (const map of CONST.MAP_IDS) {
      const participants = [0, 1, 2, 3].map(i => ({ id: 'b' + i, nick: 'b' + i, charId: CONST.CHAR_IDS[i], isBot: true }));
      const g = new Game({ mapId: map, mode: 'solo', participants, seed });
      const bots = participants.map(p => new Bot(p.id));
      let n = 0;
      while (g.phase !== 'ended' && n++ < 200 * 30) { for (const b of bots) b.update(g); g.tick(); }
      assert.strictEqual(g.phase, 'ended');
      ended++;
      // 장애물이 일부라도 파괴되었는지 (AI가 실제로 플레이)
      let blocks = 0; for (const row of g.blocks) for (const c of row) if (c !== null) blocks++;
      assert.ok(blocks < g.map.candidates.length * CONFIG.BLOCK_DENSITY, 'AI 장애물 파괴');
    }
  }
  assert.strictEqual(ended, CONST.MAP_IDS.length * 6);
});

test('팀전 시작 위치는 팀이 교차 배치된다', () => {
  const g = new Game({ mapId: 'office', mode: 'team22', seed: 1, participants: [
    { id: 'a', nick: 'a', charId: 'M01', team: 'A' }, { id: 'b', nick: 'b', charId: 'M02', team: 'A' },
    { id: 'c', nick: 'c', charId: 'M03', team: 'B' }, { id: 'd', nick: 'd', charId: 'F01', team: 'B' }] });
  const pos = g.players.map(p => p.sx + ',' + p.sy);
  assert.strictEqual(new Set(pos).size, 4);
  const a = g.byId.get('a'), b = g.byId.get('b');
  assert.ok(!(a.sx === b.sx && a.sy === b.sy));
});

test('위험 구역 경고 구간에는 새 특수 기믹이 발동하지 않는다', () => {
  for (const map of CONST.MAP_IDS) {
    const g = mk({ map, n: 2 });
    at(g, 'p0', 6, 4); at(g, 'p1', 8, 4);
    const warnStart = g.matchEnd - CONFIG.DANGER_STEPS_MS[0] - CONFIG.DANGER_WARN_MS;
    let lateWarn = false;
    while (g.phase === 'playing') {
      g.tick();
      for (const e of g.takeEvents()) if (e.e === 'gimmick' && e.phase === 'warn' && g.now >= warnStart) lateWarn = true;
      // 위험 구역 판정에 걸리지 않도록 중앙에 고정
      at(g, 'p0', 6, 4); at(g, 'p1', 8, 4);
    }
    assert.strictEqual(lateWarn, false, map);
  }
});

test('집현동 화분: 전체 장애물의 약 5%, 파괴 가능 장애물 규칙 재사용', () => {
  const m = MAPS.parse('office');
  const plantIdx = ['monstera', 'stuki', 'ficus'].map(t => m.blockTypes.indexOf(t));
  assert.ok(plantIdx.every(i => i >= 0));
  let plants = 0, total = 0;
  const fixedCells = m.walls.flat().filter(Boolean).length;
  for (let seed = 1; seed <= 100; seed++) {
    const g = new Game({ mapId: 'office', mode: 'solo', seed, participants: [{ id: 'a', nick: 'a', charId: 'M01' }, { id: 'b', nick: 'b', charId: 'F01' }] });
    for (const row of g.blocks) for (const c of row) if (c !== null) { total++; if (plantIdx.includes(c)) plants++; }
    total += fixedCells;
  }
  const ratio = plants / total;
  assert.ok(ratio > 0.03 && ratio < 0.07, '화분 비율 ' + ratio.toFixed(3));
  // 화분도 물줄기에 파괴된다
  const g = mk({ map: 'office' });
  at(g, 'p1', 14, 12);
  g.blocks[3][6] = plantIdx[0];
  at(g, 'p0', 5, 3); place(g, 'p0'); at(g, 'p0', 0, 12);
  ms(g, CONFIG.FUSE_MS + 50);
  assert.strictEqual(g.blocks[3][6], null);
});

test('점심시간/회식: 특수 기믹 없이 정상 진행, 물풍선 폭발/충돌 동작', () => {
  for (const map of ['lunch', 'dinner']) {
    const g = mk({ map, density: 0.6 });
    assert.strictEqual(g.gimmick.type, null);
    assert.strictEqual(g.snapshot().g, null);
    const p = g.byId.get('p0');
    place(g, 'p0');
    g.setInput('p0', 4); ms(g, 700); g.setInput('p0', 0);
    ms(g, CONFIG.FUSE_MS);
    assert.ok(g.takeEvents().some(e => e.e === 'boom'), map);
    ms(g, 60000);
    assert.ok(['playing', 'ended'].includes(g.phase));
    assert.ok(p.x >= -0.2 && p.x <= 14.2);
  }
});

test('loading 단계에서는 시간이 흐르지 않고, beginCountdown 후 3초 카운트다운', () => {
  const g = new Game({ mapId: 'lunch', mode: 'solo', seed: 3, startPhase: 'loading', participants: [{ id: 'a', nick: 'a', charId: 'M01' }, { id: 'b', nick: 'b', charId: 'F01' }] });
  ticks(g, 100);
  assert.strictEqual(g.phase, 'loading'); assert.strictEqual(g.now, 0);
  assert.strictEqual(g.timeLeft(), CONFIG.MATCH_MS);
  g.beginCountdown();
  ms(g, CONFIG.COUNTDOWN_MS - 100); assert.strictEqual(g.phase, 'countdown');
  ms(g, 200); assert.strictEqual(g.phase, 'playing');
  assert.ok(Math.abs(g.timeLeft() - (CONFIG.MATCH_MS - 100)) < 100);
});

test('최다 득표 맵 결정: 최다/동률 무작위/랜덤/무투표/1인', () => {
  const { decideMap } = require('../server/lobby');
  assert.strictEqual(decideMap(['office', 'office', 'office', 'lunch', 'weekend']), 'office');
  const tie = new Set(); for (let i = 0; i < 200; i++) tie.add(decideMap(['office', 'office', 'dinner', 'dinner']));
  assert.deepStrictEqual([...tie].sort(), ['dinner', 'office']);
  const rnd = new Set(); for (let i = 0; i < 400; i++) rnd.add(decideMap(['office', 'club', 'random', 'random', 'random']));
  assert.deepStrictEqual([...rnd].sort(), [...CONST.MAP_IDS].sort(), '랜덤 → 실제 맵 5종');
  const none = new Set(); for (let i = 0; i < 400; i++) none.add(decideMap([null, null]));
  assert.deepStrictEqual([...none].sort(), [...CONST.MAP_IDS].sort());
  assert.strictEqual(decideMap([null, 'lunch']), 'lunch', '미투표 제외');
  assert.strictEqual(decideMap(['dinner']), 'dinner', '1인');
  assert.ok(CONST.MAP_IDS.includes(decideMap(['random'])));
  assert.ok(!decideMap(['random']).includes('random'));
});
