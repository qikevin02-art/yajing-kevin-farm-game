import * as THREE from 'three';

/* ============ 常量（与 server.js 布局一致） ============ */
const NAMES = { yajing: '雅静大王', kevin: '凯文大王' };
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
  shipping: { x: -8, z: -7, r: 3.6, label: '出货箱 · 卖收获' },
  stall: { x: 8, z: -9, r: 3.6, label: '种子小摊 · 买种子' },
  cottage: { x: -13, z: -10, r: 5.2, label: '小屋 · 睡觉到明天' },
  pond: { x: 13, z: 9, r: 7.2, label: '池塘 · 钓鱼' },
};
const CROPS = {
  carrot: { label: '胡萝卜', seedKey: 'carrotSeeds', seedPrice: 20, days: 1, color: 0xff8a3d, leaf: 0x57c84d },
  strawberry: { label: '草莓', seedKey: 'strawberrySeeds', seedPrice: 40, days: 2, color: 0xef4b6b, leaf: 0x3fae4a },
  pumpkin: { label: '南瓜', seedKey: 'pumpkinSeeds', seedPrice: 70, days: 3, color: 0xf07d1a, leaf: 0x4d9e57 },
};
const ITEM_LABELS = {
  carrotSeeds: '🥕 胡萝卜种子', strawberrySeeds: '🍓 草莓种子', pumpkinSeeds: '🎃 南瓜种子',
  carrot: '🥕 胡萝卜', strawberry: '🍓 草莓', pumpkin: '🎃 南瓜',
  wood: '🪵 木材', fish: '🐟 鱼', berry: '🫐 野莓', mushroom: '🍄 蘑菇',
};
const GOALS = [
  { id: 'plant10', label: '累计播种 10 次', target: 10, stat: 'planted', reward: 100 },
  { id: 'harvest5', label: '累计收获 5 次', target: 5, stat: 'harvested', reward: 150 },
  { id: 'earn500', label: '累计卖出 500 金币', target: 500, stat: 'earned', reward: 200 },
  { id: 'chop10', label: '累计砍树 10 次', target: 10, stat: 'chopped', reward: 100 },
];
const BOUNDS = { x: 20, z: 16 };

/* ============ 状态 ============ */
let ws = null;
let myChar = 'yajing';
let roomCode = null;
let isHost = false;
let farmState = null;
let joined = false;
let selectedTool = 'hoe';
let selectedSeed = 'carrot';
const token = (() => {
  let t = localStorage.getItem('farm-player-token');
  if (!t) { t = 'p' + Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('farm-player-token', t); }
  return t;
})();

const $ = (id) => document.getElementById(id);
const els = {
  lobby: $('lobby'), lobbyError: $('lobby-error'), roomInput: $('room-input'),
  hud: $('hud'), clock: $('hud-clock'), coins: $('hud-coins'), room: $('hud-room'),
  stamina: $('stamina-cards'), toolbar: $('toolbar'), controls: $('controls'),
  toast: $('toast'), feed: $('event-feed'), hint: $('interact-hint'),
  drawer: $('drawer'), drawerTitle: $('drawer-title'), drawerBody: $('drawer-body'),
  joystick: $('joystick'), knob: $('joystick-knob'), joyName: $('joystick-name'),
  labels: $('labels'),
};

let toastTimer = null;
function toast(text, ms = 2600) {
  els.toast.textContent = text;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), ms);
}
function feedEvent(text) {
  const div = document.createElement('div');
  div.className = 'event-item';
  div.textContent = text;
  els.feed.appendChild(div);
  while (els.feed.children.length > 3) els.feed.firstChild.remove();
  setTimeout(() => div.remove(), 6000);
}

/* ============ Three.js 场景 ============ */
const canvas = $('game-canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x8fd0ff);
scene.fog = new THREE.Fog(0x8fd0ff, 45, 90);

const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
const hemi = new THREE.HemisphereLight(0xffffff, 0x8fbf6f, 0.95);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff2d8, 1.6);
sun.position.set(18, 26, 10);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -26; sun.shadow.camera.right = 26;
sun.shadow.camera.top = 26; sun.shadow.camera.bottom = -26;
scene.add(sun);

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

const mat = (color, rough = 0.9) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0 });
function mesh(geo, material, x = 0, y = 0, z = 0, parent = scene) {
  const m = new THREE.Mesh(geo, material);
  m.position.set(x, y, z);
  m.castShadow = true; m.receiveShadow = true;
  parent.add(m);
  return m;
}
const sphere = (r, color, x, y, z, parent) => mesh(new THREE.SphereGeometry(r, 28, 22), mat(color), x, y, z, parent);
const box = (w, h, d, color, x, y, z, parent) => mesh(new THREE.BoxGeometry(w, h, d), mat(color), x, y, z, parent);
const cyl = (rt, rb, h, color, x, y, z, parent, seg = 20) => mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat(color), x, y, z, parent);

/* ---- 地面与农场 ---- */
const ground = mesh(new THREE.CircleGeometry(34, 48), mat(0x8fd06a, 1), 0, 0, 0);
ground.rotation.x = -Math.PI / 2;
ground.castShadow = false;
// 小路
const pathMat = mat(0xe8cf9e, 1);
const path1 = mesh(new THREE.PlaneGeometry(41, 3), pathMat, 0, 0.02, -2);
path1.rotation.x = -Math.PI / 2; path1.castShadow = false;
const path2 = mesh(new THREE.PlaneGeometry(3, 33), pathMat, 0, 0.02, 0);
path2.rotation.x = -Math.PI / 2; path2.castShadow = false;

// 池塘
const pond = mesh(new THREE.CircleGeometry(4.6, 36), new THREE.MeshStandardMaterial({ color: 0x4db8e8, roughness: 0.25 }), SPOTS.pond.x, 0.05, SPOTS.pond.z);
pond.rotation.x = -Math.PI / 2; pond.castShadow = false;
const pondRim = mesh(new THREE.RingGeometry(4.6, 5.1, 36), mat(0xe8cf9e, 1), SPOTS.pond.x, 0.04, SPOTS.pond.z);
pondRim.rotation.x = -Math.PI / 2; pondRim.castShadow = false;

