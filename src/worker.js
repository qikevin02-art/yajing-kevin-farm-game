/*
 * 雅静大王与凯文大王 · 联机农场（Cloudflare Workers + Durable Objects 版）
 *
 * - 静态文件由 Workers Static Assets 提供（public/ 目录，见 wrangler.jsonc）
 * - 一个房间一个 Durable Object 实例（按 6 位房间号 idFromName 路由）
 * - WebSocket Hibernation API（ctx.acceptWebSocket）：空闲时 DO 可休眠，
 *   不按常驻进程计费；农场状态持久化在 DO storage（SQLite backend），
 *   休眠/重启后房间号与农场进度都还在。
 * - 游戏时钟用时间戳推算（现实 1 秒 = 游戏 1 分钟，仅有人在线时走），
 *   并用 DO alarm 每 10 游戏分钟广播一次状态，不依赖常驻 setInterval。
 * - 服务端逻辑与 Node 版 server.js 保持一致（动作校验、体力、目标、
 *   防重复收获/扣钱、角色占用与 token 重连）。
 *
 * 协议差异（相对 Node 版，客户端已做双模式兼容）：
 * - 创建房间：POST /api/create {character, token} -> {code}
 *   （Worker 生成房间号并向对应 DO 初始化，冲突自动重试）
 * - 加入房间：WebSocket 连接 /ws?room=CODE&character=yajing|kevin&token=...
 *   连接成功后 DO 直接下发 {type:'joined', ...}；房间不存在/角色被占用
 *   时下发 {type:'error', text} 并关闭连接。
 * - 连接后消息与 Node 版一致：move / action / reset / leave / ping，
 *   服务端下发 state / player / anim / event / error / left / pong。
 */

const CHARACTERS = {
  yajing: { name: '雅静大王', spawn: { x: -2, z: -2 } },
  kevin: { name: '凯文大王', spawn: { x: 2, z: -2 } },
};

// 与客户端 public/game.js 保持一致的农场布局（仅用于服务端距离校验）
const PLOT_POS = [];
for (let r = 0; r < 3; r++) for (let c = 0; c < 5; c++) PLOT_POS.push({ x: -6 + c * 3, z: 2 + r * 3 });
const TREE_POS = [
  { x: -17, z: -4 }, { x: -17, z: 4 }, { x: -14, z: 11 }, { x: -6, z: 13 },
  { x: 4, z: 13 }, { x: 17, z: -6 }, { x: 17, z: 1 }, { x: 10, z: -13 },
];
const FORAGE_POS = [
  { x: -10, z: 6, kind: 'berry' }, { x: 8, z: 5, kind: 'mushroom' },
  { x: -16, z: -11, kind: 'mushroom' }, { x: 15, z: 13, kind: 'berry' },
  { x: 0, z: -13, kind: 'berry' }, { x: -12, z: 13, kind: 'mushroom' },
];
const SPOTS = {
  shipping: { x: -8, z: -7, r: 3.6 },
  stall: { x: 8, z: -9, r: 3.6 },
  cottage: { x: -13, z: -10, r: 5.2 },
  pond: { x: 13, z: 9, r: 7.2 },
};
const CROPS = {
  carrot: { seedKey: 'carrotSeeds', itemKey: 'carrot', seedPrice: 20, sellPrice: 45, days: 1, label: '胡萝卜' },
  strawberry: { seedKey: 'strawberrySeeds', itemKey: 'strawberry', seedPrice: 40, sellPrice: 95, days: 2, label: '草莓' },
  pumpkin: { seedKey: 'pumpkinSeeds', itemKey: 'pumpkin', seedPrice: 70, sellPrice: 180, days: 3, label: '南瓜' },
};
const SELL_PRICES = { carrot: 45, strawberry: 95, pumpkin: 180, wood: 15, fish: 60, berry: 25, mushroom: 35 };
const GOALS = [
  { id: 'plant10', label: '累计播种 10 次', target: 10, stat: 'planted', reward: 100 },
  { id: 'harvest5', label: '累计收获 5 次', target: 5, stat: 'harvested', reward: 150 },
  { id: 'earn500', label: '累计卖出 500 金币', target: 500, stat: 'earned', reward: 200 },
  { id: 'chop10', label: '累计砍树 10 次', target: 10, stat: 'chopped', reward: 100 },
];
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function newFarm() {
  return {
    day: 1,
    minutes: 6 * 60,
    weather: 'sunny',
    coins: 200,
    inventory: {
      carrotSeeds: 5, strawberrySeeds: 3, pumpkinSeeds: 2,
      carrot: 0, strawberry: 0, pumpkin: 0, wood: 0, fish: 0, berry: 0, mushroom: 0,
    },
    plots: PLOT_POS.map(() => ({ state: 'grass', crop: null, growth: 0, watered: false })),
    trees: TREE_POS.map(() => ({ hp: 3 })),
    forage: FORAGE_POS.map((f) => ({ kind: f.kind, available: true })),
    stats: { planted: 0, harvested: 0, earned: 0, chopped: 0 },
    goalsDone: [],
  };
}

