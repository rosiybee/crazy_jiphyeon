/*
 * 크레이지 집현동 - Phaser 게임 화면
 * 서버 권위 상태를 렌더링하고, 본인 캐릭터는 클라이언트 예측 / 다른 캐릭터는 위치 보간을 사용한다.
 */
(function (root) {
  'use strict';
  var A = root.CJ_ART, CFG = root.CJ_CONFIG, CONST = root.CJ_CONST, MOVE = root.CJ_MOVE, MAPS = root.CJ_MAPS, MSG = root.CJ_MSG;
  var T = 48, MX = A.MX, MY = A.MY, R = A.R;
  var HALF = CFG.HITBOX / 2;
  var CHAR_SCALE = 0.93 / R; // 캐릭터 높이 약 1.2타일 (충돌 범위는 설정값 그대로)
  var DIRNAME = { 1: 'up', 2: 'down', 3: 'side', 4: 'side' };
  // 파괴 효과 (장애물 종류별)
  var BLOCK_FX = {
    papers: ['paper'], paperbox: ['paper'], parcel: ['paper', 'confetti'],
    monstera: ['leaf', 'soil'], stuki: ['leaf', 'soil'], ficus: ['leaf', 'soil'],
    tray: ['food'], lunchbox: ['food'], foodbox: ['food', 'paper'],
    sojucrate: ['drop', 'shard'], meatplate: ['shard', 'drop'], stool: ['shard'],
    cushion: ['feather'], basket: ['feather'], snack: ['feather', 'confetti'],
    crate: ['star', 'confetti'], gift: ['confetti', 'star'], partyballoon: ['star', 'confetti']
  };
  var FOOD = ['#FFFFFF', '#FFA52E', '#8ED16A', '#F2725B', '#FFD45C'];
  var PARTY = ['#FF6FB5', '#5FD3FF', '#FFE66B', '#9DFF7A', '#B794FF'];

  // GPU 가속이 없는 사무실 PC에서는 소프트웨어 WebGL(SwiftShader 등)이 Canvas보다 훨씬 느리다.
  function pickRenderer() {
    var q = location.search;
    if (/renderer=canvas/.test(q)) return Phaser.CANVAS;
    if (/renderer=webgl/.test(q)) return Phaser.WEBGL;
    try {
      var c = document.createElement('canvas');
      var gl = c.getContext('webgl') || c.getContext('experimental-webgl');
      if (!gl) return Phaser.CANVAS;
      var info = gl.getExtension('WEBGL_debug_renderer_info');
      var name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
      var lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
      if (/swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/i.test(name)) return Phaser.CANVAS;
      return Phaser.AUTO;
    } catch (e) { return Phaser.CANVAS; }
  }

  function px(x) { return MX + x * T + T / 2; }
  function py(y) { return MY + y * T + T / 2; }

  var G = {
    scene: null, ready: false, pendingInit: null, gfx: 'normal',
    hooks: {}, // main.js 콜백: input(), canControl(), send(ev, data), onLocal(...)
    boot: function (parent, hooks) {
      G.hooks = hooks;
      var config = {
        type: pickRenderer(), // WebGL 불가 또는 소프트웨어 WebGL이면 Canvas로 대체
        parent: parent, width: 1280, height: 800,
        backgroundColor: '#FFF7EA',
        scale: { mode: Phaser.Scale.NONE },
        render: { antialias: true, powerPreference: 'default', transparent: false },
        fps: { target: 60, smoothStep: true },
        input: { keyboard: false, mouse: false, touch: false, gamepad: false },
        audio: { noAudio: true },
        banner: false,
        scene: [GameScene]
      };
      G.game = new Phaser.Game(config);
    },
    setup: function (init, myId, onLoaded) {
      if (!G.ready) { G.pendingInit = [init, myId, onLoaded]; return; }
      G.scene.setupWorld(init, myId);
      if (onLoaded) onLoaded(); // 맵 텍스처/객체 생성 완료 → 서버에 로딩 완료 알림
    },
    snap: function (s) { if (G.scene && G.scene.world) G.scene.onSnap(s); },
    events: function (evs) { if (G.scene && G.scene.world) G.scene.onEvents(evs); },
    end: function (result) { if (G.scene && G.scene.world) G.scene.onEnd(result); },
    clear: function () { if (G.scene) G.scene.clearWorld(); },
    setGfx: function (m) { G.gfx = m; },
    // 게임 화면이 아닐 때는 렌더링 루프를 멈춰 저사양 PC 부하를 줄인다
    wantSleep: false,
    sleep: function () { G.wantSleep = true; if (G.ready && G.game.loop.running) G.game.loop.sleep(); },
    wake: function () { G.wantSleep = false; if (G.ready && !G.game.loop.running) G.game.loop.wake(); },
    charCanvas: null
  };

  class GameScene extends Phaser.Scene {
    constructor() { super('game'); }

    create() {
      this.objs = [];
      this.world = null;
      this.pool = { flame: [], fx: [] };
      this.makeCommonTextures();
      G.scene = this; G.ready = true;
      if (G.pendingInit) { var p = G.pendingInit; G.pendingInit = null; this.setupWorld(p[0], p[1]); if (p[2]) p[2](); }
      if (G.wantSleep) setTimeout(function () { if (G.wantSleep) G.game.loop.sleep(); }, 0);
    }

    tex(key, c) { if (!this.textures.exists(key)) this.textures.addCanvas(key, c); return key; }

    makeCommonTextures() {
      var self = this;
      CONST.CHARACTERS.forEach(function (ch) {
        ['down', 'up', 'side'].forEach(function (d) {
          ['idle', 'w1', 'w2'].forEach(function (fr) { self.tex('ch_' + ch.id + '_' + d + '_' + fr + '_normal', A.characterCanvas(ch, d, fr, 'normal')); });
          if (d !== 'up') ['blink', 'happy', 'surprised', 'sad'].forEach(function (e) { self.tex('ch_' + ch.id + '_' + d + '_idle_' + e, A.characterCanvas(ch, d, 'idle', e)); });
        });
      });
      this.tex('balloon', A.balloonCanvas());
      this.tex('bubble', A.bubbleCanvas());
      ['center', 'arm', 'tip'].forEach(function (k) { self.tex('fl_' + k, A.flameCanvas(k)); });
      Object.keys(CONST.ITEMS).forEach(function (t) { self.tex('it_' + t, A.itemCanvas(t)); });
      ['paper', 'feather', 'star', 'confetti', 'drop', 'spark', 'leaf', 'soil', 'shard', 'puff'].forEach(function (t) { self.tex('fx_' + t, A.fxCanvas(t)); });
      FOOD.forEach(function (c, i) { self.tex('fx_food_' + i, A.fxCanvas('food', c)); });
      this.tex('shadow', A.shadowCanvas());
      this.tex('ring', A.ringCanvas('#FFD84D'));
      Object.keys(CONST.TEAM_COLORS).forEach(function (t) { self.tex('ring_' + t, A.ringCanvas(CONST.TEAM_COLORS[t])); });
      PARTY.forEach(function (c, i) { self.tex('lit_' + i, A.litCanvas(c)); self.tex('fx_star_' + i, A.fxCanvas('star', c)); self.tex('fx_confetti_' + i, A.fxCanvas('confetti', c)); });
      this.tex('arrow', A.arrowCanvas());
      this.tex('dz_warn', A.dangerCanvas(false));
      this.tex('dz_on', A.dangerCanvas(true));
      this.tex('vacuum', A.vacuumCanvas());
      this.tex('mirror', A.mirrorBallCanvas());
      this.tex('sheet', A.paperSheetCanvas());
    }

    makeMapTextures(mapId, parsed) {
      var self = this;
      this.tex('stage_' + mapId, A.stageCanvas(mapId));
      this.tex('floor_' + mapId, A.floorCanvas(mapId, parsed.W, parsed.H));
      parsed.blockTypes.forEach(function (b) { self.tex('b_' + b, A.blockCanvas(b)); });
    }

    keep(o) { this.objs.push(o); return o; }

    clearWorld() {
      this.tweens.killAll();
      this.time.removeAllEvents();
      this.objs.forEach(function (o) { if (o && o.destroy) o.destroy(); });
      this.objs = [];
      this.pool = { flame: [], fx: [] };
      this.world = null;
    }

    // ------------------------------------------------------------------
    setupWorld(init, myId) {
      this.clearWorld();
      var self = this;
      var parsed = MAPS.parse(init.mapId);
      this.makeMapTextures(init.mapId, parsed);
      var w = this.world = {
        mapId: init.mapId, mode: init.mode, parsed: parsed, W: parsed.W, H: parsed.H,
        walls: parsed.walls, blocks: init.blocks.map(function (r) { return r.slice(); }),
        myId: myId, info: {}, players: {}, balloons: {}, items: {}, blockSprites: [],
        snaps: [], latest: null, me: null, sentDir: -1, dz: {}, dl: 0, dw: 0,
        furn: [], gimmick: null, lastCount: null, ended: false
      };
      init.players.forEach(function (p) { w.info[p.id] = p; });

      this.keep(this.add_image(0, 0, 'stage_' + init.mapId).setOrigin(0, 0).setDepth(-1000));
      this.keep(this.add_image(MX, MY, 'floor_' + init.mapId).setOrigin(0, 0).setDepth(-900));

      // 고정 가구 (바닥 접촉 Y 기준 깊이 정렬)
      parsed.furniture.forEach(function (f, i) {
        var key = 'f_' + f.type + '_' + f.w + 'x' + f.h + '_' + (i % 2);
        var c = self.textures.exists(key) ? null : A.furnitureCanvas(f.type, f.w, f.h, i % 2);
        if (c) self.tex(key, c);
        var src = self.textures.get(key).getSourceImage();
        var img = self.keep(self.add_image(MX + f.x * T - src.footX, MY + (f.y + f.h) * T - src.footY, key)
          .setOrigin(0, 0).setScale(1 / R).setDepth(MY + (f.y + f.h) * T));
        var H = A.FURN_H[f.type] || 20;
        w.furn.push({ img: img, x0: f.x - 0.5, x1: f.x + f.w - 0.5, yTop: f.y - 0.5 - (H + 20) / T, yBot: f.y - 0.5, tall: H >= 26 });
      });

      // 파괴 가능 장애물
      for (var y = 0; y < w.H; y++) {
        w.blockSprites.push([]);
        for (var x = 0; x < w.W; x++) w.blockSprites[y].push(w.blocks[y][x] !== null ? this.makeBlock(x, y, w.blocks[y][x]) : null);
      }

      // 맵 장식
      if (init.mapId === 'club') {
        [196, 1084].forEach(function (x, i) {
          var m = self.keep(self.add_image(x, -6, 'mirror').setOrigin(0.5, 0).setScale(0.8 / R).setDepth(9500));
          if (G.gfx !== 'low') self.tweens.add({ targets: m, angle: { from: -4, to: 4 }, duration: 2200 + i * 300, yoyo: true, repeat: -1, ease: 'Sine.inOut' });
        });
      }

      // 환경 효과: 음식의 김 / 불판 연기 (캐릭터·이동 공간을 가리지 않도록 낮은 투명도와 짧은 높이)
      var srcType = { lunch: ['servingcounter', 'diningtable'], dinner: ['grilltable'] }[init.mapId];
      if (srcType) {
        var sources = parsed.furniture.filter(function (f) { return srcType.indexOf(f.type) >= 0; });
        this.time.addEvent({ delay: 650, loop: true, callback: function () {
          if (G.gfx === 'low' || !self.world || !sources.length) return;
          var f = sources[Math.floor(Math.random() * sources.length)];
          var sx = MX + (f.x + f.w / 2) * T + (Math.random() - 0.5) * f.w * 20;
          var sy = MY + (f.y + f.h / 2) * T - (A.FURN_H[f.type] || 16) - 4;
          var puff = self.add.image(sx, sy, 'fx_puff').setScale(0.7 / R).setAlpha(0).setDepth(MY + (f.y + f.h) * T + 1);
          if (init.mapId === 'dinner') puff.setTint(0xEEEEEE);
          self.tweens.add({ targets: puff, y: sy - 22, alpha: { from: 0.45, to: 0 }, scale: 1.4 / R, duration: 1500, ease: 'Sine.out', onComplete: function () { puff.destroy(); } });
        } });
      }

      // 플레이어
      init.players.forEach(function (p) { self.makePlayer(p); });
      // 화염 (재동기화)
      (init.flames || []).forEach(function (f) { self.spawnFlame(f[0], f[1], 'center', 0, f[2]); });
      this.onSnap(init.snap);
      var mine = init.snap.p.find(function (p) { return p.id === myId; });
      w.me = mine ? { x: mine.x, y: mine.y } : null;
    }

    add_image(x, y, key) { return this.add.image(x, y, key); }

    makeBlock(x, y, type) {
      var w = this.world;
      var key = 'b_' + w.parsed.blockTypes[type];
      var src = this.textures.get(key).getSourceImage();
      var img = this.add.image(MX + x * T - src.footX, MY + (y + 1) * T - src.footY, key).setOrigin(0, 0).setScale(1 / R).setDepth(MY + (y + 1) * T);
      this.objs.push(img);
      return img;
    }

    makePlayer(p) {
      var w = this.world;
      var cont = this.add.container(0, 0);
      var shadow = this.add.image(0, 2, 'shadow').setScale(1 / R);
      // 팀 마커는 미리 색칠한 텍스처 사용 (Canvas 렌더러는 틴트를 지원하지 않음)
      var ring = this.add.image(0, 2, p.team ? 'ring_' + p.team : 'ring').setScale(1 / R).setVisible(!!p.team);
      var bodyImg = this.add.image(0, 1, 'ch_' + p.charId + '_down_idle_normal').setOrigin(0.5, 60.8 / A.CH_H).setScale(CHAR_SCALE);
      var helmet = this.add.image(0, -52, 'it_helmet').setScale(0.6 / R).setVisible(false);
      var bubble = this.add.image(0, -26, 'bubble').setScale(1.08 / R).setVisible(false);
      cont.add([shadow, ring, bodyImg, helmet, bubble]);
      var label = this.add.text(0, 0, p.nick, {
        fontFamily: 'Pretendard, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif', fontSize: '12px', fontStyle: 'bold',
        color: '#FFFFFF', backgroundColor: p.id === w.myId ? 'rgba(255,125,154,0.9)' : 'rgba(60,45,90,0.7)', padding: { x: 6, y: 2 }
      }).setOrigin(0.5, 1).setDepth(9000);
      var timer = this.add.text(0, 0, '', { fontFamily: 'sans-serif', fontSize: '14px', fontStyle: 'bold', color: '#1E7FD0', stroke: '#FFFFFF', strokeThickness: 4 }).setOrigin(0.5, 1).setDepth(9002).setVisible(false);
      var arrow = null;
      if (p.id === w.myId) {
        arrow = this.add.image(0, 0, 'arrow').setScale(1 / R).setDepth(9001);
        ring.setVisible(true);
      }
      [cont, label, timer].forEach(this.keep.bind(this));
      if (arrow) this.objs.push(arrow);
      w.players[p.id] = {
        id: p.id, info: p, cont: cont, body: bodyImg, shadow: shadow, ring: ring, helmet: helmet, bubble: bubble, label: label, timer: timer, arrow: arrow,
        rx: null, ry: null, lastX: 0, lastY: 0, facing: 2, state: 'alive', walkT: 0, moving: false,
        blinkAt: 2000 + Math.random() * 3000, crouch: 0, deadAt: 0, winner: false, trapLeft: 0, inv: 0
      };
    }

    // ------------------------------------------------------------------
    onSnap(s) {
      var w = this.world, self = this;
      w.snaps.push({ t: performance.now(), s: s });
      if (w.snaps.length > 30) w.snaps.shift();
      w.latest = s;
      // 플레이어 상태
      s.p.forEach(function (ps) {
        var pv = w.players[ps.id];
        if (!pv) return;
        if (ps.s === 'dead' && pv.state !== 'dead') { pv.deadAt = performance.now(); }
        pv.state = ps.s; pv.trapLeft = ps.tl; pv.trapAt = performance.now(); pv.inv = ps.inv; pv.serverFacing = ps.f;
        pv.helmet.setVisible(!!ps.hm && ps.s !== 'dead');
      });
      // 물풍선 동기화
      var seen = {};
      s.b.forEach(function (b) {
        seen[b[0]] = 1;
        var bs = w.balloons[b[0]];
        if (!bs) bs = self.makeBalloon(b[0], b[1], b[2]);
        bs.explodeAt = performance.now() + b[3];
        if (!bs.moving && (bs.cx !== b[1] || bs.cy !== b[2])) { bs.cx = b[1]; bs.cy = b[2]; bs.img.setPosition(px(b[1]), py(b[2])); }
      });
      Object.keys(w.balloons).forEach(function (id) { if (!seen[id]) self.removeBalloon(id); });
      // 아이템 동기화
      var seenI = {};
      s.it.forEach(function (it) { seenI[it[0]] = 1; if (!w.items[it[0]]) self.makeItem(it[0], it[1], it[2], it[3], false); });
      Object.keys(w.items).forEach(function (id) { if (!seenI[id]) self.removeItem(id, false); });
      // 위험 구역
      if (s.dw !== w.dw || s.dl !== w.dl) this.updateDanger(s.dl, s.dw);
      // 기믹
      this.updateGimmick(s.g);
      // 카운트다운
      if (s.ph === 'countdown') {
        var n = Math.ceil(s.cd / 1000);
        if (n !== w.lastCount && n >= 1 && n <= 3) { w.lastCount = n; G.hooks.announce(String(n), null, 'big'); root.CJ_AUDIO.sfx('count'); }
      }
    }

    makeBalloon(id, x, y) {
      var w = this.world;
      var img = this.add.image(px(x), py(y), 'balloon').setOrigin(0.5, 0.82).setScale(0.95 / R).setDepth(py(y) - 1);
      this.objs.push(img);
      var b = w.balloons[id] = { id: id, img: img, cx: x, cy: y, explodeAt: performance.now() + CFG.FUSE_MS, moving: false, born: performance.now() };
      return b;
    }
    removeBalloon(id) {
      var b = this.world.balloons[id];
      if (!b) return;
      this.tweens.killTweensOf(b.img);
      b.img.destroy();
      delete this.world.balloons[id];
    }

    makeItem(id, x, y, type, pop) {
      var w = this.world;
      var img = this.add.image(px(x), py(y) + 4, 'it_' + type).setOrigin(0.5, 0.86).setScale(0.95 / R).setDepth(py(y) - 2);
      this.objs.push(img);
      w.items[id] = { img: img, x: x, y: y, type: type, phase: Math.random() * 6 };
      if (pop) { img.setScale(0.2 / R); this.tweens.add({ targets: img, scale: 0.95 / R, duration: 260, ease: 'Back.out' }); }
    }
    removeItem(id, sparkle) {
      var it = this.world.items[id];
      if (!it) return;
      if (sparkle) this.burst(px(it.x), py(it.y) - 10, 'spark', 5, 0xFFFFFF);
      it.img.destroy();
      delete this.world.items[id];
    }

    // ------------------------------------------------------------------
    onEvents(evs) {
      var w = this.world, self = this, me = w.myId, AU = root.CJ_AUDIO, M = MSG.maps[w.mapId];
      evs.forEach(function (e) {
        switch (e.e) {
          case 'start':
            G.hooks.announce(MSG.countdown[3], M.start, 'big', 'info');
            AU.sfx('go');
            break;
          case 'place': {
            var b = w.balloons[e.id] || self.makeBalloon(e.id, e.x, e.y);
            b.img.setScale(0.5 / R);
            self.tweens.add({ targets: b.img, scale: 0.95 / R, duration: 280, ease: 'Back.out' });
            var pv = w.players[e.owner]; if (pv) pv.crouch = 140;
            AU.sfx('place');
            break;
          }
          case 'boom':
            self.removeBalloon(e.id);
            self.explode(e);
            AU.sfx('boom');
            break;
          case 'block': {
            var s = w.blockSprites[e.y][e.x];
            w.blocks[e.y][e.x] = null;
            if (s) {
              w.blockSprites[e.y][e.x] = null;
              self.tweens.add({ targets: s, alpha: 0, scaleY: 0.4 / R, y: s.y + 14, duration: 180, onComplete: function () { s.destroy(); } });
            }
            var kinds = BLOCK_FX[w.parsed.blockTypes[e.type]] || ['spark'];
            kinds.forEach(function (k, i) { self.burst(px(e.x), py(e.y) - 10, k, i ? 4 : 7, k === 'star' && w.mapId !== 'club' ? 1 : null); });
            AU.sfx('block');
            break;
          }
          case 'item': self.makeItem(e.id, e.x, e.y, e.type, true); break;
          case 'itemGone': self.removeItem(e.id, false); break;
          case 'pickup':
            self.removeItem(e.id, true);
            if (e.pid === me) { AU.sfx('pickup'); self.floatText(e.x, e.y, '+' + MSG.items[e.type].name, '#FF7D9A'); }
            break;
          case 'trap':
            if (e.pid === me) { G.hooks.announce(null, MSG.trapped, 'mid', 'info'); }
            AU.sfx('trap');
            break;
          case 'rescue':
            if (e.by === me) G.hooks.announce(null, MSG.rescued, 'mid', 'good');
            AU.sfx('rescue');
            self.burstAtPlayer(e.pid, 'drop', 10);
            break;
          case 'escape':
            if (e.pid === me) G.hooks.announce(null, MSG.escaped, 'mid', 'good');
            AU.sfx('escape');
            self.burstAtPlayer(e.pid, 'drop', 10);
            break;
          case 'elim':
            self.burst(px(e.x), py(e.y) - 22, 'drop', 14, null);
            if (e.pid === me) { G.hooks.announce(null, MSG.eliminated, 'mid', 'warn'); G.hooks.onSpectate(); }
            AU.sfx('elim');
            break;
          case 'helmet': self.burstAtPlayer(e.pid, 'star', 7); AU.sfx('helmet'); break;
          case 'use': AU.sfx(e.type === 'shoes' || e.type === 'glove' ? 'kick' : 'use'); if (e.type === 'leave' || e.type === 'energy') self.burstAtPlayer(e.pid, 'spark', 6); break;
          case 'bmove': self.moveBalloon(e); break;
          case 'gimmick':
            if (e.phase === 'warn') { G.hooks.announce(null, M.gimmick, 'mid', 'info'); AU.sfx('gimmick_' + w.mapId); }
            break;
          case 'dangerWarn': G.hooks.announce(null, MSG.danger, 'mid', 'warn'); AU.sfx('warn'); break;
          case 'hurry': G.hooks.announce(null, M.hurry, 'mid', 'warn'); AU.setHurry(true); G.hooks.onHurry(); break;
        }
      });
    }

    explode(e) {
      var self = this;
      var cx = e.x, cy = e.y;
      var maxIn = {};
      e.cells.forEach(function (c) {
        var dx = Math.sign(c[0] - cx), dy = Math.sign(c[1] - cy), d = Math.abs(c[0] - cx) + Math.abs(c[1] - cy);
        var k = dx + ',' + dy;
        if (d > 0 && (!maxIn[k] || maxIn[k] < d)) maxIn[k] = d;
      });
      e.cells.forEach(function (c) {
        var dx = Math.sign(c[0] - cx), dy = Math.sign(c[1] - cy), d = Math.abs(c[0] - cx) + Math.abs(c[1] - cy);
        if (d === 0) { self.spawnFlame(c[0], c[1], 'center', 0, e.ms); return; }
        var ang = dx > 0 ? 0 : dx < 0 ? 180 : dy > 0 ? 90 : -90;
        self.spawnFlame(c[0], c[1], d === maxIn[dx + ',' + dy] ? 'tip' : 'arm', ang, e.ms);
      });
      this.burst(px(cx), py(cy) - 8, 'drop', G.gfx === 'low' ? 3 : 8, null);
    }

    spawnFlame(x, y, kind, ang, ms) {
      var img = this.pool.flame.pop();
      if (!img || !img.scene) { img = this.add.image(0, 0, 'fl_' + kind); this.objs.push(img); }
      img.setTexture('fl_' + kind).setPosition(px(x), py(y)).setAngle(ang).setScale(0.6 / R).setAlpha(1).setVisible(true).setDepth(py(y) - 3);
      var self = this;
      this.tweens.add({ targets: img, scale: 1.02 / R, duration: 90, ease: 'Quad.out' });
      this.tweens.add({ targets: img, alpha: 0, delay: Math.max(0, ms - 170), duration: 170, onComplete: function () { img.setVisible(false); self.pool.flame.push(img); } });
    }

    moveBalloon(e) {
      var b = this.world.balloons[e.id];
      if (!b) return;
      b.moving = true; b.cx = e.to[0]; b.cy = e.to[1];
      this.tweens.killTweensOf(b.img);
      b.img.setScale(0.95 / R);
      var dist = Math.abs(e.to[0] - e.from[0]) + Math.abs(e.to[1] - e.from[1]);
      var dur = e.kind === 'throw' ? 380 : e.kind === 'push' ? 220 : 70 * dist + 60;
      var self = this;
      if (e.kind === 'throw') {
        var sx = px(e.from[0]), sy = py(e.from[1]), tx = px(e.to[0]), ty = py(e.to[1]);
        var o = { t: 0 };
        this.tweens.add({ targets: o, t: 1, duration: dur, ease: 'Sine.inOut', onUpdate: function () {
          b.img.setPosition(sx + (tx - sx) * o.t, sy + (ty - sy) * o.t - Math.sin(o.t * Math.PI) * 46);
          b.img.setDepth(9100);
        }, onComplete: function () { b.moving = false; b.img.setDepth(py(b.cy) - 1); self.tweens.add({ targets: b.img, scaleY: 0.75 / R, duration: 70, yoyo: true }); } });
      } else {
        this.tweens.add({ targets: b.img, x: px(e.to[0]), y: py(e.to[1]), duration: dur, ease: e.kind === 'kick' ? 'Quad.out' : 'Sine.inOut',
          onUpdate: function () { b.img.setDepth(b.img.y - 1); }, onComplete: function () { b.moving = false; } });
      }
    }

    burst(x, y, kind, n, tint) {
      if (G.gfx === 'low') n = Math.min(n, 3);
      for (var i = 0; i < n; i++) {
        var img = this.pool.fx.pop();
        if (!img || !img.scene) { img = this.add.image(0, 0, 'fx_' + kind); this.objs.push(img); }
        var tk = kind === 'food' ? 'fx_food_' + (i % FOOD.length) : (kind === 'confetti' || (kind === 'star' && !tint)) ? 'fx_' + kind + '_' + (i % PARTY.length) : 'fx_' + kind;
        img.setTexture(tk).setPosition(x, y).setScale((0.6 + Math.random() * 0.5) / R).setAlpha(1).setAngle(Math.random() * 360).setVisible(true).setDepth(9050);
        var a = Math.random() * Math.PI * 2, d = 18 + Math.random() * 26;
        var self = this;
        this.tweens.add({ targets: img, x: x + Math.cos(a) * d, y: y + Math.sin(a) * d * 0.7 - 10, angle: img.angle + 180, alpha: 0,
          duration: 420 + Math.random() * 260, ease: 'Quad.out', onComplete: function (tw, targets) { targets[0].setVisible(false); self.pool.fx.push(targets[0]); } });
      }
    }
    burstAtPlayer(id, kind, n) {
      var pv = this.world.players[id];
      if (pv && pv.rx != null) this.burst(px(pv.rx), py(pv.ry) - 24, kind, n, null);
    }
    floatText(x, y, text, color) {
      var t = this.add.text(px(x), py(y) - 40, text, { fontFamily: 'sans-serif', fontSize: '15px', fontStyle: 'bold', color: color, stroke: '#FFFFFF', strokeThickness: 4 }).setOrigin(0.5).setDepth(9200);
      this.objs.push(t);
      this.tweens.add({ targets: t, y: t.y - 26, alpha: 0, duration: 900, ease: 'Quad.out', onComplete: function () { t.destroy(); } });
    }

    updateDanger(dl, dw) {
      var w = this.world, self = this;
      w.dl = dl; w.dw = dw;
      for (var y = 0; y < w.H; y++) for (var x = 0; x < w.W; x++) {
        var ring = Math.min(x, y, w.W - 1 - x, w.H - 1 - y);
        var k = y * w.W + x;
        var want = ring < dl ? 'on' : ring < dw ? 'warn' : null;
        var cur = w.dz[k];
        if (!want || (cur && cur.state === want)) continue;
        if (!cur) { cur = w.dz[k] = { img: this.add.image(MX + x * T, MY + y * T, 'dz_warn').setOrigin(0, 0).setScale(1 / R).setDepth(-700) }; this.objs.push(cur.img); }
        cur.state = want;
        this.tweens.killTweensOf(cur.img);
        cur.img.setTexture('dz_' + want).setAlpha(1);
        if (want === 'warn') this.tweens.add({ targets: cur.img, alpha: 0.45, duration: 600, yoyo: true, repeat: -1, ease: 'Sine.inOut' });
      }
    }

    updateGimmick(g) {
      var w = this.world, self = this;
      if (!g) return;
      var st = w.gimmick || (w.gimmick = { phase: 'idle', objs: [] });
      var key = g.phase + ':' + (g.type);
      if (st.key !== key) {
        // 단계 전환 시 정리
        st.objs.forEach(function (o) { self.tweens.killTweensOf(o); o.destroy(); });
        st.objs = [];
        st.key = key;
        if (g.type === 'office' && g.area && g.phase !== 'idle') {
          var a = g.area;
          if (g.phase === 'warn') {
            var bang = this.add.text(px(a.px), py(a.py) - 70, '!', { fontFamily: 'sans-serif', fontSize: '30px', fontStyle: 'bold', color: '#FF6F91', stroke: '#FFFFFF', strokeThickness: 6 }).setOrigin(0.5).setDepth(9300);
            st.objs.push(bang);
            this.tweens.add({ targets: bang, y: bang.y - 8, duration: 300, yoyo: true, repeat: -1 });
          } else {
            var n = G.gfx === 'low' ? 6 : 11;
            for (var i = 0; i < n; i++) {
              var sx = MX + (a.x0 + Math.random() * (a.x1 - a.x0 + 1)) * T, sy = MY + (a.y0 + Math.random() * (a.y1 - a.y0 + 1)) * T;
              var sh = this.add.image(px(a.px), py(a.py) - 20, 'sheet').setScale(1.1 / R).setAlpha(0.7).setDepth(8000).setAngle(Math.random() * 360);
              st.objs.push(sh);
              this.tweens.add({ targets: sh, x: sx, y: sy, angle: sh.angle + 200, duration: 500 + Math.random() * 300, ease: 'Quad.out' });
              this.tweens.add({ targets: sh, x: '+=' + (Math.random() * 16 - 8), y: '+=' + 8, angle: '+=60', duration: 700, delay: 800, yoyo: true, repeat: -1, ease: 'Sine.inOut' });
            }
          }
        }
        if (g.type === 'club' && g.cells && g.phase !== 'idle') {
          g.cells.forEach(function (c, i) {
            var lit = self.add.image(MX + c[0] * T, MY + c[1] * T, 'lit_' + ((c[0] + c[1] * 2) % PARTY.length)).setOrigin(0, 0).setScale(1 / R).setDepth(-800)
              .setAlpha(g.phase === 'warn' ? 0.3 : 0.95);
            st.objs.push(lit);
            if (g.phase === 'warn') self.tweens.add({ targets: lit, alpha: 0.5, duration: 500, yoyo: true, repeat: -1 });
            else if (G.gfx !== 'low') self.tweens.add({ targets: lit, alpha: 0.75, duration: 900, yoyo: true, repeat: -1, delay: (i % 4) * 120, ease: 'Sine.inOut' });
          });
        }
        if (g.type === 'weekend' && g.phase !== 'idle') {
          var v = this.add.image(px(g.vx), py(g.vy), 'vacuum').setOrigin(0.5, 0.7).setScale(1 / R).setDepth(py(g.vy));
          st.objs.push(v); st.vac = v; st.vx = g.vx; st.vy = g.vy;
          if (g.phase === 'warn') { v.setAlpha(0.5); this.tweens.add({ targets: v, alpha: 1, duration: 400, yoyo: true, repeat: -1 }); }
        } else st.vac = null;
      }
      if (st.vac && g.vx != null) { st.tx = g.vx; st.ty = g.vy; }
      st.g = g;
    }

    onEnd(result) {
      var w = this.world;
      w.ended = true;
      (result.winnerIds || []).forEach(function (id) { if (w.players[id]) w.players[id].winner = true; });
    }

    // ------------------------------------------------------------------
    blockedLocal(x, y) {
      var w = this.world;
      if (x < 0 || y < 0 || x >= w.W || y >= w.H) return true;
      if (w.walls[y][x] || w.blocks[y][x] !== null) return true;
      for (var id in w.balloons) {
        var b = w.balloons[id];
        if (b.cx === x && b.cy === y) return !(w.me && MOVE.overlapsCell(w.me.x, w.me.y, HALF, x, y));
      }
      return false;
    }

    interpPos(id, renderT) {
      var snaps = this.world.snaps;
      var a = null, b = null;
      for (var i = snaps.length - 1; i >= 0; i--) {
        if (snaps[i].t <= renderT) { a = snaps[i]; b = snaps[i + 1] || null; break; }
      }
      if (!a) a = snaps[0];
      var pa = a && a.s.p.find(function (p) { return p.id === id; });
      if (!pa) return null;
      if (!b) return { x: pa.x, y: pa.y };
      var pb = b.s.p.find(function (p) { return p.id === id; });
      if (!pb) return { x: pa.x, y: pa.y };
      var k = Math.max(0, Math.min(1, (renderT - a.t) / Math.max(1, b.t - a.t)));
      return { x: pa.x + (pb.x - pa.x) * k, y: pa.y + (pb.y - pa.y) * k };
    }

    update(time, delta) {
      var w = this.world;
      if (!w || !w.latest) return;
      var dt = Math.min(delta, 50);
      var now = performance.now();
      var s = w.latest;
      var myState = s.p.find(function (p) { return p.id === w.myId; });

      // ---- 본인 캐릭터: 클라이언트 예측 ----
      var myDir = 0;
      if (myState && w.me) {
        var canMove = s.ph === 'playing' && myState.s !== 'dead' && myState.cn && !w.ended && G.hooks.canControl();
        myDir = canMove ? G.hooks.inputDir() : 0;
        if (myDir !== w.sentDir) { w.sentDir = myDir; G.hooks.send('input', { d: myDir }); }
        if (myDir) {
          var np = MOVE.step(w.me, myDir, myState.ms * dt / 1000, HALF, this.blockedLocal.bind(this));
          w.me.x = np.x; w.me.y = np.y; w.myFacing = myDir;
        }
        var ex = myState.x - w.me.x, ey = myState.y - w.me.y, err = Math.sqrt(ex * ex + ey * ey);
        if (err > 1.2 || myState.s === 'dead' || s.ph !== 'playing') { w.me.x = myState.x; w.me.y = myState.y; }
        else if (!myDir) { var k1 = Math.min(1, dt / 1000 * 9); w.me.x += ex * k1; w.me.y += ey * k1; }
        else if (err > 0.55) { var k2 = Math.min(1, dt / 1000 * 5); w.me.x += ex * k2; w.me.y += ey * k2; }
      }

      // ---- 모든 캐릭터 렌더링 ----
      var renderT = now - CFG.INTERP_DELAY_MS;
      for (var id in w.players) {
        var pv = w.players[id];
        var ps = null;
        for (var j = 0; j < s.p.length; j++) if (s.p[j].id === id) { ps = s.p[j]; break; }
        if (!ps) continue;
        var pos, facing;
        if (id === w.myId && w.me && ps.s !== 'dead') { pos = w.me; facing = myDir || w.myFacing || ps.f; }
        else { pos = this.interpPos(id, renderT) || ps; facing = ps.f; }
        if (pv.rx == null) { pv.rx = pos.x; pv.ry = pos.y; }
        var mdx = pos.x - pv.rx, mdy = pos.y - pv.ry;
        pv.moving = Math.abs(mdx) + Math.abs(mdy) > 0.0015 * dt / 16;
        pv.rx = pos.x; pv.ry = pos.y;
        if (facing) pv.facing = facing;
        this.drawPlayer(pv, ps, dt, now);
      }

      // ---- 물풍선 / 아이템 애니메이션 ----
      for (var bid in w.balloons) {
        var b = w.balloons[bid];
        if (b.moving) continue;
        var left = Math.max(0, b.explodeAt - now);
        var speed = left < 800 ? 0.028 : left < 1600 ? 0.016 : 0.008; // 폭발 직전 점점 빨라짐
        var amp = left < 800 ? 0.09 : 0.05;
        var age = now - b.born;
        if (age > 300) {
          var ph = now * speed;
          b.img.setScale((0.95 + Math.sin(ph) * amp) / R, (0.95 - Math.sin(ph) * amp * 0.8) / R);
        }
      }
      for (var iid in w.items) {
        var it = w.items[iid];
        it.img.y = py(it.y) + 4 - 3 - Math.sin(now / 320 + it.phase) * 3;
      }
      // ---- 로봇청소기 ----
      var gs = w.gimmick;
      if (gs && gs.vac && gs.tx != null) {
        gs.vx += (gs.tx - gs.vx) * Math.min(1, dt / 1000 * 7);
        gs.vy += (gs.ty - gs.vy) * Math.min(1, dt / 1000 * 7);
        gs.vac.setPosition(px(gs.vx), py(gs.vy) + 6).setDepth(py(gs.vy) + 2);
      }
      // ---- 가구 뒤 캐릭터 가려짐 방지 ----
      if (!this._fadeT || now - this._fadeT > 120) {
        this._fadeT = now;
        for (var f = 0; f < w.furn.length; f++) {
          var fu = w.furn[f];
          if (!fu.tall) continue;
          var hide = false;
          for (var pid in w.players) {
            var q = w.players[pid];
            if (q.state === 'dead' || q.rx == null) continue;
            if (q.rx > fu.x0 - 0.3 && q.rx < fu.x1 + 0.3 && q.ry < fu.yBot + 0.6 && q.ry > fu.yTop - 0.4) { hide = true; break; }
          }
          var ta = hide ? 0.55 : 1;
          if (fu.img.alpha !== ta) fu.img.setAlpha(ta);
        }
      }
    }

    drawPlayer(pv, ps, dt, now) {
      var w = this.world;
      var x = px(pv.rx), y = py(pv.ry);
      var cid = pv.info.charId;
      var dead = ps.s === 'dead', trapped = ps.s === 'trapped';
      var dirName = DIRNAME[pv.facing] || 'down';
      var expr = 'normal', frame = 'idle';
      var offY = 0, rot = 0, sx = 1, sy = 1;

      if (dead) {
        var t = now - pv.deadAt;
        if (t > 1400) { pv.cont.setVisible(false); pv.label.setVisible(false); pv.timer.setVisible(false); if (pv.arrow) pv.arrow.setVisible(false); return; }
        expr = 'sad'; if (dirName === 'up') dirName = 'down';
        sy = 1 - Math.min(1, t / 1400) * 0.15;
        pv.cont.setAlpha(1 - Math.max(0, (t - 600) / 800));
        pv.bubble.setVisible(false);
      } else {
        pv.cont.setVisible(true).setAlpha(ps.cn ? 1 : 0.55);
        pv.label.setVisible(true);
        if (pv.winner) {
          expr = 'happy'; if (dirName === 'up') dirName = 'down';
          offY = -Math.abs(Math.sin(now / 160)) * 12;
        } else if (trapped) {
          expr = 'surprised'; if (dirName === 'up') dirName = 'down';
          rot = Math.sin(now / 90) * 8; // 버둥거림
          offY = -6 + Math.sin(now / 300) * 2;
        } else if (pv.moving) {
          pv.walkT += dt;
          frame = Math.floor(pv.walkT / 110) % 2 ? 'w1' : 'w2';
          offY = -Math.abs(Math.sin(pv.walkT / 110 * Math.PI / 2)) * 2.6;
          rot = Math.sin(pv.walkT / 220 * Math.PI) * 3;
        } else {
          pv.walkT = 0;
          sy = 1 + Math.sin(now / 520) * 0.018; // 호흡
          pv.blinkAt -= dt;
          if (pv.blinkAt < 0) { expr = 'blink'; if (pv.blinkAt < -130) pv.blinkAt = 2200 + Math.random() * 3000; }
          if (dirName === 'up') expr = 'normal';
        }
        if (pv.crouch > 0) { pv.crouch -= dt; sy *= 0.86; sx *= 1.06; }
      }
      if (dirName === 'up' && expr !== 'normal') expr = 'normal';
      var key = 'ch_' + cid + '_' + dirName + '_' + (expr === 'normal' ? frame : 'idle') + '_' + expr;
      if (pv.body.texture.key !== key) pv.body.setTexture(key);
      pv.body.setFlipX(pv.facing === 3);
      pv.body.setPosition(0, 1 + offY).setAngle(rot).setScale(CHAR_SCALE * sx, CHAR_SCALE * sy);
      pv.helmet.setPosition(pv.facing === 3 ? 1 : pv.facing === 4 ? -1 : 0, -53 + offY).setAngle(rot);
      pv.cont.setPosition(x, y).setDepth(y);
      // 감금 물방울
      pv.bubble.setVisible(trapped);
      if (trapped) {
        var bs = 1 + Math.sin(now / 200) * 0.03;
        pv.bubble.setPosition(0, -27 + offY * 0.5).setScale(1.08 * bs / R, 1.08 * (2 - bs) / R);
      }
      // 무적 표시 (부드러운 깜빡임)
      if (ps.inv && !dead) pv.body.setAlpha(0.65 + 0.35 * Math.abs(Math.sin(now / 160))); else pv.body.setAlpha(1);
      // 라벨 (맨 윗줄에서는 상단 HUD와 겹치지 않도록 발밑에 표시)
      var below = y - 63 < 56;
      pv.label.setOrigin(0.5, below ? 0 : 1).setPosition(x, below ? y + 10 : y - 63);
      if (pv.arrow) pv.arrow.setVisible(!dead).setFlipY(below).setPosition(x, below ? y + 34 + Math.abs(Math.sin(now / 260)) * 4 : y - 85 - Math.abs(Math.sin(now / 260)) * 4);
      if (trapped) {
        var left = Math.max(0, pv.trapLeft - (now - pv.trapAt));
        pv.timer.setText((left / 1000).toFixed(1)).setPosition(x + 24, y - 40).setVisible(true);
      } else pv.timer.setVisible(false);
    }
  }

  root.CJ_GAME = G;
})(typeof self !== 'undefined' ? self : this);