// 小屋
(function cottage() {
  const g = new THREE.Group(); g.position.set(-14, 0, -12); scene.add(g);
  box(6, 3.4, 5, 0xfff3df, 0, 1.7, 0, g);
  const roof = mesh(new THREE.ConeGeometry(4.6, 2.4, 4), mat(0xe07b4d), 0, 4.6, 0, g);
  roof.rotation.y = Math.PI / 4; roof.scale.set(1.15, 1, 0.95);
  box(1.2, 2.2, 0.15, 0x9a6a43, 0, 1.1, 2.55, g);
  sphere(0.09, 0xffd166, 0.4, 1.1, 2.66, g);
  box(1.1, 1.1, 0.12, 0xbfe6ff, -1.8, 2, 2.55, g);
  box(1.1, 1.1, 0.12, 0xbfe6ff, 1.8, 2, 2.55, g);
  box(0.7, 1.4, 0.7, 0xc9a17a, 1.9, 4.6, -1, g);
})();

// 出货箱与种子小摊
(function shippingBox() {
  const g = new THREE.Group(); g.position.set(SPOTS.shipping.x, 0, SPOTS.shipping.z); scene.add(g);
  box(1.8, 1.1, 1.3, 0xb07a45, 0, 0.55, 0, g);
  box(2, 0.18, 1.5, 0x8f5f33, 0, 1.18, 0, g);
  sphere(0.28, 0xff8a3d, -0.4, 1.35, 0, g);
  sphere(0.24, 0xef4b6b, 0.35, 1.32, 0.15, g);
})();
(function seedStall() {
  const g = new THREE.Group(); g.position.set(SPOTS.stall.x, 0, SPOTS.stall.z); scene.add(g);
  box(2.6, 1, 1.4, 0xc98d54, 0, 0.5, 0, g);
  for (const dx of [-1.2, 1.2]) cyl(0.07, 0.07, 2.6, 0x9a6a43, dx, 1.3, 0, g);
  const awning = box(3.2, 0.14, 2, 0xff9fb0, 0, 2.7, 0, g);
  awning.rotation.x = 0.18;
  sphere(0.3, 0xff8a3d, -0.8, 1.2, 0, g);
  sphere(0.26, 0xef4b6b, 0, 1.18, 0.1, g);
  sphere(0.34, 0xf07d1a, 0.85, 1.22, 0, g);
})();

// 栅栏
(function fences() {
  const fenceMat = mat(0xd9b380);
  const post = (x, z) => { const p = mesh(new THREE.BoxGeometry(0.22, 1, 0.22), fenceMat, x, 0.5, z); return p; };
  for (let x = -20; x <= 20; x += 2.5) { if (Math.abs(x) > 2) { post(x, -16); post(x, 16); } }
  for (let z = -16; z <= 16; z += 2.5) { post(-20, z); post(20, z); }
  const rail = (w, d, x, z) => mesh(new THREE.BoxGeometry(w, 0.14, d), fenceMat, x, 0.72, z);
  rail(41, 0.1, 0, -16); rail(41, 0.1, 0, 16); rail(0.1, 33, -20, 0); rail(0.1, 33, 20, 0);
})();

// 花草装饰
(function flowers() {
  const colors = [0xff9fb0, 0xffd166, 0xc39bd3, 0xffffff, 0xff8a80];
  for (let i = 0; i < 90; i++) {
    const x = (Math.random() - 0.5) * 40, z = (Math.random() - 0.5) * 32;
    if (Math.abs(x) < 9 && z > 0 && z < 11) continue;
    if (Math.hypot(x - SPOTS.pond.x, z - SPOTS.pond.z) < 5.4) continue;
    const f = sphere(0.13, colors[i % colors.length], x, 0.22, z);
    f.castShadow = false;
    cyl(0.03, 0.03, 0.3, 0x57a84d, x, 0.1, z).castShadow = false;
  }
})();

// 雨
const rainGeo = new THREE.BufferGeometry();
const rainPos = new Float32Array(600 * 3);
for (let i = 0; i < 600; i++) {
  rainPos[i * 3] = (Math.random() - 0.5) * 50;
  rainPos[i * 3 + 1] = Math.random() * 18;
  rainPos[i * 3 + 2] = (Math.random() - 0.5) * 40;
}
rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
const rain = new THREE.Points(rainGeo, new THREE.PointsMaterial({ color: 0xbfe6ff, size: 0.14, transparent: true, opacity: 0.8 }));
rain.visible = false;
scene.add(rain);

/* ---- 田地 / 树 / 采集点（随服务器状态更新） ---- */
const plotMeshes = PLOT_POS.map((pos) => {
  const g = new THREE.Group(); g.position.set(pos.x, 0, pos.z); scene.add(g);
  const soil = box(2.5, 0.22, 2.5, 0x9fcf7a, 0, 0.11, 0, g);
  const cropGroup = new THREE.Group(); g.add(cropGroup);
  return { soil, cropGroup, renderedKey: '' };
});
function renderPlot(i, plot) {
  const key = `${plot.state}|${plot.crop}|${plot.growth}|${plot.watered}`;
  const pm = plotMeshes[i];
  if (pm.renderedKey === key) return;
  pm.renderedKey = key;
  pm.soil.material = mat(plot.state === 'grass' ? 0x9fcf7a : (plot.watered ? 0x6e4a2f : 0x8a5f3c));
  pm.cropGroup.clear();
  if (plot.state !== 'planted') return;
  const crop = CROPS[plot.crop];
  const stage = Math.min(1, plot.growth / crop.days);
  for (const [dx, dz] of [[-0.6, -0.6], [0.6, -0.6], [-0.6, 0.6], [0.6, 0.6], [0, 0]]) {
    const h = 0.25 + stage * 0.75;
    cyl(0.05, 0.07, h, crop.leaf, dx, 0.2 + h / 2, dz, pm.cropGroup);
    sphere(0.16 + stage * 0.14, crop.leaf, dx, 0.25 + h, dz, pm.cropGroup);
    if (stage >= 1) sphere(0.24, crop.color, dx, 0.42 + h, dz, pm.cropGroup);
  }
  if (plot.watered) {
    const wet = mesh(new THREE.CircleGeometry(1.05, 20), new THREE.MeshStandardMaterial({ color: 0x4db8e8, transparent: true, opacity: 0.35 }), 0, 0.24, 0, pm.cropGroup);
    wet.rotation.x = -Math.PI / 2; wet.castShadow = false;
  }
}
const treeMeshes = TREE_POS.map((pos) => {
  const g = new THREE.Group(); g.position.set(pos.x, 0, pos.z); scene.add(g);
  cyl(0.32, 0.45, 1.8, 0x9a6a43, 0, 0.9, 0, g);
  const canopy = new THREE.Group(); g.add(canopy);
  sphere(1.5, 0x57a84d, 0, 3, 0, canopy);
  sphere(1.05, 0x6fbf57, -0.9, 2.4, 0.3, canopy);
  sphere(1.05, 0x4d9e57, 0.9, 2.5, -0.3, canopy);
  for (let i = 0; i < 5; i++) sphere(0.17, 0xff8a3d, (Math.random() - 0.5) * 2.2, 2.6 + Math.random(), (Math.random() - 0.5) * 2.2, canopy);
  return { canopy, renderedHp: -1 };
});
function renderTree(i, tree) {
  const tm = treeMeshes[i];
  if (tm.renderedHp === tree.hp) return;
  tm.renderedHp = tree.hp;
  tm.canopy.visible = tree.hp > 0;
  const s = 0.75 + tree.hp * 0.12;
  tm.canopy.scale.set(s, s, s);
}
const forageMeshes = FORAGE_POS.map((pos) => {
  const g = new THREE.Group(); g.position.set(pos.x, 0, pos.z); scene.add(g);
  sphere(0.55, 0x6fbf57, 0, 0.4, 0, g);
  const items = new THREE.Group(); g.add(items);
  for (let i = 0; i < 4; i++) {
    sphere(0.16, pos.kind === 'berry' ? 0x7b5ea7 : 0xef7d6b, (Math.random() - 0.5) * 0.8, 0.72, (Math.random() - 0.5) * 0.8, items);
  }
  return { items, rendered: null };
});
function renderForage(i, node) {
  const fm = forageMeshes[i];
  if (fm.rendered === node.available) return;
  fm.rendered = node.available;
  fm.items.visible = node.available;
}

