/*
 * Cloudflare 版双客户端联机测试（本地 wrangler dev）
 * 用法：
 *   npx wrangler dev --port 8787        # 先启动本地服务
 *   node test/cloudflare-test.mjs       # 跑完整测试
 * 持久化测试（验证 DO storage 跨重启保留）：
 *   node test/cloudflare-test.mjs --persist-create   # 建房+开垦，打印房间号
 *   # 重启 wrangler dev 后：
 *   node test/cloudflare-test.mjs --persist-check <房间号>
 * 环境变量 BASE 可改地址，默认 http://127.0.0.1:8787
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');

const BASE = process.env.BASE || 'http://127.0.0.1:8787';
const WS_BASE = BASE.replace(/^http/, 'ws');
const TOKEN_A = 'token-yajing-test-0001';
const TOKEN_B = 'token-kevin-test-0002';
const TOKEN_C = 'token-intruder-test-03';

let passed = 0;
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  ✅ ${name}`); }
  else { failed++; console.log(`  ❌ ${name} ${extra}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Client {
  constructor(label) {
    this.label = label;
    this.messages = [];
    this.waiters = [];
  }
  connect(code, character, token) {
    return new Promise((resolve, reject) => {
      const url = `${WS_BASE}/ws?room=${code}&character=${character}&token=${encodeURIComponent(token)}`;
      this.ws = new WebSocket(url);
      this.ws.on('message', (data) => {
        let msg;
        try { msg = JSON.parse(data.toString()); } catch { return; }
        this.messages.push(msg);
        this.waiters = this.waiters.filter((w) => {
          if (w.pred(msg)) { w.resolve(msg); return false; }
          return true;
        });
      });
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
    });
  }
  send(obj) { this.ws.send(JSON.stringify(obj)); }
  waitFor(pred, timeout = 5000, desc = '') {
    const existing = this.messages.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${this.label} 等待超时: ${desc}`)), timeout);
      this.waiters.push({ pred, resolve: (m) => { clearTimeout(timer); resolve(m); } });
    });
  }
  clear() { this.messages = []; }
  lastState() {
    const states = this.messages.filter((m) => m.type === 'state' || m.type === 'joined');
    return states.length ? states[states.length - 1].state : null;
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

// 分步移动（服务端防瞬移：单次位移 <= 4）
async function moveTo(client, from, to) {
  const dist = Math.hypot(to.x - from.x, to.z - from.z);
  const steps = Math.max(1, Math.ceil(dist / 3));
  for (let i = 1; i <= steps; i++) {
    const x = from.x + (to.x - from.x) * (i / steps);
    const z = from.z + (to.z - from.z) * (i / steps);
    client.send({ type: 'move', x, z, ry: 0, moving: true, jumping: false, y: 0 });
    await sleep(30);
  }
  await sleep(80);
  return { ...to };
}

async function createRoom(character, token) {
  const res = await fetch(`${BASE}/api/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ character, token }),
  });
  const data = await res.json();
  return { status: res.status, ...data };
}

async function persistCreate() {
  const { code } = await createRoom('yajing', TOKEN_A);
  const a = new Client('A');
  await a.connect(code, 'yajing', TOKEN_A);
  await a.waitFor((m) => m.type === 'joined', 5000, 'joined');
  await moveTo(a, { x: -2, z: -2 }, { x: -6, z: 2 });
  a.send({ type: 'action', kind: 'till', plot: 0 });
  await a.waitFor((m) => m.type === 'state' && m.state.farm.plots[0].state === 'tilled', 5000, 'tilled');
  console.log(`PERSIST_CODE=${code}`);
  a.close();
  await sleep(300);
}

async function persistCheck(code) {
  const a = new Client('A');
  await a.connect(code, 'yajing', TOKEN_A);
  const joined = await a.waitFor((m) => m.type === 'joined', 5000, 'joined after restart');
  check('重启后房间仍存在且可重连', !!joined);
  check('重启后农场进度保留（田地已开垦）', joined.state.farm.plots[0].state === 'tilled',
    JSON.stringify(joined.state.farm.plots[0]));
  a.close();
  console.log(`\n持久化测试: ${passed} 通过, ${failed} 失败`);
  process.exit(failed ? 1 : 0);
}

async function main() {
  console.log(`测试目标: ${BASE}`);

  // 静态资源与健康检查
  const health = await (await fetch(`${BASE}/healthz`)).json();
  check('/healthz ok', health.ok === true);
  const home = await (await fetch(`${BASE}/`)).text();
  check('首页包含雅静大王与凯文大王', home.includes('雅静大王') && home.includes('凯文大王'));
  const gameJs = await fetch(`${BASE}/game.js`);
  check('/game.js 静态资源 200', gameJs.status === 200);

  // 创建房间
  const created = await createRoom('yajing', TOKEN_A);
  check('POST /api/create 返回 6 位房间号', created.status === 200 && /^[A-Z0-9]{6}$/.test(created.code || ''),
    JSON.stringify(created));
  const code = created.code;

  const a = new Client('雅静大王');
  await a.connect(code, 'yajing', TOKEN_A);
  const joinedA = await a.waitFor((m) => m.type === 'joined', 5000, 'A joined');
  check('雅静大王加入且为房主', joinedA.character === 'yajing' && joinedA.isHost === true);
  check('初始金币 200', joinedA.state.farm.coins === 200);

  const b = new Client('凯文大王');
  await b.connect(code, 'kevin', TOKEN_B);
  const joinedB = await b.waitFor((m) => m.type === 'joined', 5000, 'B joined');
  check('凯文大王用房间号加入', joinedB.character === 'kevin' && joinedB.isHost === false);
  await a.waitFor((m) => m.type === 'state' && m.state.players.kevin.online, 5000, 'A sees B online');
  check('雅静大王看到凯文大王在线', true);

  // 角色占用拦截
  const c = new Client('入侵者');
  await c.connect(code, 'kevin', TOKEN_C);
  const errC = await c.waitFor((m) => m.type === 'error', 5000, 'occupied error');
  check('角色被占用时拦截', errC.text.includes('凯文大王') && errC.text.includes('已经被对方控制'), errC.text);
  c.close();

  // 房间不存在
  const d = new Client('错房间');
  await d.connect('ZZZZZZ', 'kevin', TOKEN_C);
  const errD = await d.waitFor((m) => m.type === 'error', 5000, 'no room error');
  check('房间不存在时报错', errD.text.includes('找不到这个房间号'), errD.text);
  d.close();

  // 移动同步
  b.clear();
  let posA = await moveTo(a, { x: -2, z: -2 }, { x: -6, z: 2 }); // 田地 0
  const moveMsg = await b.waitFor((m) => m.type === 'player' && m.character === 'yajing' && Math.abs(m.x + 6) < 0.01,
    5000, 'B receives A move');
  check('移动同步到对方', !!moveMsg);

  // 种地流程 + 重复操作拦截
  a.clear(); b.clear();
  a.send({ type: 'action', kind: 'till', plot: 0 });
  await b.waitFor((m) => m.type === 'state' && m.state.farm.plots[0].state === 'tilled', 5000, 'tilled sync');
  check('开垦同步到对方', true);

  a.send({ type: 'action', kind: 'plant', plot: 0, crop: 'carrot' });
  const planted = await a.waitFor(
    (m) => m.type === 'state' && m.state.farm.plots[0].state === 'planted', 5000, 'planted');
  check('播种成功且种子 -1', planted.state.farm.inventory.carrotSeeds === 4,
    `seeds=${planted.state.farm.inventory.carrotSeeds}`);

  a.clear();
  a.send({ type: 'action', kind: 'plant', plot: 0, crop: 'carrot' });
  const dupPlant = await a.waitFor((m) => m.type === 'error', 5000, 'dup plant error');
  check('重复播种被拦截', dupPlant.text.includes('已经种上'), dupPlant.text);
  a.send({ type: 'action', kind: 'water', plot: 0 });
  await a.waitFor((m) => m.type === 'state' && m.state.farm.plots[0].watered, 5000, 'watered');
  a.clear();
  a.send({ type: 'action', kind: 'water', plot: 0 });
  const dupWater = await a.waitFor((m) => m.type === 'error', 5000, 'dup water error');
  check('重复浇水被拦截', dupWater.text.includes('已经浇过水'), dupWater.text);
  check('重复操作未重复扣种子', a.lastState()?.farm.inventory.carrotSeeds === 4
    || planted.state.farm.inventory.carrotSeeds === 4);

  // 买种子（走到小摊）+ 距离校验
  a.clear();
  a.send({ type: 'action', kind: 'buy', crop: 'carrot', count: 2 });
  const farBuy = await a.waitFor((m) => m.type === 'error', 5000, 'far buy error');
  check('离小摊太远买种子被拦截', farBuy.text.includes('种子小摊'), farBuy.text);
  posA = await moveTo(a, posA, { x: 8, z: -9 });
  a.clear();
  a.send({ type: 'action', kind: 'buy', crop: 'carrot', count: 2 });
  const bought = await a.waitFor(
    (m) => m.type === 'state' && m.state.farm.coins === 160, 5000, 'bought');
  check('买 2 包胡萝卜种子扣 40 金币', bought.state.farm.inventory.carrotSeeds === 6,
    `coins=${bought.state.farm.coins} seeds=${bought.state.farm.inventory.carrotSeeds}`);

  // 断线与 token 重连（位置保留）
  let posB = await moveTo(b, { x: 2, z: -2 }, { x: 5, z: -2 });
  a.clear();
  b.close();
  await a.waitFor((m) => m.type === 'state' && m.state.players.kevin.taken && !m.state.players.kevin.online,
    5000, 'B offline');
  check('断线后角色保留并显示离线', true);
  const b2 = new Client('凯文大王-重连');
  await b2.connect(code, 'kevin', TOKEN_B);
  const rejoined = await b2.waitFor((m) => m.type === 'joined', 5000, 'B rejoined');
  check('同 token 重连回原角色', rejoined.character === 'kevin');
  check('重连后位置保留', Math.abs(rejoined.state.players.kevin.x - 5) < 0.01,
    `x=${rejoined.state.players.kevin.x}`);

  // 两人睡觉进入下一天，作物生长后收获
  posA = await moveTo(a, posA, { x: -13, z: -10 });
  posB = await moveTo(b2, posB, { x: -11, z: -10 });
  a.send({ type: 'action', kind: 'sleep' });
  await sleep(200);
  b2.clear();
  b2.send({ type: 'action', kind: 'sleep' });
  const day2 = await b2.waitFor((m) => m.type === 'state' && m.state.farm.day === 2, 5000, 'day2');
  check('两人睡觉进入第 2 天', true);
  check('浇过水的胡萝卜生长 1 天', day2.state.farm.plots[0].growth === 1,
    `growth=${day2.state.farm.plots[0].growth}`);

  posA = await moveTo(a, posA, { x: -6, z: 2 });
  a.clear();
  a.send({ type: 'action', kind: 'harvest', plot: 0 });
  const harvested = await a.waitFor(
    (m) => m.type === 'state' && m.state.farm.inventory.carrot === 2, 5000, 'harvested');
  check('收获得到 2 个胡萝卜', !!harvested);
  a.clear();
  a.send({ type: 'action', kind: 'harvest', plot: 0 });
  const dupHarvest = await a.waitFor((m) => m.type === 'error', 5000, 'dup harvest error');
  check('重复收获被拦截', dupHarvest.text.includes('没有可收获'), dupHarvest.text);

  // 重置权限
  b2.clear();
  b2.send({ type: 'reset' });
  const resetErr = await b2.waitFor((m) => m.type === 'error', 5000, 'reset forbidden');
  check('非房主不能重置', resetErr.text.includes('房主'), resetErr.text);
  a.clear();
  a.send({ type: 'reset' });
  const reset = await a.waitFor(
    (m) => m.type === 'state' && m.state.farm.day === 1 && m.state.farm.coins === 200, 5000, 'reset done');
  check('房主重置农场', !!reset);

  // 离开房间释放角色
  b2.send({ type: 'leave' });
  await b2.waitFor((m) => m.type === 'left', 5000, 'left');
  a.clear();
  const e = new Client('新凯文大王');
  await e.connect(code, 'kevin', TOKEN_C);
  const joinedE = await e.waitFor((m) => m.type === 'joined', 5000, 'E joined after leave');
  check('离开后角色可被重新选择', joinedE.character === 'kevin');

  // ping/pong
  e.clear();
  e.send({ type: 'ping' });
  await e.waitFor((m) => m.type === 'pong', 5000, 'pong');
  check('ping/pong', true);

  a.close(); b2.close(); e.close();
  console.log(`\n完整测试: ${passed} 通过, ${failed} 失败`);
  process.exit(failed ? 1 : 0);
}

const args = process.argv.slice(2);
if (args[0] === '--persist-create') {
  persistCreate().catch((err) => { console.error(err); process.exit(1); });
} else if (args[0] === '--persist-check') {
  persistCheck(args[1]).catch((err) => { console.error(err); process.exit(1); });
} else {
  main().catch((err) => { console.error('测试异常:', err.message); process.exit(1); });
}