function makeCode() {
  const buf = new Uint8Array(6);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
}

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function validJoinParams(character, token) {
  return !!CHARACTERS[character] && typeof token === 'string' && token.length >= 8 && token.length <= 128;
}

/* ================= Worker 入口 ================= */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/healthz') {
      return jsonResponse({ ok: true, platform: 'cloudflare-workers' });
    }

    // 创建房间：生成房间号 -> 对应 DO 初始化（已存在则换号重试，避免冲突）
    if (url.pathname === '/api/create') {
      if (request.method !== 'POST') return jsonResponse({ error: 'method not allowed' }, 405);
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: '请选择雅静大王或凯文大王。' }, 400); }
      const { character, token } = body || {};
      if (!validJoinParams(character, token)) {
        return jsonResponse({ error: '请选择雅静大王或凯文大王。' }, 400);
      }
      for (let attempt = 0; attempt < 12; attempt++) {
        const code = makeCode();
        const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
        const res = await stub.fetch('https://room.internal/init', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, character, token }),
        });
        if (res.status === 201) return jsonResponse({ code });
        if (res.status !== 409) return jsonResponse({ error: '创建房间失败，请重试。' }, 502);
        // 409 = 房间号已被占用，换一个再试
      }
      return jsonResponse({ error: '创建房间失败，请重试。' }, 503);
    }

    // WebSocket：按房间号路由到对应 DO
    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') {
        return new Response('Expected WebSocket upgrade', { status: 426 });
      }
      const code = String(url.searchParams.get('room') || '').trim().toUpperCase();
      if (!/^[A-Z0-9]{6}$/.test(code)) {
        return new Response('Invalid room code', { status: 400 });
      }
      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      return stub.fetch(request);
    }

    // 其余请求交给静态资源（public/）；正常情况下静态资源会先于 Worker 命中
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('Not found', { status: 404 });
  },
};

/* ================= 房间 Durable Object ================= */