/* ============ 人物建模（严格按设计图，无小狗特征） ============ */
function buildCharacter(charKey) {
  const g = new THREE.Group();
  const body = new THREE.Group();
  g.add(body);
  const YELLOW = 0xffc93c, ORANGE_FACE = 0xff9e2c;

  // 身体（圆滚滚）
  const torso = sphere(0.62, YELLOW, 0, 0.78, 0, body);
  torso.scale.set(1, 1.08, 0.92);
  // 短腿与圆钝的脚
  const legL = cyl(0.19, 0.21, 0.42, YELLOW, -0.3, 0.21, 0, body);
  const legR = cyl(0.19, 0.21, 0.42, YELLOW, 0.3, 0.21, 0, body);
  // 小圆尾巴（图纸原有）
  sphere(0.16, YELLOW, 0, 0.62, -0.58, body);
  // 短手臂
  const armL = new THREE.Group(); armL.position.set(-0.62, 1.12, 0); body.add(armL);
  const armR = new THREE.Group(); armR.position.set(0.62, 1.12, 0); body.add(armR);
  const armMeshL = cyl(0.15, 0.17, 0.62, YELLOW, 0, -0.28, 0, armL);
  const armMeshR = cyl(0.15, 0.17, 0.62, YELLOW, 0, -0.28, 0, armR);
  sphere(0.17, YELLOW, 0, -0.6, 0, armL);
  sphere(0.17, YELLOW, 0, -0.6, 0, armR);
  armL.rotation.z = 0.16; armR.rotation.z = -0.16;

  // 大头（约占身高一半，宽而圆）
  const head = new THREE.Group(); head.position.set(0, 1.95, 0); body.add(head);
  const skull = sphere(0.82, YELLOW, 0, 0, 0, head);
  skull.scale.set(1.12, 0.98, 0.98);
  // 下半张脸橙黄色色块（扁平贴合，无犬类口鼻）
  const faceBlock = sphere(0.72, ORANGE_FACE, 0, -0.3, 0.34, head);
  faceBlock.scale.set(1.08, 0.72, 0.72);
  // 大圆黑眼睛 + 高光
  const eyeMat = new THREE.MeshStandardMaterial({ color: 0x1c1c22, roughness: 0.25 });
  for (const dx of [-0.36, 0.36]) {
    const eye = mesh(new THREE.SphereGeometry(0.145, 24, 18), eyeMat, dx, 0.22, 0.76, head);
    eye.scale.set(1, 1.15, 0.55);
    const hl = mesh(new THREE.SphereGeometry(0.05, 12, 10), new THREE.MeshBasicMaterial({ color: 0xffffff }), dx + 0.05, 0.3, 0.86, head);
    hl.castShadow = false;
  }
  // 小嘴巴线条（无鼻子）
  const mouthMat = new THREE.MeshBasicMaterial({ color: 0x9a5a28 });
  let mouth;
  if (charKey === 'yajing') {
    mouth = mesh(new THREE.TorusGeometry(0.13, 0.022, 8, 20, Math.PI), mouthMat, 0, -0.28, 0.86, head);
    mouth.rotation.z = Math.PI;
  } else {
    mouth = mesh(new THREE.BoxGeometry(0.2, 0.03, 0.02), mouthMat, 0, -0.36, 0.87, head);
  }
  mouth.castShadow = false;
  // 害羞腮红（默认隐藏）
  const blushMat = new THREE.MeshStandardMaterial({ color: 0xff9fb0, transparent: true, opacity: 0.85, roughness: 1 });
  const blushL = mesh(new THREE.SphereGeometry(0.14, 16, 12), blushMat, -0.58, -0.12, 0.68, head);
  const blushR = mesh(new THREE.SphereGeometry(0.14, 16, 12), blushMat, 0.58, -0.12, 0.68, head);
  blushL.scale.set(1, 0.7, 0.4); blushR.scale.set(1, 0.7, 0.4);
  blushL.visible = blushR.visible = false;

  if (charKey === 'kevin') {
    // 小尖耳朵（图纸原有）
    for (const dx of [-0.72, 0.72]) {
      const ear = mesh(new THREE.ConeGeometry(0.17, 0.34, 14), mat(YELLOW), dx, 0.62, 0, head);
      ear.rotation.z = dx < 0 ? 0.5 : -0.5;
    }
    // 头顶小橙子 + 绿梗
    const orange = sphere(0.3, 0xff8a1e, 0, 0.88, 0, head);
    orange.scale.set(1, 0.82, 1);
    cyl(0.035, 0.045, 0.2, 0x4d7c2f, 0.03, 1.16, 0, head).rotation.z = -0.25;
    // 橙黄色短裤（黄裤衩，双裤腿）
    const shorts = cyl(0.66, 0.7, 0.55, 0xf58a1f, 0, 0.55, 0, body, 26);
    shorts.scale.set(1, 1, 0.92);
    cyl(0.27, 0.29, 0.34, 0xf58a1f, -0.3, 0.34, 0, body);
    cyl(0.27, 0.29, 0.34, 0xf58a1f, 0.3, 0.34, 0, body);
    // 浅绿色斜挎带 + 浅色小圆包
    const strap = box(0.13, 1.55, 0.06, 0xcfe08a, 0.05, 0.95, 0.56, body);
    strap.rotation.z = 0.72;
    const strapBack = box(0.13, 1.55, 0.06, 0xcfe08a, -0.05, 0.95, -0.56, body);
    strapBack.rotation.z = 0.72;
    const bag = sphere(0.3, 0xfff6e0, -0.52, 0.52, 0.42, body);
    bag.scale.set(1, 0.92, 0.7);
    sphere(0.09, 0xffd166, -0.52, 0.78, 0.52, body);
    sphere(0.045, 0x1c1c22, -0.62, 0.58, 0.66, body);
    sphere(0.045, 0x1c1c22, -0.42, 0.58, 0.66, body);
    sphere(0.06, 0xff9fb0, -0.52, 0.48, 0.68, body);
  } else {
    // 黄色小圆耳朵从睡帽边露出
    sphere(0.21, YELLOW, -0.82, 0.48, 0, head);
    sphere(0.21, YELLOW, 0.82, 0.48, 0, head);
    // 白色荷叶边睡帽（包住头顶与两侧、背面）
    const cap = sphere(0.92, 0xfffaf2, 0, 0.28, -0.14, head);
    cap.scale.set(1.14, 0.92, 1.02);
    // 荷叶边波浪褶
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const ruffle = sphere(0.17, 0xfffaf2, Math.cos(a) * 0.95, 0.18 + Math.sin(i * 2.4) * 0.05, Math.sin(a) * 0.88 - 0.1, head);
      ruffle.scale.set(1, 0.75, 1);
    }
    // 头顶扁圆橙色帽盘 + 两片绿芽
    cyl(0.52, 0.52, 0.09, 0xffe3b3, 0, 1.06, 0, head, 28);
    cyl(0.38, 0.42, 0.12, 0xff9e2c, 0, 1.02, 0, head, 28);
    cyl(0.035, 0.045, 0.26, 0x6aa832, 0, 1.24, 0, head);
    const leafL = sphere(0.16, 0x8bc34a, -0.17, 1.42, 0, head);
    leafL.scale.set(1.25, 0.55, 0.7); leafL.rotation.z = 0.55;
    const leafR = sphere(0.16, 0x8bc34a, 0.17, 1.42, 0, head);
    leafR.scale.set(1.25, 0.55, 0.7); leafR.rotation.z = -0.55;
    // 粉色睡衣连体服
    const pajama = sphere(0.68, 0xf9cdd6, 0, 0.74, 0, body);
    pajama.scale.set(1, 1.1, 0.94);
    cyl(0.3, 0.32, 0.36, 0xf9cdd6, -0.3, 0.36, 0, body);
    cyl(0.3, 0.32, 0.36, 0xf9cdd6, 0.3, 0.36, 0, body);
    // 泡泡短袖
    const sleeveL = sphere(0.27, 0xf9cdd6, 0, -0.08, 0, armL);
    const sleeveR = sphere(0.27, 0xf9cdd6, 0, -0.08, 0, armR);
    sleeveL.scale.set(1, 0.9, 1); sleeveR.scale.set(1, 0.9, 1);
    armMeshL.material = mat(YELLOW); armMeshR.material = mat(YELLOW);
    // 白领 + 粉色蝴蝶结 + 纽扣 + 橙子图案
    const collar = cyl(0.42, 0.55, 0.16, 0xfffaf2, 0, 1.34, 0.08, body, 26);
    collar.scale.set(1, 1, 0.9);
    sphere(0.11, 0xf49ac1, -0.13, 1.26, 0.52, body).scale.set(1.3, 0.8, 0.6);
    sphere(0.11, 0xf49ac1, 0.13, 1.26, 0.52, body).scale.set(1.3, 0.8, 0.6);
    sphere(0.08, 0xf2789f, 0, 1.26, 0.56, body);
    sphere(0.055, 0xffffff, 0, 1.02, 0.62, body);
    sphere(0.09, 0xff9e2c, 0.34, 1.08, 0.55, body);
    sphere(0.045, 0x8bc34a, 0.34, 1.18, 0.56, body);
    void legL; void legR;
  }

  // 名牌
  const plate = document.createElement('div');
  plate.className = 'nameplate';
  plate.textContent = NAMES[charKey];
  els.labels.appendChild(plate);

  return {
    group: g, body, head, armL, armR, blushL, blushR, plate,
    x: charKey === 'yajing' ? -2 : 2, z: -2, y: 0, vy: 0, ry: 0,
    targetX: null, targetZ: null, targetRy: 0, moving: false,
    anim: null, animTime: 0, walkPhase: Math.random() * 6,
  };
}

