'use strict';
/*
 * 雅静大王与凯文大王 · 联机农场服务器
 * - 静态文件服务 + WebSocket 房间同步
 * - 房间与农场状态保存在内存中（Render 免费版无持久磁盘，
 *   服务休眠/重启后房间与农场会重置，见 README 说明）
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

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

const rooms = new Map();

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
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code = '';
  do {
    code = Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function publicState(room) {
  const players = {};
  for (const key of Object.keys(CHARACTERS)) {
    const p = room.players[key];
    players[key] = p
      ? { taken: true, online: p.online, x: p.x, z: p.z, ry: p.ry, stamina: p.stamina, sleeping: !!p.sleeping }
      : { taken: false, online: false };
  }
  return { code: room.code, host: room.host, players, farm: room.farm };
}

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}
function broadcast(room, obj, exceptWs) {
  for (const key of Object.keys(room.players)) {
    const p = room.players[key];
    if (p && p.ws && p.ws !== exceptWs) send(p.ws, obj);
  }
}
function broadcastState(room) {
  broadcast(room, { type: 'state', state: publicState(room) });
}
function roomEvent(room, text) {
  broadcast(room, { type: 'event', text });
}

function checkGoals(room) {
  for (const goal of GOALS) {
    if (!room.farm.goalsDone.includes(goal.id) && room.farm.stats[goal.stat] >= goal.target) {
      room.farm.goalsDone.push(goal.id);
      room.farm.coins += goal.reward;
      roomEvent(room, `🎉 目标完成「${goal.label}」，奖励 ${goal.reward} 金币！`);
    }
  }
}

function nextDay(room, reason) {
  const farm = room.farm;
  farm.day += 1;
  farm.minutes = 6 * 60;
  farm.weather = Math.random() < 0.3 ? 'rainy' : 'sunny';
  for (const plot of farm.plots) {
    if (plot.state === 'planted' && (plot.watered || farm.weather === 'rainy')) plot.growth += 1;
    plot.watered = farm.weather === 'rainy' && plot.state === 'planted';
  }
  for (const tree of farm.trees) if (tree.hp <= 0 && Math.random() < 0.7) tree.hp = 3;
  for (const f of farm.forage) f.available = true;
  for (const key of Object.keys(room.players)) {
    const p = room.players[key];
    if (p) { p.stamina = 100; p.sleeping = false; }
  }
  roomEvent(room, reason === 'late'
    ? `🌙 夜深了，雅静大王和凯文大王回小屋休息，来到第 ${farm.day} 天。`
    : `☀️ 新的一天！第 ${farm.day} 天，${farm.weather === 'rainy' ? '今天下雨，作物自动喝饱水。' : '晴空万里。'}`);
  broadcastState(room);
}

// 游戏时钟：现实 1 秒 = 游戏 1 分钟
setInterval(() => {
  for (const room of rooms.values()) {
    const anyOnline = Object.values(room.players).some((p) => p && p.online);
    if (!anyOnline) continue;
    room.farm.minutes += 1;
    if (room.farm.minutes >= 24 * 60) nextDay(room, 'late');
    else if (room.farm.minutes % 10 === 0) broadcastState(room);
  }
}, 1000);

// 清理长时间无人的房间
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const anyOnline = Object.values(room.players).some((p) => p && p.online);
    if (!anyOnline && now - room.lastActive > 2 * 60 * 60 * 1000) rooms.delete(code);
  }
}, 10 * 60 * 1000);

function dist(p, t) { return Math.hypot(p.x - t.x, p.z - t.z); }

function handleAction(room, character, msg) {
  const player = room.players[character];
  const farm = room.farm;
  const name = CHARACTERS[character].name;
  const fail = (text) => send(player.ws, { type: 'error', text });
  const cost = (n) => {
    if (player.stamina < n) { fail('体力不够啦，吃点东西或回小屋睡觉恢复吧。'); return false; }
    player.stamina -= n;
    return true;
  };
  const done = (anim, text) => {
    broadcast(room, { type: 'anim', character, anim });
    if (text) roomEvent(room, text);
    checkGoals(room);
    broadcastState(room);
  };

  switch (msg.kind) {
    case 'till': case 'plant': case 'water': case 'harvest': {
      const plot = farm.plots[msg.plot];
      if (!plot || dist(player, PLOT_POS[msg.plot]) > 3.6) return fail('离田地太远啦，走近一点。');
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
      if (!tree || dist(player, TREE_POS[msg.tree]) > 3.6) return fail('离树太远啦。');
      if (tree.hp <= 0) return fail('这棵树已经砍倒啦，明天可能会长回来。');
      if (!cost(5)) return;
      tree.hp -= 1;
      farm.stats.chopped += 1;
      farm.inventory.wood += tree.hp === 0 ? 3 : 1;
      return done('chop', tree.hp === 0 ? `${name} 砍倒了一棵树，得到 3 份木材。` : `${name} 砍了树，得到 1 份木材。`);
    }
    case 'forage': {
      const node = farm.forage[msg.node];
      if (!node || dist(player, FORAGE_POS[msg.node]) > 3.2) return fail('离采集点太远啦。');
      if (!node.available) return fail('这里已经被采完啦，明天再来。');
      if (!cost(2)) return;
      node.available = false;
      farm.inventory[node.kind] += 1;
      return done('forage', `${name} 采到了${node.kind === 'berry' ? '野莓' : '蘑菇'}。`);
    }
    case 'fish': {
      if (dist(player, SPOTS.pond) > SPOTS.pond.r) return fail('走到池塘边再钓鱼吧。');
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
      if (dist(player, SPOTS.shipping) > SPOTS.shipping.r) return fail('走到出货箱旁边再卖东西吧。');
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
      if (dist(player, SPOTS.stall) > SPOTS.stall.r) return fail('走到种子小摊旁边再买种子吧。');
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
      if (dist(player, SPOTS.cottage) > SPOTS.cottage.r) return fail('回到小屋门口再睡觉吧。');
      player.sleeping = true;
      const online = Object.values(room.players).filter((p) => p && p.online);
      if (online.every((p) => p.sleeping)) return nextDay(room, 'sleep');
      broadcastState(room);
      return roomEvent(room, `${name} 已经躺下啦，等另一位大王也回小屋睡觉。`);
    }
    case 'emote': {
      if (['happy', 'shy', 'jump'].includes(msg.emote)) broadcast(room, { type: 'anim', character, anim: msg.emote });
      return;
    }
    default:
      return fail('这个动作还不会做。');
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
  }
  let filePath = path.join(PUBLIC_DIR, url.pathname === '/' ? 'index.html' : url.pathname);
  if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  let room = null;
  let character = null;

  const joinRoom = (targetRoom, charKey, token) => {
    const existing = targetRoom.players[charKey];
    if (existing && existing.token !== token) {
      send(ws, { type: 'error', text: `${CHARACTERS[charKey].name} 已经被对方控制啦，请选另一位大王。` });
      return false;
    }
    room = targetRoom;
    character = charKey;
    if (!existing) {
      targetRoom.players[charKey] = {
        token, ws, online: true,
        x: CHARACTERS[charKey].spawn.x, z: CHARACTERS[charKey].spawn.z, ry: 0,
        stamina: 100, sleeping: false, lastFish: 0,
      };
    } else {
      existing.ws = ws;
      existing.online = true;
    }
    targetRoom.lastActive = Date.now();
    send(ws, {
      type: 'joined', code: targetRoom.code, character: charKey,
      isHost: targetRoom.host === charKey, state: publicState(targetRoom),
    });
    broadcastState(targetRoom);
    roomEvent(targetRoom, `${CHARACTERS[charKey].name} 来到农场啦！`);
    return true;
  };

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'create' || msg.type === 'join') {
      const charKey = msg.character;
      if (!CHARACTERS[charKey] || typeof msg.token !== 'string' || msg.token.length < 8) {
        return send(ws, { type: 'error', text: '请选择雅静大王或凯文大王。' });
      }
      if (msg.type === 'create') {
        const code = makeCode();
        const newRoom = { code, host: charKey, players: {}, farm: newFarm(), lastActive: Date.now() };
        rooms.set(code, newRoom);
        joinRoom(newRoom, charKey, msg.token);
      } else {
        const code = String(msg.code || '').trim().toUpperCase();
        const target = rooms.get(code);
        if (!target) return send(ws, { type: 'error', text: '找不到这个房间号，请确认对方已经创建房间，且服务没有休眠重置。' });
        joinRoom(target, charKey, msg.token);
      }
      return;
    }

    if (!room || !character) return;
    room.lastActive = Date.now();
    const player = room.players[character];
    if (!player) return;

    if (msg.type === 'move') {
      const x = Math.max(-20, Math.min(20, Number(msg.x) || 0));
      const z = Math.max(-16, Math.min(16, Number(msg.z) || 0));
      // 简单防瞬移：单次上报位移过大则忽略
      if (Math.hypot(x - player.x, z - player.z) > 4) return;
      player.x = x; player.z = z; player.ry = Number(msg.ry) || 0;
      broadcast(room, {
        type: 'player', character, x, z, ry: player.ry,
        moving: !!msg.moving, jumping: !!msg.jumping, y: Number(msg.y) || 0,
      }, ws);
    } else if (msg.type === 'action') {
      handleAction(room, character, msg);
    } else if (msg.type === 'reset') {
      if (room.host !== character) return send(ws, { type: 'error', text: '只有创建房间的房主可以重置农场。' });
      room.farm = newFarm();
      for (const key of Object.keys(room.players)) {
        const p = room.players[key];
        if (p) { p.stamina = 100; p.sleeping = false; p.x = CHARACTERS[key].spawn.x; p.z = CHARACTERS[key].spawn.z; }
      }
      roomEvent(room, '农场已经重置，重新开始啦！');
      broadcastState(room);
    } else if (msg.type === 'leave') {
      delete room.players[character];
      if (room.host === character) {
        const other = Object.keys(room.players)[0];
        if (other) room.host = other;
      }
      roomEvent(room, `${CHARACTERS[character].name} 离开了农场。`);
      broadcastState(room);
      if (Object.keys(room.players).length === 0) rooms.delete(room.code);
      room = null; character = null;
      send(ws, { type: 'left' });
    } else if (msg.type === 'ping') {
      send(ws, { type: 'pong' });
    }
  });

  ws.on('close', () => {
    if (room && character && room.players[character] && room.players[character].ws === ws) {
      room.players[character].online = false;
      room.players[character].ws = null;
      room.lastActive = Date.now();
      broadcastState(room);
      roomEvent(room, `${CHARACTERS[character].name} 暂时离线啦，角色会留在原地等你回来。`);
    }
  });
});

server.listen(PORT, () => {
  console.log(`雅静大王与凯文大王联机农场已启动：http://localhost:${PORT}`);
});