export class FarmRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.room = null; // {code, host, players, farm, lastActive, clockAnchor}
    this.ready = ctx.blockConcurrencyWhile(async () => {
      this.room = (await ctx.storage.get('room')) || null;
      if (this.room) this.reconcileOnline();
    });
  }

  /* ---------- 持久化与在线状态 ---------- */

  async save() {
    if (this.room) await this.ctx.storage.put('room', this.room);
  }

  sockets() {
    return this.ctx.getWebSockets();
  }

  attachment(ws) {
    try { return ws.deserializeAttachment() || {}; } catch { return {}; }
  }

  // DO 休眠唤醒后，按仍存活的 WebSocket 恢复 online 标记
  reconcileOnline() {
    const onlineChars = new Set(
      this.sockets().map((ws) => this.attachment(ws).character).filter(Boolean),
    );
    for (const key of Object.keys(this.room.players)) {
      const p = this.room.players[key];
      if (p) p.online = onlineChars.has(key);
    }
  }

  anyOnline() {
    return this.sockets().some((ws) => this.attachment(ws).character);
  }

  /* ---------- 游戏时钟（时间戳推算 + alarm） ---------- */

  // 把 farm.minutes 推算到当前时刻；跨天则结算新的一天。返回是否跨天。
  tickClock() {
    const room = this.room;
    if (!room || !room.clockAnchor) return false;
    const now = Date.now();
    const elapsed = Math.floor((now - room.clockAnchor) / 1000); // 现实1秒=游戏1分钟
    if (elapsed <= 0) return false;
    room.clockAnchor += elapsed * 1000;
    room.farm.minutes += elapsed;
    let crossed = false;
    while (room.farm.minutes >= 24 * 60) {
      room.farm.minutes -= 18 * 60; // 24:00 -> 次日 06:00
      this.applyNextDay();
      crossed = true;
    }
    if (crossed) {
      this.roomEvent(`🌙 夜深了，雅静大王和凯文大王回小屋休息，来到第 ${room.farm.day} 天。`);
      this.broadcastState();
    }
    return crossed;
  }

  applyNextDay() {
    const farm = this.room.farm;
    farm.day += 1;
    farm.weather = Math.random() < 0.3 ? 'rainy' : 'sunny';
    for (const plot of farm.plots) {
      if (plot.state === 'planted' && (plot.watered || farm.weather === 'rainy')) plot.growth += 1;
      plot.watered = farm.weather === 'rainy' && plot.state === 'planted';
    }
    for (const tree of farm.trees) if (tree.hp <= 0 && Math.random() < 0.7) tree.hp = 3;
    for (const f of farm.forage) f.available = true;
    for (const key of Object.keys(this.room.players)) {
      const p = this.room.players[key];
      if (p) { p.stamina = 100; p.sleeping = false; }
    }
  }

  nextDay(reason) {
    const farm = this.room.farm;
    this.applyNextDay();
    farm.minutes = 6 * 60;
    if (this.room.clockAnchor) this.room.clockAnchor = Date.now();
    this.roomEvent(reason === 'late'
      ? `🌙 夜深了，雅静大王和凯文大王回小屋休息，来到第 ${farm.day} 天。`
      : `☀️ 新的一天！第 ${farm.day} 天，${farm.weather === 'rainy' ? '今天下雨，作物自动喝饱水。' : '晴空万里。'}`);
    this.broadcastState();
  }

  async scheduleAlarm() {
    if (!this.room || !this.anyOnline()) return;
    // 每 10 游戏分钟（= 现实 10 秒）广播一次时钟/状态，与 Node 版节奏一致
    const minutes = this.room.farm.minutes;
    const untilBoundary = ((10 - (minutes % 10)) % 10) || 10;
    await this.ctx.storage.setAlarm(Date.now() + untilBoundary * 1000);
  }

  async alarm() {
    await this.ready;
    if (!this.room) return;
    if (!this.anyOnline()) {
      // 无人在线：冻结时钟（与 Node 版一致，无人时时间不走）
      this.tickClock();
      this.room.clockAnchor = null;
      await this.save();
      return;
    }
    this.tickClock();
    this.broadcastState();
    await this.save(); // 顺带持久化最新位置/时钟
    await this.scheduleAlarm();
  }

  /* ---------- 消息发送 ---------- */

  publicState() {
    const room = this.room;
    const players = {};
    for (const key of Object.keys(CHARACTERS)) {
      const p = room.players[key];
      players[key] = p
        ? { taken: true, online: p.online, x: p.x, z: p.z, ry: p.ry, stamina: p.stamina, sleeping: !!p.sleeping }
        : { taken: false, online: false };
    }
    return { code: room.code, host: room.host, players, farm: room.farm };
  }

  send(ws, obj) {
    try { ws.send(JSON.stringify(obj)); } catch { /* 连接已断开 */ }
  }

  broadcast(obj, exceptWs) {
    for (const ws of this.sockets()) {
      if (ws !== exceptWs && this.attachment(ws).character) this.send(ws, obj);
    }
  }

  broadcastState() {
    if (this.room) this.broadcast({ type: 'state', state: this.publicState() });
  }

  roomEvent(text) {
    this.broadcast({ type: 'event', text });
  }

  checkGoals() {
    for (const goal of GOALS) {
      if (!this.room.farm.goalsDone.includes(goal.id)
        && this.room.farm.stats[goal.stat] >= goal.target) {
        this.room.farm.goalsDone.push(goal.id);
        this.room.farm.coins += goal.reward;
        this.roomEvent(`🎉 目标完成「${goal.label}」，奖励 ${goal.reward} 金币！`);
      }
    }
  }

  /* ---------- HTTP / WebSocket 接入 ---------- */

  async fetch(request) {
    await this.ready;
    const url = new URL(request.url);

    // 内部初始化（仅 Worker 调用）：房间已存在返回 409 触发换号重试
    if (url.pathname === '/init' && request.method === 'POST') {
      if (this.room) return jsonResponse({ error: 'room exists' }, 409);
      const { code, character, token } = await request.json();
      if (!validJoinParams(character, token) || !/^[A-Z0-9]{6}$/.test(code || '')) {
        return jsonResponse({ error: 'invalid' }, 400);
      }
      this.room = {
        code,
        host: character,
        players: {
          [character]: {
            token, online: false,
            x: CHARACTERS[character].spawn.x, z: CHARACTERS[character].spawn.z, ry: 0,
            stamina: 100, sleeping: false, lastFish: 0,
          },
        },
        farm: newFarm(),
        lastActive: Date.now(),
        clockAnchor: null,
      };
      await this.save();
      return jsonResponse({ code }, 201);
    }

    if (request.headers.get('Upgrade') === 'websocket') {
      return this.handleWebSocket(request, url);
    }
    return new Response('Not found', { status: 404 });
  }

  rejectWebSocket(text) {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ character: null, rejected: true });
    this.send(server, { type: 'error', text });
    try { server.close(1008, 'rejected'); } catch { /* ignore */ }
    return new Response(null, { status: 101, webSocket: client });
  }

  async handleWebSocket(request, url) {
    const character = url.searchParams.get('character');
    const token = url.searchParams.get('token') || '';
    if (!validJoinParams(character, token)) {
      return this.rejectWebSocket('请选择雅静大王或凯文大王。');
    }
    if (!this.room) {
      return this.rejectWebSocket('找不到这个房间号，请确认对方已经创建房间。');
    }
    const existing = this.room.players[character];
    if (existing && existing.token !== token) {
      return this.rejectWebSocket(`${CHARACTERS[character].name} 已经被对方控制啦，请选另一位大王。`);
    }

    this.tickClock();
    if (!existing) {
      this.room.players[character] = {
        token, online: true,
        x: CHARACTERS[character].spawn.x, z: CHARACTERS[character].spawn.z, ry: 0,
        stamina: 100, sleeping: false, lastFish: 0,
      };
    } else {
      existing.online = true;
    }
    this.room.lastActive = Date.now();
    if (!this.room.clockAnchor) this.room.clockAnchor = Date.now();

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ character, sid: crypto.randomUUID() });

    this.send(server, {
      type: 'joined', code: this.room.code, character,
      isHost: this.room.host === character, state: this.publicState(),
    });
    this.broadcastState();
    this.roomEvent(`${CHARACTERS[character].name} 来到农场啦！`);
    await this.save();
    await this.scheduleAlarm();
    return new Response(null, { status: 101, webSocket: client });
  }

  /* ---------- 连接后消息 ---------- */

  async webSocketMessage(ws, raw) {
    await this.ready;
    let msg;
    try { msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw)); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;

    const { character } = this.attachment(ws);
    if (!character || !this.room) {
      // 已被拒绝的连接或未加入：忽略客户端兼容模式下补发的 create/join
      if (msg.type === 'ping') this.send(ws, { type: 'pong' });
      return;
    }
    const player = this.room.players[character];
    if (!player) return;

    this.room.lastActive = Date.now();

    if (msg.type === 'move') {
      const x = Math.max(-20, Math.min(20, Number(msg.x) || 0));
      const z = Math.max(-16, Math.min(16, Number(msg.z) || 0));
      // 简单防瞬移：单次上报位移过大则忽略（与 Node 版一致）
      if (Math.hypot(x - player.x, z - player.z) > 4) return;
      player.x = x; player.z = z; player.ry = Number(msg.ry) || 0;
      this.broadcast({
        type: 'player', character, x, z, ry: player.ry,
        moving: !!msg.moving, jumping: !!msg.jumping, y: Number(msg.y) || 0,
      }, ws);
      // 位置不逐条写 storage，由 alarm（每 10 秒）统一持久化，避免写放大
    } else if (msg.type === 'action') {
      this.tickClock();
      this.handleAction(ws, character, msg);
      await this.save();
      await this.scheduleAlarm();
    } else if (msg.type === 'reset') {
      if (this.room.host !== character) {
        return this.send(ws, { type: 'error', text: '只有创建房间的房主可以重置农场。' });
      }
      this.room.farm = newFarm();
      if (this.room.clockAnchor) this.room.clockAnchor = Date.now();
      for (const key of Object.keys(this.room.players)) {
        const p = this.room.players[key];
        if (p) { p.stamina = 100; p.sleeping = false; p.x = CHARACTERS[key].spawn.x; p.z = CHARACTERS[key].spawn.z; }
      }
      this.roomEvent('农场已经重置，重新开始啦！');
      this.broadcastState();
      await this.save();
    } else if (msg.type === 'leave') {
      delete this.room.players[character];
      if (this.room.host === character) {
        const other = Object.keys(this.room.players)[0];
        if (other) this.room.host = other;
      }
      ws.serializeAttachment({ character: null, left: true });
      this.roomEvent(`${CHARACTERS[character].name} 离开了农场。`);
      this.send(ws, { type: 'left' });
      if (Object.keys(this.room.players).length === 0) {
        // 房间空了：删除持久化状态，房间号释放
        this.room = null;
        await this.ctx.storage.deleteAlarm();
        await this.ctx.storage.deleteAll();
      } else {
        this.broadcastState();
        await this.save();
      }
    } else if (msg.type === 'ping') {
      this.send(ws, { type: 'pong' });
    }
    // create/join 在 Cloudflare 版走 HTTP + 连接参数，此处忽略（客户端双模式兼容）
  }

  async webSocketClose(ws) {
    await this.handleDisconnect(ws);
  }

  async webSocketError(ws) {
    await this.handleDisconnect(ws);
  }

  async handleDisconnect(ws) {
    await this.ready;
    const att = this.attachment(ws);
    if (!att.character || att.closed || !this.room) return;
    try { ws.serializeAttachment({ ...att, closed: true }); } catch { /* ignore */ }

    const character = att.character;
    // 同一角色还有其他连接（重连竞态）时保持在线
    const stillConnected = this.sockets().some(
      (s) => s !== ws && this.attachment(s).character === character && !this.attachment(s).closed,
    );
    if (stillConnected) return;

    const player = this.room.players[character];
    if (!player) return;
    player.online = false;
    this.room.lastActive = Date.now();
    this.tickClock();
    if (!this.anyOnline()) {
      this.room.clockAnchor = null;
      await this.ctx.storage.deleteAlarm();
    }
    this.broadcastState();
    this.roomEvent(`${CHARACTERS[character].name} 暂时离线啦，角色会留在原地等你回来。`);
    await this.save();
  }

  /* ---------- 农场动作（与 server.js 逻辑一致） ---------- */

  handleAction(ws, character, msg) {
    const room = this.room;
    const player = room.players[character];
    const farm = room.farm;
    const name = CHARACTERS[character].name;
    const dist = (t) => Math.hypot(player.x - t.x, player.z - t.z);
    const fail = (text) => this.send(ws, { type: 'error', text });
    const cost = (n) => {
      if (player.stamina < n) { fail('体力不够啦，吃点东西或回小屋睡觉恢复吧。'); return false; }
      player.stamina -= n;
      return true;
    };
    const done = (anim, text) => {
      this.broadcast({ type: 'anim', character, anim });
      if (text) this.roomEvent(text);
      this.checkGoals();
      this.broadcastState();
    };

    switch (msg.kind) {
      case 'till': case 'plant': case 'water': case 'harvest': {
        const plot = farm.plots[msg.plot];
        if (!plot || dist(PLOT_POS[msg.plot]) > 3.6) return fail('离田地太远啦，走近一点。');
        if (msg.kind === 'till') {
          if (plot.state !== 'grass') return fail('这块地已经开垦过啦。');
          if (!cost(4)) return;
          plot.state = 'tilled';
          return done('till', `${name} 开垦了一块田地。`);
        }
        if (msg.kind === 'plant') {
          const crop = CROPS[msg.crop];
          if (!crop) return fail('没有这种种子。');
          if (plot.state !== 'tilled') return fail(plot.state === 'grass' ? '先用锄头开垦这块地。' : '这块地已经种上啦。');
          if (farm.inventory[crop.seedKey] <= 0) return fail(`${crop.label}种子不够啦，去种子小摊买一点吧。`);
          if (!cost(3)) return;
          farm.inventory[crop.seedKey] -= 1;
          plot.state = 'planted'; plot.crop = msg.crop; plot.growth = 0; plot.watered = false;
          farm.stats.planted += 1;
          return done('plant', `${name} 种下了${crop.label}。`);
        }
        if (msg.kind === 'water') {
          if (plot.state !== 'planted') return fail('这里还没有作物。');
          if (plot.watered) return fail('已经浇过水啦。');
          if (!cost(2)) return;
          plot.watered = true;
          return done('water', `${name} 给作物浇了水。`);
        }
        // harvest
        if (plot.state !== 'planted') return fail('这里没有可收获的作物。');
        const crop = CROPS[plot.crop];
        if (plot.growth < crop.days) return fail(`${crop.label}还没长大，再等 ${crop.days - plot.growth} 天。`);
        if (!cost(3)) return;
        farm.inventory[crop.itemKey] += 2;
        farm.stats.harvested += 1;
        plot.state = 'tilled'; plot.crop = null; plot.growth = 0; plot.watered = false;
        return done('harvest', `${name} 收获了 2 个${crop.label}！`);
      }
      case 'chop': {
        const tree = farm.trees[msg.tree];
        if (!tree || dist(TREE_POS[msg.tree]) > 3.6) return fail('离树太远啦。');
        if (tree.hp <= 0) return fail('这棵树已经砍倒啦，明天可能会长回来。');
        if (!cost(5)) return;
        tree.hp -= 1;
        farm.stats.chopped += 1;
        farm.inventory.wood += tree.hp === 0 ? 3 : 1;
        return done('chop', tree.hp === 0 ? `${name} 砍倒了一棵树，得到 3 份木材。` : `${name} 砍了树，得到 1 份木材。`);
      }
      case 'forage': {
        const node = farm.forage[msg.node];
        if (!node || dist(FORAGE_POS[msg.node]) > 3.2) return fail('离采集点太远啦。');
        if (!node.available) return fail('这里已经被采完啦，明天再来。');
        if (!cost(2)) return;
        node.available = false;
        farm.inventory[node.kind] += 1;
        return done('forage', `${name} 采到了${node.kind === 'berry' ? '野莓' : '蘑菇'}。`);
      }
      case 'fish': {
        if (dist(SPOTS.pond) > SPOTS.pond.r) return fail('走到池塘边再钓鱼吧。');
        const now = Date.now();
        if (player.lastFish && now - player.lastFish < 3000) return fail('鱼还没上钩，稍等一下。');
        if (!cost(4)) return;
        player.lastFish = now;
        if (Math.random() < 0.75) {
          farm.inventory.fish += 1;
          return done('fish', `${name} 钓到了一条鱼！`);
        }
        return done('fish', `${name} 这次没钓到，鱼跑掉啦。`);
      }
      case 'sell': {
        if (dist(SPOTS.shipping) > SPOTS.shipping.r) return fail('走到出货箱旁边再卖东西吧。');
        let total = 0;
        for (const [key, price] of Object.entries(SELL_PRICES)) {
          total += farm.inventory[key] * price;
          farm.inventory[key] = 0;
        }
        if (total <= 0) return fail('背包里没有可卖的东西。');
        farm.coins += total;
        farm.stats.earned += total;
        return done('sell', `${name} 把收获放进出货箱，卖了 ${total} 金币！`);
      }
      case 'buy': {
        if (dist(SPOTS.stall) > SPOTS.stall.r) return fail('走到种子小摊旁边再买种子吧。');
        const crop = CROPS[msg.crop];
        if (!crop) return fail('小摊没有这种种子。');
        const count = Math.max(1, Math.min(10, Number(msg.count) || 1));
        const total = crop.seedPrice * count;
        if (farm.coins < total) return fail('金币不够啦，先去卖点收获吧。');
        farm.coins -= total;
        farm.inventory[crop.seedKey] += count;
        return done('buy', `${name} 买了 ${count} 包${crop.label}种子，花了 ${total} 金币。`);
      }
      case 'eat': {
        const food = { berry: 20, mushroom: 25, carrot: 15, strawberry: 20, fish: 35 }[msg.item];
        if (!food || farm.inventory[msg.item] <= 0) return fail('背包里没有这个食物。');
        farm.inventory[msg.item] -= 1;
        player.stamina = Math.min(100, player.stamina + food);
        return done('eat', `${name} 吃了点东西，恢复了体力。`);
      }
      case 'sleep': {
        if (dist(SPOTS.cottage) > SPOTS.cottage.r) return fail('回到小屋门口再睡觉吧。');
        player.sleeping = true;
        const online = Object.values(room.players).filter((p) => p && p.online);
        if (online.every((p) => p.sleeping)) return this.nextDay('sleep');
        this.broadcastState();
        return this.roomEvent(`${name} 已经躺下啦，等另一位大王也回小屋睡觉。`);
      }
      case 'emote': {
        if (['happy', 'shy', 'jump'].includes(msg.emote)) {
          this.broadcast({ type: 'anim', character, anim: msg.emote });
        }
        return;
      }
      default:
        return fail('这个动作还不会做。');
    }
  }
}