const characters = { yajing: buildCharacter('yajing'), kevin: buildCharacter('kevin') };
for (const key of Object.keys(characters)) {
  const c = characters[key];
  c.group.position.set(c.x, 0, c.z);
  scene.add(c.group);
}

function playAnim(charKey, anim) {
  const c = characters[charKey];
  c.anim = anim;
  c.animTime = 0;
  if (anim === 'jump' && c.y === 0) c.vy = 5.2;
  if (anim === 'shy' || anim === 'happy') {
    c.blushL.visible = c.blushR.visible = anim === 'shy';
    setTimeout(() => { c.blushL.visible = c.blushR.visible = false; }, 1800);
  }
}

function updateCharacter(c, dt, t) {
  // 远端玩家插值
  if (c.targetX !== null && c !== characters[myChar]) {
    const k = Math.min(1, dt * 8);
    c.x += (c.targetX - c.x) * k;
    c.z += (c.targetZ - c.z) * k;
    let dry = c.targetRy - c.ry;
    while (dry > Math.PI) dry -= Math.PI * 2;
    while (dry < -Math.PI) dry += Math.PI * 2;
    c.ry += dry * k;
  }
  // 跳跃物理
  if (c.vy !== 0 || c.y > 0) {
    c.y += c.vy * dt;
    c.vy -= 14 * dt;
    if (c.y <= 0) { c.y = 0; c.vy = 0; }
  }
  c.group.position.set(c.x, c.y, c.z);
  c.group.rotation.y = c.ry;

  // 动画
  c.animTime += dt;
  const at = c.animTime;
  let bob = Math.sin(t * 2.2 + c.walkPhase) * 0.03;
  let armSwing = 0, bodyTilt = 0, squash = 1;
  if (c.moving) {
    c.walkPhase += dt * 11;
    bob = Math.abs(Math.sin(c.walkPhase)) * 0.12;
    armSwing = Math.sin(c.walkPhase) * 0.75;
    bodyTilt = 0.08;
  }
  if (c.anim && at < 0.7) {
    const p = Math.sin((at / 0.7) * Math.PI);
    if (['till', 'plant', 'water', 'harvest', 'chop', 'forage', 'fish'].includes(c.anim)) {
      bodyTilt = p * 0.55;
      armSwing = -p * 1.5;
    } else if (c.anim === 'happy') {
      bob += p * 0.35;
      armSwing = -2.4 * p;
      squash = 1 + Math.sin(at * 18) * 0.05;
    } else if (c.anim === 'shy') {
      bodyTilt = p * 0.22;
      armSwing = -0.9 * p;
      c.head.rotation.z = Math.sin(at * 6) * 0.09 * p;
    } else if (c.anim === 'eat' || c.anim === 'sell' || c.anim === 'buy') {
      armSwing = -1.1 * p;
      bob += p * 0.08;
    }
  } else {
    c.anim = null;
    c.head.rotation.z *= 0.85;
  }
  c.body.position.y = bob;
  c.body.rotation.x = bodyTilt;
  c.body.scale.set(2 - squash > 1.06 ? 1 : 1 / Math.sqrt(squash), squash, 1 / Math.sqrt(squash));
  c.armL.rotation.x = armSwing;
  c.armR.rotation.x = -armSwing;
}

/* ============ 联网 ============ */
// 双模式兼容：
// - Cloudflare 版：POST /api/create 建房，WebSocket 用 /ws?room=&character=&token= 加入
// - Node/Render 版：无 /api/create（404），回退到连接后发送 create/join 消息
// 两种模式下连接后都会补发一条 join 消息：Node 版靠它加入，Cloudflare 版会忽略。
function wsUrl(target) {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const base = `${proto}//${location.host}/ws`;
  if (!target) return base;
  return `${base}?room=${encodeURIComponent(target.code)}&character=${encodeURIComponent(target.character)}&token=${encodeURIComponent(token)}`;
}
function connect(target, onOpen) {
  if (ws && ws.readyState <= 1) { if (ws.readyState === 1) onOpen(); else ws.addEventListener('open', onOpen, { once: true }); return; }
  ws = new WebSocket(wsUrl(target));
  ws.addEventListener('open', onOpen);
  ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    handleMessage(msg);
  });
  ws.addEventListener('close', () => {
    if (joined) {
      toast('连接断开啦，正在重新连接…', 4000);
      setTimeout(() => {
        if (roomCode) connect({ code: roomCode, character: myChar }, () => send({ type: 'join', code: roomCode, character: myChar, token }));
      }, 1500);
    }
  });
}
function send(obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }

function handleMessage(msg) {
  if (msg.type === 'joined') {
    joined = true;
    roomCode = msg.code;
    myChar = msg.character;
    isHost = msg.isHost;
    localStorage.setItem('farm-last-room', JSON.stringify({ code: roomCode, character: myChar }));
    history.replaceState(null, '', `?room=${roomCode}`);
    els.lobby.classList.add('hidden');
    els.hud.classList.remove('hidden');
    els.stamina.classList.remove('hidden');
    els.toolbar.classList.remove('hidden');
    els.controls.classList.remove('hidden');
    els.joyName.textContent = NAMES[myChar];
    applyState(msg.state, true);
    toast(isHost
      ? `房间 ${roomCode} 创建好啦！点右上角菜单复制邀请链接发给对方。`
      : `加入房间 ${roomCode} 成功，你控制${NAMES[myChar]}。`, 4200);
  } else if (msg.type === 'state') {
    applyState(msg.state, false);
  } else if (msg.type === 'player') {
    const c = characters[msg.character];
    if (c && msg.character !== myChar) {
      c.targetX = msg.x; c.targetZ = msg.z; c.targetRy = msg.ry;
      c.moving = msg.moving;
      if (msg.jumping && c.y === 0) c.vy = 5.2;
    }
  } else if (msg.type === 'anim') {
    playAnim(msg.character, msg.anim);
  } else if (msg.type === 'event') {
    feedEvent(msg.text);
  } else if (msg.type === 'error') {
    if (!joined) {
      els.lobbyError.textContent = msg.text;
      els.lobbyError.classList.remove('hidden');
    } else toast(msg.text);
  } else if (msg.type === 'left') {
    joined = false; roomCode = null;
    localStorage.removeItem('farm-last-room');
    location.href = location.pathname;
  }
}

function applyState(state, snap) {
  if (!state) return;
  farmState = state.farm;
  isHost = state.host === myChar;
  els.room.textContent = `房间 ${state.code}`;
  const hh = String(Math.floor(state.farm.minutes / 60)).padStart(2, '0');
  const mm = String(state.farm.minutes % 60).padStart(2, '0');
  els.clock.textContent = `${state.farm.weather === 'rainy' ? '🌧️' : '☀️'} 第 ${state.farm.day} 天 ${hh}:${mm}`;
  els.coins.textContent = `🪙 ${state.farm.coins}`;
  rain.visible = state.farm.weather === 'rainy';
  for (const key of Object.keys(NAMES)) {
    const p = state.players[key];
    const c = characters[key];
    $(`dot-${key}`).className = 'stamina-dot' + (p.online ? ' online' : '');
    $(`fill-${key}`).style.width = `${p.taken ? p.stamina : 100}%`;
    c.plate.innerHTML = NAMES[key] + (key === myChar ? ' <span class="you">（你）</span>' : '') + (p.taken && !p.online ? ' · 离线' : '');
    if (p.taken && key !== myChar) { c.targetX = p.x; c.targetZ = p.z; c.targetRy = p.ry; }
    if (snap && p.taken) { c.x = p.x; c.z = p.z; c.ry = p.ry; c.targetX = p.x; c.targetZ = p.z; }
    if (snap && key === myChar && p.taken) { c.x = p.x; c.z = p.z; }
  }
  state.farm.plots.forEach((plot, i) => renderPlot(i, plot));
  state.farm.trees.forEach((tree, i) => renderTree(i, tree));
  state.farm.forage.forEach((node, i) => renderForage(i, node));
  if (!els.drawer.classList.contains('hidden')) refreshDrawer();
}

/* ============ 大厅 ============ */
document.querySelectorAll('.char-card').forEach((card) => {
  card.addEventListener('click', () => {
    document.querySelectorAll('.char-card').forEach((c) => c.classList.remove('selected'));
    card.classList.add('selected');
    myChar = card.dataset.char;
    els.lobbyError.classList.add('hidden');
  });
});
const urlRoom = new URLSearchParams(location.search).get('room');
if (urlRoom) els.roomInput.value = urlRoom.toUpperCase().slice(0, 6);
const lastRoom = (() => { try { return JSON.parse(localStorage.getItem('farm-last-room')); } catch { return null; } })();
if (lastRoom && lastRoom.code) {
  const btn = $('btn-resume');
  btn.textContent = `↩️ 继续上次的农场（房间 ${lastRoom.code} · ${NAMES[lastRoom.character] || ''}）`;
  btn.classList.remove('hidden');
  btn.addEventListener('click', () => {
    myChar = lastRoom.character;
    connect({ code: lastRoom.code, character: myChar }, () => send({ type: 'join', code: lastRoom.code, character: myChar, token }));
  });
}
$('btn-create').addEventListener('click', async () => {
  els.lobbyError.classList.add('hidden');
  // Cloudflare 版：先用 HTTP 创建房间拿到房间号，再用房间号连 WebSocket
  try {
    const res = await fetch('/api/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ character: myChar, token }),
    });
    if (res.ok) {
      const { code } = await res.json();
      connect({ code, character: myChar }, () => send({ type: 'join', code, character: myChar, token }));
      return;
    }
    if (res.status !== 404 && res.status !== 405) {
      const data = await res.json().catch(() => ({}));
      els.lobbyError.textContent = data.error || '创建房间失败，请重试。';
      els.lobbyError.classList.remove('hidden');
      return;
    }
  } catch { /* 网络异常时走下面的 Node 版回退 */ }
  // Node/Render 版回退：连接后发送 create 消息
  connect(null, () => send({ type: 'create', character: myChar, token }));
});
$('btn-join').addEventListener('click', () => {
  const code = els.roomInput.value.trim().toUpperCase();
  if (code.length !== 6) {
    els.lobbyError.textContent = '请输入 6 位房间号。';
    els.lobbyError.classList.remove('hidden');
    return;
  }
  els.lobbyError.classList.add('hidden');
  connect({ code, character: myChar }, () => send({ type: 'join', code, character: myChar, token }));
});

/* ============ 输入：摇杆 + 键盘 ============ */
const input = { x: 0, z: 0, sprint: false };
const keys = {};
window.addEventListener('keydown', (e) => { keys[e.key.toLowerCase()] = true; if (e.key === ' ') { e.preventDefault(); doJump(); } if (e.key.toLowerCase() === 'e') doInteract(); });
window.addEventListener('keyup', (e) => { keys[e.key.toLowerCase()] = false; });

let joyPointer = null;
function joyMove(e) {
  const rect = els.joystick.getBoundingClientRect();
  const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
  let dx = e.clientX - cx, dy = e.clientY - cy;
  const len = Math.hypot(dx, dy), max = rect.width / 2 - 8;
  if (len > max) { dx = dx / len * max; dy = dy / len * max; }
  els.knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
  input.x = dx / max;
  input.z = dy / max;
  input.sprint = Math.hypot(input.x, input.z) > 0.88;
}
els.joystick.addEventListener('pointerdown', (e) => { joyPointer = e.pointerId; els.joystick.setPointerCapture(joyPointer); joyMove(e); });
els.joystick.addEventListener('pointermove', (e) => { if (e.pointerId === joyPointer) joyMove(e); });
const joyEnd = (e) => {
  if (e.pointerId !== joyPointer) return;
  joyPointer = null;
  input.x = 0; input.z = 0; input.sprint = false;
  els.knob.style.transform = 'translate(-50%, -50%)';
};
els.joystick.addEventListener('pointerup', joyEnd);
els.joystick.addEventListener('pointercancel', joyEnd);

function doJump() {
  if (!joined) return;
  const me = characters[myChar];
  if (me.y === 0) { me.vy = 5.2; send({ type: 'action', kind: 'emote', emote: 'jump' }); }
}
$('btn-jump').addEventListener('pointerdown', (e) => { e.preventDefault(); doJump(); });
$('btn-interact').addEventListener('pointerdown', (e) => { e.preventDefault(); doInteract(); });

/* ============ 工具与互动 ============ */
document.querySelectorAll('.tool-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (btn.dataset.tool === 'seed' && selectedTool === 'seed') {
      const order = ['carrot', 'strawberry', 'pumpkin'];
      selectedSeed = order[(order.indexOf(selectedSeed) + 1) % order.length];
      $('seed-label').textContent = CROPS[selectedSeed].label + '种';
      toast(`已切换种子：${CROPS[selectedSeed].label}（再点一次继续切换）`);
    }
    selectedTool = btn.dataset.tool;
    document.querySelectorAll('.tool-btn').forEach((b) => b.classList.toggle('selected', b === btn));
  });
});
document.querySelector('[data-tool="hoe"]').classList.add('selected');

function nearestTarget() {
  if (!farmState) return null;
  const me = characters[myChar];
  const candidates = [];
  PLOT_POS.forEach((pos, i) => {
    const d = Math.hypot(me.x - pos.x, me.z - pos.z);
    if (d < 3.4) candidates.push({ d, type: 'plot', index: i, pos });
  });
  TREE_POS.forEach((pos, i) => {
    const d = Math.hypot(me.x - pos.x, me.z - pos.z);
    if (d < 3.4 && farmState.trees[i].hp > 0) candidates.push({ d, type: 'tree', index: i, pos });
  });
  FORAGE_POS.forEach((pos, i) => {
    const d = Math.hypot(me.x - pos.x, me.z - pos.z);
    if (d < 3 && farmState.forage[i].available) candidates.push({ d, type: 'forage', index: i, pos });
  });
  for (const [key, spot] of Object.entries(SPOTS)) {
    const d = Math.hypot(me.x - spot.x, me.z - spot.z);
    if (d < spot.r) candidates.push({ d: d - 1.5, type: key, pos: spot });
  }
  candidates.sort((a, b) => a.d - b.d);
  return candidates[0] || null;
}
function targetLabel(t) {
  if (!t) return '';
  if (t.type === 'plot') {
    const plot = farmState.plots[t.index];
    if (plot.state === 'grass') return '⛏️ 互动：开垦田地';
    if (plot.state === 'tilled') return `🌱 互动：种下${CROPS[selectedSeed].label}`;
    const crop = CROPS[plot.crop];
    if (plot.growth >= crop.days) return `✋ 互动：收获${crop.label}`;
    return plot.watered ? `🌿 ${crop.label}生长中（${plot.growth}/${crop.days} 天）` : `💧 互动：给${crop.label}浇水`;
  }
  if (t.type === 'tree') return '🪓 互动：砍树';
  if (t.type === 'forage') return `✋ 互动：采集${FORAGE_POS[t.index].kind === 'berry' ? '野莓' : '蘑菇'}`;
  return `✨ 互动：${SPOTS[t.type].label}`;
}
function doInteract() {
  if (!joined || !farmState) return;
  const t = nearestTarget();
  if (!t) { toast('附近没有什么可互动的，走近田地、树木或池塘试试。'); return; }
  if (t.type === 'plot') {
    const plot = farmState.plots[t.index];
    if (plot.state === 'grass') send({ type: 'action', kind: 'till', plot: t.index });
    else if (plot.state === 'tilled') send({ type: 'action', kind: 'plant', plot: t.index, crop: selectedSeed });
    else if (plot.growth >= CROPS[plot.crop].days) send({ type: 'action', kind: 'harvest', plot: t.index });
    else send({ type: 'action', kind: 'water', plot: t.index });
  } else if (t.type === 'tree') send({ type: 'action', kind: 'chop', tree: t.index });
  else if (t.type === 'forage') send({ type: 'action', kind: 'forage', node: t.index });
  else if (t.type === 'pond') send({ type: 'action', kind: 'fish' });
  else if (t.type === 'shipping') send({ type: 'action', kind: 'sell' });
  else if (t.type === 'stall') openDrawer('shop');
  else if (t.type === 'cottage') send({ type: 'action', kind: 'sleep' });
}

/* ============ 抽屉（背包 / 目标 / 商店 / 菜单） ============ */
let drawerKind = null;
function openDrawer(kind) { drawerKind = kind; els.drawer.classList.remove('hidden'); refreshDrawer(); }
function closeDrawer() { drawerKind = null; els.drawer.classList.add('hidden'); }
$('drawer-close').addEventListener('click', closeDrawer);
$('btn-bag').addEventListener('click', () => openDrawer('bag'));
$('btn-goals').addEventListener('click', () => openDrawer('goals'));
$('btn-menu').addEventListener('click', () => openDrawer('menu'));

function refreshDrawer() {
  if (!drawerKind || !farmState) return;
  const inv = farmState.inventory;
  if (drawerKind === 'bag') {
    els.drawerTitle.textContent = '🎒 共享背包';
    const foods = ['berry', 'mushroom', 'carrot', 'strawberry', 'fish'];
    els.drawerBody.innerHTML =
      '<div class="drawer-grid">' +
      Object.keys(ITEM_LABELS).map((k) => `<div class="drawer-item">${ITEM_LABELS[k]}<div class="num">${inv[k]}</div></div>`).join('') +
      '</div>' +
      foods.filter((f) => inv[f] > 0).map((f) =>
        `<div class="drawer-row"><span>吃掉 1 个${ITEM_LABELS[f].split(' ')[1]}恢复体力</span><button data-eat="${f}">吃掉</button></div>`).join('') +
      '<p style="margin-top:8px;color:#a07c50">收获放进出货箱卖钱，种子在种子小摊购买。背包和金币是雅静大王与凯文大王共享的。</p>';
    els.drawerBody.querySelectorAll('[data-eat]').forEach((b) =>
      b.addEventListener('click', () => send({ type: 'action', kind: 'eat', item: b.dataset.eat })));
  } else if (drawerKind === 'goals') {
    els.drawerTitle.textContent = '🎯 农场小目标';
    els.drawerBody.innerHTML = GOALS.map((g) => {
      const doneGoal = farmState.goalsDone.includes(g.id);
      const cur = Math.min(farmState.stats[g.stat], g.target);
      return `<div class="drawer-row"><span>${doneGoal ? '✅' : '🌱'} ${g.label}（${cur}/${g.target}）</span><strong>+${g.reward} 🪙</strong></div>`;
    }).join('') + '<p style="margin-top:8px;color:#a07c50">两个人一起努力，目标奖励自动发到共享金币里。</p>';
  } else if (drawerKind === 'shop') {
    els.drawerTitle.textContent = '🌱 种子小摊';
    els.drawerBody.innerHTML =
      `<p>共享金币：<strong>${farmState.coins} 🪙</strong></p>` +
      Object.entries(CROPS).map(([key, crop]) =>
        `<div class="drawer-row"><span>${ITEM_LABELS[crop.seedKey]} · ${crop.seedPrice} 金币/包 · ${crop.days} 天成熟 · 现有 ${inv[crop.seedKey]} 包</span>
         <span><button data-buy="${key}" data-count="1">买 1 包</button> <button data-buy="${key}" data-count="5">买 5 包</button></span></div>`).join('');
    els.drawerBody.querySelectorAll('[data-buy]').forEach((b) =>
      b.addEventListener('click', () => send({ type: 'action', kind: 'buy', crop: b.dataset.buy, count: Number(b.dataset.count) })));
  } else if (drawerKind === 'menu') {
    els.drawerTitle.textContent = '☰ 菜单';
    const invite = `${location.origin}${location.pathname}?room=${roomCode}`;
    els.drawerBody.innerHTML = `
      <div class="drawer-row"><span>房间号</span><strong style="letter-spacing:3px">${roomCode}</strong></div>
      <div class="drawer-row"><span>你控制</span><strong>${NAMES[myChar]}${isHost ? '（房主）' : ''}</strong></div>
      <button class="drawer-action" id="m-copy">📋 复制邀请链接</button>
      <button class="drawer-action ghost" id="m-happy">😊 开心一下</button>
      <button class="drawer-action ghost" id="m-shy">🥺 害羞一下</button>
      <button class="drawer-action ghost" id="m-help">❓ 玩法说明</button>
      ${isHost ? '<button class="drawer-action danger" id="m-reset">🔄 重置农场（房主）</button>' : ''}
      <button class="drawer-action danger" id="m-leave">🚪 离开房间</button>`;
    $('m-copy').addEventListener('click', async () => {
      const text = `来和我一起玩雅静大王与凯文大王的联机农场！打开链接后输入房间号 ${roomCode}，选另一位大王就能加入：${invite}`;
      try { await navigator.clipboard.writeText(text); toast('邀请链接已复制，发给对方吧！'); }
      catch { prompt('复制下面的邀请链接：', text); }
    });
    $('m-happy').addEventListener('click', () => { send({ type: 'action', kind: 'emote', emote: 'happy' }); closeDrawer(); });
    $('m-shy').addEventListener('click', () => { send({ type: 'action', kind: 'emote', emote: 'shy' }); closeDrawer(); });
    $('m-help').addEventListener('click', () => { drawerKind = 'help'; refreshDrawer(); });
    const resetBtn = $('m-reset');
    if (resetBtn) resetBtn.addEventListener('click', () => {
      if (confirm('确定要重置整个农场吗？作物、金币和背包都会重新开始。')) { send({ type: 'reset' }); closeDrawer(); }
    });
    $('m-leave').addEventListener('click', () => {
      if (confirm('确定要离开房间吗？你的角色位置会被释放。')) send({ type: 'leave' });
    });
  } else if (drawerKind === 'help') {
    els.drawerTitle.textContent = '❓ 玩法说明';
    els.drawerBody.innerHTML = `
      <p>🌾 <strong>种田</strong>：走到田边点「互动」，依次开垦 → 播种 → 浇水 → 睡觉长大 → 收获。点工具栏的种子可以切换胡萝卜/草莓/南瓜。</p>
      <p>🪙 <strong>赚钱</strong>：收获后走到出货箱点互动卖掉，再去种子小摊买新种子。</p>
      <p>🪓 <strong>采集</strong>：砍树得木材，池塘边钓鱼，灌木丛采野莓和蘑菇。</p>
      <p>🏡 <strong>睡觉</strong>：两个人都要回小屋门口点互动睡觉，才会进入下一天；作物浇过水才会生长。</p>
      <p>🎮 <strong>操作</strong>：手机用左下摇杆移动（推满是冲刺），右下按钮跳跃和互动；电脑用 WASD/方向键移动，空格跳跃，E 互动。</p>
      <p>📱 <strong>联机</strong>：把邀请链接或房间号发给对方，对方选另一位大王加入同一个农场。</p>`;
  }
}

/* ============ 主循环 ============ */
const OBSTACLES = [
  { x: -14, z: -12, r: 3.6 }, // 小屋
  { x: SPOTS.pond.x, z: SPOTS.pond.z, r: 4.4 },
  { x: SPOTS.shipping.x, z: SPOTS.shipping.z, r: 1.3 },
  { x: SPOTS.stall.x, z: SPOTS.stall.z, r: 1.7 },
  ...TREE_POS.map((p) => ({ x: p.x, z: p.z, r: 0.8 })),
];
let lastMoveSend = 0;
let camTarget = new THREE.Vector3(0, 0, -2);
const clock = new THREE.Clock();

function updateSky() {
  if (!farmState) return;
  const m = farmState.minutes;
  const dayFrac = THREE.MathUtils.clamp((m - 360) / (20 * 60 - 360), 0, 1); // 6:00-20:00
  const brightness = 0.35 + Math.sin(dayFrac * Math.PI) * 0.75;
  const rainy = farmState.weather === 'rainy';
  const sky = new THREE.Color().setHSL(0.58, rainy ? 0.25 : 0.65, 0.35 + brightness * 0.4);
  scene.background = sky;
  scene.fog.color = sky;
  sun.intensity = (rainy ? 0.7 : 1.6) * brightness;
  hemi.intensity = 0.45 + brightness * 0.55;
  const ang = dayFrac * Math.PI;
  sun.position.set(Math.cos(ang) * 24, 8 + Math.sin(ang) * 22, 12);
}

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;
  const me = characters[myChar];

  // 移动输入（键盘 + 摇杆）
  let ix = input.x, iz = input.z;
  if (keys['a'] || keys['arrowleft']) ix -= 1;
  if (keys['d'] || keys['arrowright']) ix += 1;
  if (keys['w'] || keys['arrowup']) iz -= 1;
  if (keys['s'] || keys['arrowdown']) iz += 1;
  const len = Math.hypot(ix, iz);
  const sprint = input.sprint || keys['shift'];
  if (joined && len > 0.12) {
    const speed = sprint ? 7.2 : 4.4;
    const nx = ix / Math.max(1, len), nz = iz / Math.max(1, len);
    me.x = THREE.MathUtils.clamp(me.x + nx * speed * dt, -BOUNDS.x + 0.6, BOUNDS.x - 0.6);
    me.z = THREE.MathUtils.clamp(me.z + nz * speed * dt, -BOUNDS.z + 0.6, BOUNDS.z - 0.6);
    for (const ob of OBSTACLES) {
      const d = Math.hypot(me.x - ob.x, me.z - ob.z);
      if (d < ob.r && d > 0.001) {
        me.x = ob.x + (me.x - ob.x) / d * ob.r;
        me.z = ob.z + (me.z - ob.z) / d * ob.r;
      }
    }
    const targetRy = Math.atan2(nx, nz);
    let dry = targetRy - me.ry;
    while (dry > Math.PI) dry -= Math.PI * 2;
    while (dry < -Math.PI) dry += Math.PI * 2;
    me.ry += dry * Math.min(1, dt * 12);
    me.moving = true;
  } else {
    me.moving = false;
  }

  // 位置上报（约 12 次/秒）
  if (joined && t - lastMoveSend > 0.08) {
    lastMoveSend = t;
    send({ type: 'move', x: me.x, z: me.z, ry: me.ry, moving: me.moving, jumping: me.y > 0.05, y: me.y });
  }

  for (const key of Object.keys(characters)) updateCharacter(characters[key], dt, t);

  // 相机跟随自己（大厅时看两位大王）
  const focus = joined ? me : { x: 0, z: -2 };
  camTarget.lerp(new THREE.Vector3(focus.x, 0, focus.z), Math.min(1, dt * 4));
  const portrait = window.innerHeight > window.innerWidth;
  const camDist = joined ? (portrait ? 17 : 14.5) : 11;
  const camHeight = joined ? (portrait ? 15 : 12) : 5.5;
  camera.position.set(camTarget.x, camHeight, camTarget.z + camDist);
  camera.lookAt(camTarget.x, 1.2, camTarget.z - (joined ? 1.5 : 0));

  // 名牌投影
  for (const key of Object.keys(characters)) {
    const c = characters[key];
    const v = new THREE.Vector3(c.x, 3.35 + c.y, c.z).project(camera);
    const sx = (v.x * 0.5 + 0.5) * window.innerWidth;
    const sy = (-v.y * 0.5 + 0.5) * window.innerHeight;
    c.plate.style.left = `${sx}px`;
    c.plate.style.top = `${sy}px`;
    c.plate.style.display = v.z < 1 ? 'block' : 'none';
  }

  // 互动提示
  if (joined && farmState) {
    const target = nearestTarget();
    if (target) {
      els.hint.textContent = targetLabel(target);
      els.hint.classList.remove('hidden');
    } else els.hint.classList.add('hidden');
  }

  // 雨滴下落
  if (rain.visible) {
    const pos = rainGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      let y = pos.getY(i) - dt * 14;
      if (y < 0) y = 18;
      pos.setY(i, y);
    }
    pos.needsUpdate = true;
    rain.position.set(me.x, 0, me.z);
  }

  updateSky();
  renderer.render(scene, camera);
}
animate();

// 防止双击缩放 / 下拉刷新
document.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
document.addEventListener('dblclick', (e) => e.preventDefault());
