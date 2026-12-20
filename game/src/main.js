// STORMPOST — Mail Run Through the Living Sky
// An original flight game: you pilot a canvas-wing mail glider between floating
// isles, riding thermals, threading sky-gates and dropping parcels of bottled
// daylight onto delivery pads while a living storm front eats the route behind
// you. Energy is the heart of it: dive to gain speed, climb and you bleed it,
// thermals give it back for free, boost burns it. Five missions, rising wind.
'use strict';
const cv = document.getElementById('game');
const ctx = cv.getContext('2d');
const statusEl = document.getElementById('status');
let W = 1280, H = 720, DPR = 1;
function resize() {
  DPR = Math.min(2, window.devicePixelRatio || 1);
  W = window.innerWidth; H = window.innerHeight;
  cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
}
window.addEventListener('resize', resize); resize();
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
const TAU = Math.PI * 2;
// Seeded RNG so screenshot mode and replays are deterministic.
const params = new URLSearchParams(location.search);
let seed = (parseInt(params.get('seed') || '7', 10) >>> 0) || 7;
function rnd() { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed / 4294967296; }
const rr = (a, b) => a + rnd() * (b - a);

// ---------- audio: all synthesized, no assets ----------
let AC = null, engineOsc = null, engineGain = null, windGain = null, muted = false;
function initAudio() {
  if (AC) { if (AC.state === 'suspended') AC.resume(); return; }
  try {
    AC = new (window.AudioContext || window.webkitAudioContext)();
    engineOsc = AC.createOscillator(); engineOsc.type = 'sawtooth'; engineOsc.frequency.value = 62;
    const lp = AC.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 420;
    engineGain = AC.createGain(); engineGain.gain.value = 0.0;
    engineOsc.connect(lp).connect(engineGain).connect(AC.destination); engineOsc.start();
    const nb = AC.createBuffer(1, AC.sampleRate * 2, AC.sampleRate);
    const d = nb.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = AC.createBufferSource(); src.buffer = nb; src.loop = true;
    const bp = AC.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 700; bp.Q.value = 0.6;
    windGain = AC.createGain(); windGain.gain.value = 0.0;
    src.connect(bp).connect(windGain).connect(AC.destination); src.start();
  } catch (e) { AC = null; }
}
function tone(f, dur, type, vol, slideTo, delay) {
  if (!AC || muted) return;
  const t = AC.currentTime + (delay || 0);
  const o = AC.createOscillator(), g = AC.createGain();
  o.type = type || 'sine'; o.frequency.setValueAtTime(f, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(vol || 0.12, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(AC.destination); o.start(t); o.stop(t + dur + 0.02);
}
const sfx = {
  gate: c => { tone(660 + c * 60, .18, 'sine', .14); tone(990 + c * 60, .24, 'sine', .1, null, .07); },
  drop: () => tone(520, .35, 'sine', .1, 180),
  land: () => { tone(523, .16, 'triangle', .16); tone(659, .16, 'triangle', .16, null, .1); tone(784, .3, 'triangle', .18, null, .2); },
  miss: () => tone(220, .3, 'triangle', .12, 140),
  hit: () => { tone(110, .25, 'square', .14, 55); tone(70, .3, 'sawtooth', .1, 40); },
  thermal: () => tone(392, .4, 'sine', .06, 587),
  win: () => [523, 659, 784, 1046].forEach((f, i) => tone(f, .35, 'triangle', .16, null, i * .13)),
  lose: () => [392, 330, 262, 196].forEach((f, i) => tone(f, .4, 'triangle', .14, null, i * .16)),
  click: () => tone(880, .06, 'sine', .08),
};

// ---------- world definition ----------
const MISSIONS = [
  { name: 'Dawn Post',      gates: 3, drops: 1, time: 75,  wind: 0.15, rocks: 4,  hue: 0 },
  { name: 'Gullwind Reach', gates: 4, drops: 1, time: 80,  wind: 0.35, rocks: 7,  hue: 1 },
  { name: 'The Amber Stair',gates: 4, drops: 2, time: 90,  wind: 0.55, rocks: 10, hue: 2 },
  { name: 'Violet Squall',  gates: 5, drops: 2, time: 95,  wind: 0.8,  rocks: 13, hue: 3 },
  { name: 'Heart of the Storm', gates: 5, drops: 2, time: 100, wind: 1.05, rocks: 16, hue: 4 },
];
const SKIES = [
  ['#2b4a8f', '#7fb2e8', '#ffd9a0'], ['#274b7a', '#6fb7d9', '#cdeffd'],
  ['#5a3a7a', '#d98a5a', '#ffd27a'], ['#33255e', '#7a5aa8', '#e8b7ff'],
  ['#1c2140', '#4a5a8f', '#ffb37a'],
];
let state = 'menu'; // menu | play | pause | win | lose | missionclear
let mission = 0, score = 0, totalScore = 0, combo = 0, bestCombo = 0;
let timeLeft = 0, elapsed = 0, shake = 0, flash = 0, flashCol = '#fff';
let msg = '', msgT = 0, subMsg = '';
const P = { x: 0, y: 46, vx: 0, vy: 0, speed: 42, throttle: 0.55, bank: 0, pitch: 0, hull: 100, energy: 70, heading: 0, dist: 0 };
let objectives = [], rocks = [], thermals = [], isles = [], clouds = [], particles = [], parcels = [], birds = [];
let objIdx = 0, gust = 0, gustT = 0, inThermal = false, parcelsLeft = 0, delivered = 0, gatesHit = 0;
const keys = {}; let mouseX = null, mouseY = null, mouseDown = false;
function say(m, s, t) { msg = m; subMsg = s || ''; msgT = t || 2.6; if (statusEl) statusEl.textContent = m + ' ' + subMsg; }

function buildMission(m) {
  const M = MISSIONS[m];
  objectives = []; rocks = []; thermals = []; isles = []; parcels = []; particles = [];
  objIdx = 0; delivered = 0; gatesHit = 0; combo = 0;
  timeLeft = M.time; elapsed = 0;
  P.x = 0; P.y = 46; P.vx = 0; P.vy = 0; P.speed = 44; P.throttle = 0.55;
  P.hull = 100; P.energy = 75; P.heading = 0; P.dist = 0;
  // Interleave gates and delivery pads along the route.
  const seq = [];
  let g = M.gates, d = M.drops;
  while (g > 0 || d > 0) {
    if (g > 0) { seq.push('gate'); g--; }
    if (g > 0 && d > 0 && seq.length % 2 === 1) { seq.push('drop'); d--; }
    else if (g === 0 && d > 0) { seq.push('drop'); d--; }
  }
  let z = 260;
  seq.forEach((kind, i) => {
    const x = rr(-52, 52), y = kind === 'gate' ? rr(26, 78) : rr(14, 30);
    objectives.push({ kind, x, y, z, r: kind === 'gate' ? 15 : 17, done: false, id: i });
    isles.push({ x: x + rr(-8, 8), y: y - (kind === 'gate' ? rr(22, 34) : 4), z: z + rr(-6, 10), s: rr(26, 44), seed: rnd() * 100 });
    z += rr(230, 300);
  });
  // Final home runway isle after the last objective.
  objectives.push({ kind: 'home', x: 0, y: 24, z: z + 60, r: 20, done: false, id: seq.length });
  isles.push({ x: 0, y: 18, z: z + 66, s: 62, seed: 3.3, home: true });
  const routeEnd = z + 200;
  for (let i = 0; i < M.rocks; i++)
    rocks.push({ x: rr(-70, 70), y: rr(18, 86), z: rr(200, routeEnd), s: rr(6, 13), seed: rnd() * 100, hit: false });
  for (let zz = 340; zz < routeEnd; zz += rr(320, 520))
    thermals.push({ x: rr(-55, 55), z: zz, r: rr(20, 30) });
  for (let i = 0; i < 26; i++)
    isles.push({ x: rr(-170, 170), y: rr(-6, 34), z: rr(60, routeEnd + 400), s: rr(20, 58), seed: rnd() * 100 });
  clouds = [];
  for (let i = 0; i < 46; i++)
    clouds.push({ x: rr(-220, 220), y: rr(6, 130), z: rr(0, 900), s: rr(18, 54), a: rr(.25, .75) });
  birds = [];
  for (let i = 0; i < 7; i++) birds.push({ x: rr(-90, 90), y: rr(40, 95), z: rr(120, 700), ph: rnd() * TAU });
  parcelsLeft = M.drops + 1; // one spare parcel
}
function startGame() { mission = 0; totalScore = 0; score = 0; buildMission(0); state = 'play'; say('MISSION 1 — DAWN POST', 'Thread the gold gate ahead. Mouse or ←→↑↓ steer · W/S throttle · SPACE drops a parcel', 4.2); }
function nextMission() {
  totalScore += score; score = 0; mission++;
  if (mission >= MISSIONS.length) { state = 'win'; sfx.win(); return; }
  buildMission(mission); state = 'play';
  say('MISSION ' + (mission + 1) + ' — ' + MISSIONS[mission].name.toUpperCase(), 'Wind rising. The storm is closer now.', 3.4);
}

// ---------- input ----------
window.addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
  if (e.repeat) return;
  keys[k] = true; initAudio();
  if (k === 'm') { muted = !muted; say(muted ? 'SOUND OFF' : 'SOUND ON', '', 1.2); }
  if (state === 'menu' && (k === 'enter' || k === ' ')) { sfx.click(); startGame(); }
  else if (state === 'play' && (k === 'p' || k === 'escape')) { state = 'pause'; say('PAUSED', 'P to resume · R restart mission', 99); }
  else if (state === 'pause' && (k === 'p' || k === 'escape' || k === 'enter')) { state = 'play'; msgT = 0; }
  else if ((state === 'win' || state === 'lose') && (k === 'enter' || k === 'r' || k === ' ')) startGame();
  else if (state === 'missionclear' && (k === 'enter' || k === ' ')) nextMission();
  else if (state === 'play' && k === 'r') { buildMission(mission); say('MISSION RESTARTED', '', 1.6); }
  else if (state === 'play' && k === ' ') dropParcel();
});
window.addEventListener('keyup', e => { keys[e.key.toLowerCase()] = false; });
cv.addEventListener('mousemove', e => { mouseX = e.clientX; mouseY = e.clientY; });
cv.addEventListener('mousedown', e => {
  initAudio(); mouseDown = true; mouseX = e.clientX; mouseY = e.clientY;
  if (state === 'menu') startGame();
  else if (state === 'missionclear') nextMission();
  else if (state === 'win' || state === 'lose') startGame();
  else if (state === 'pause') { state = 'play'; msgT = 0; }
});
window.addEventListener('mouseup', () => mouseDown = false);
cv.addEventListener('touchstart', e => { initAudio(); const t = e.touches[0]; mouseX = t.clientX; mouseY = t.clientY; if (state === 'menu') startGame(); }, { passive: true });
cv.addEventListener('touchmove', e => { const t = e.touches[0]; mouseX = t.clientX; mouseY = t.clientY; }, { passive: true });

function dropParcel() {
  const o = objectives[objIdx];
  if (!o || o.kind !== 'drop' || parcelsLeft <= 0) { if (parcelsLeft <= 0) say('NO PARCELS LEFT', 'Thread gates to finish the route', 1.6); return; }
  parcelsLeft--; sfx.drop();
  parcels.push({ x: P.x, y: P.y - 2, z: P.dist + 6, vx: P.vx * .6, vy: -2, vz: P.speed * .92, spin: 0 });
  say('PARCEL AWAY!', 'Watch it fall to the glowing pad', 1.4);
}
function burst(x, y, z, n, col, spd) {
  for (let i = 0; i < n; i++)
    particles.push({ x, y, z, vx: rr(-1, 1) * (spd || 14), vy: rr(-1, 1) * (spd || 14), vz: rr(-6, 10), life: rr(.5, 1.3), t: 0, col, s: rr(1.5, 3.6) });
}
function addScore(base, label) {
  combo++; bestCombo = Math.max(bestCombo, combo);
  const pts = Math.round(base * (1 + combo * 0.15));
  score += pts; say(label + '  +' + pts, combo > 1 ? 'Combo ×' + combo : '', 2.0);
  return pts;
}

// ---------- simulation ----------
function update(dt) {
  if (state !== 'play') return;
  const M = MISSIONS[mission];
  elapsed += dt; timeLeft -= dt;
  if (timeLeft <= 0) { state = 'lose'; sfx.lose(); say('THE STORM TOOK THE ROUTE', 'Press ENTER to fly again', 99); return; }
  // steering: keyboard axes, mouse pulls toward cursor offset from centre
  let ax = 0, ay = 0;
  if (keys['arrowleft'] || keys['a']) ax -= 1;
  if (keys['arrowright'] || keys['d']) ax += 1;
  if (keys['arrowup']) ay += 1;
  if (keys['arrowdown']) ay -= 1;
  if (mouseX !== null && ax === 0 && ay === 0) {
    ax = clamp((mouseX - W / 2) / (W * 0.32), -1, 1);
    ay = clamp((H * 0.46 - mouseY) / (H * 0.30), -1, 1);
    if (Math.abs(ax) < 0.06) ax = 0; if (Math.abs(ay) < 0.06) ay = 0;
  }
  if (keys['w']) P.throttle = clamp(P.throttle + dt * 0.7, 0, 1);
  if (keys['s']) P.throttle = clamp(P.throttle - dt * 0.7, 0, 1);
  // gusts: smooth random walk, stronger each mission
  gustT -= dt;
  if (gustT <= 0) { gustT = rr(1.2, 3); gust = rr(-1, 1) * M.wind; }
  const gustNow = gust * (0.6 + 0.4 * Math.sin(elapsed * 2.1));
  // energy flight model: pitch trades speed for height
  const boost = (keys['shift'] || mouseDown) && P.energy > 1;
  const targetSpeed = 26 + P.throttle * 46 + (boost ? 26 : 0) - Math.max(0, P.vy) * 0.55 + Math.max(0, -P.vy) * 0.8;
  P.speed += (targetSpeed - P.speed) * Math.min(1, dt * 0.9);
  if (boost) { P.energy = Math.max(0, P.energy - dt * 26); burst(P.x, P.y - 1, 4, 2, '#ffd27a', 5); }
  else P.energy = clamp(P.energy + dt * (P.vy < -6 ? 9 : 2.2), 0, 100);
  P.vx += (ax * 34 + gustNow * 13 - P.vx) * Math.min(1, dt * 2.6);
  const climbCap = P.speed < 34 ? 4 : 19; // stall: slow glider cannot climb
  P.vy += (clamp(ay * 20, -24, climbCap) - P.vy) * Math.min(1, dt * 2.2);
  // thermals: columns of rising air marked by spiralling motes
  inThermal = false;
  for (const t of thermals) {
    const dz = t.z - P.dist;
    if (dz > -14 && dz < 14 && Math.abs(t.x - P.x) < t.r) {
      inThermal = true; P.vy += dt * 26; P.energy = clamp(P.energy + dt * 16, 0, 100);
      if (rnd() < dt * 2) sfx.thermal();
    }
  }
  P.x = clamp(P.x + P.vx * dt, -95, 95);
  P.y += P.vy * dt;
  if (P.y < 7) { P.y = 7; if (P.vy < -13) damage(16, 'HARD SKIM ON THE CLOUD SEA'); P.vy = Math.max(P.vy, 2); }
  if (P.y > 118) { P.y = 118; P.vy = Math.min(P.vy, 0); }
  P.bank += ((clamp(-P.vx * 0.028, -1.05, 1.05)) - P.bank) * Math.min(1, dt * 5);
  P.pitch += ((clamp(P.vy * 0.016, -0.5, 0.42)) - P.pitch) * Math.min(1, dt * 5);
  P.heading = (P.heading + P.vx * dt * 0.14 + 360) % 360;
  const prevDist = P.dist;
  P.dist += P.speed * dt;
  // trail ribbons from wingtips
  if (rnd() < 0.9) particles.push({ x: P.x - 7, y: P.y - .5, z: -2, vx: 0, vy: -1, vz: -P.speed * .25, life: .8, t: 0, col: 'rgba(255,255,255,.75)', s: 1.6, rel: true });
  if (rnd() < 0.9) particles.push({ x: P.x + 7, y: P.y - .5, z: -2, vx: 0, vy: -1, vz: -P.speed * .25, life: .8, t: 0, col: 'rgba(255,255,255,.75)', s: 1.6, rel: true });
  // objectives
  const o = objectives[objIdx];
  if (o) {
    if (o.kind === 'gate' && prevDist < o.z && P.dist >= o.z) {
      const d = Math.hypot(P.x - o.x, P.y - o.y);
      if (d < o.r) { gatesHit++; sfx.gate(combo); flash = .35; flashCol = '#ffd27a'; burst(o.x, o.y, o.z, 42, '#ffd27a', 20); addScore(300, 'GATE THREADED'); P.energy = clamp(P.energy + 14, 0, 100); }
      else { combo = 0; sfx.miss(); say('GATE MISSED', 'The route continues — next marker ahead', 2); }
      o.done = true; objIdx++;
    } else if (o.kind === 'drop' && P.dist > o.z + 130) {
      combo = 0; say('PAD LEFT BEHIND', 'Deliveries missed still let you finish the route', 2.2);
      o.done = true; objIdx++;
    } else if (o.kind === 'home' && P.dist >= o.z) {
      const d = Math.hypot(P.x - o.x, P.y - o.y);
      if (d < o.r + 12) {
        addScore(500 + Math.round(timeLeft) * 10, 'HOME ISLE REACHED');
        burst(o.x, o.y + 6, o.z, 70, '#9fe8ff', 24);
        state = 'missionclear'; sfx.win();
        say('MISSION ' + (mission + 1) + ' COMPLETE', 'Score ' + score + ' · ENTER for the next route', 99);
      } else { o.z = P.dist + 320; say('MISSED THE HOME ISLE', 'Circle back — a fresh approach is marked', 2.4); }
    }
  }
  // parcels in flight
  for (const pc of parcels) {
    pc.vy -= 26 * dt; pc.x += pc.vx * dt; pc.y += pc.vy * dt; pc.z += pc.vz * dt; pc.spin += dt * 5;
    const ob = objectives[objIdx];
    if (ob && ob.kind === 'drop' && pc.y <= ob.y + 2) {
      const d = Math.hypot(pc.x - ob.x, pc.z - ob.z);
      if (d < ob.r + 4) {
        delivered++; sfx.land(); flash = .4; flashCol = '#9fe8ff';
        burst(ob.x, ob.y + 4, ob.z, 55, '#9fe8ff', 18);
        addScore(600, 'DAYLIGHT DELIVERED'); ob.done = true; objIdx++;
      } else { sfx.miss(); say('PARCEL LOST IN THE CLOUDS', parcelsLeft > 0 ? 'You have a spare — line up and drop again' : 'No spares left', 2.4); combo = 0; }
      pc.dead = true;
    } else if (pc.y < 2) { pc.dead = true; sfx.miss(); say('PARCEL LOST IN THE CLOUD SEA', '', 2); combo = 0; }
  }
  parcels = parcels.filter(p => !p.dead);
  // rock collisions
  for (const r of rocks) {
    const dz = r.z - P.dist;
    if (!r.hit && dz > -4 && dz < 4 && Math.hypot(P.x - r.x, P.y - r.y) < r.s * 0.85) {
      r.hit = true; damage(22, 'CLIPPED A SKY-ROCK'); burst(P.x, P.y, P.dist, 36, '#ffb37a', 18);
    }
  }
  // ambient life
  for (const c of clouds) { if (c.z - (P.dist % 900) < -80) { c.z += 900; c.x = P.x + rr(-220, 220); } }
  for (const b of birds) { b.ph += dt * 9; b.x += Math.sin(elapsed + b.ph) * dt * 4; if (b.z < P.dist - 40) { b.z = P.dist + rr(400, 800); b.x = P.x + rr(-90, 90); b.y = rr(40, 95); } }
  for (const p of particles) { p.t += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += (p.rel ? 0 : p.vz * dt); if (p.rel) p.z -= P.speed * dt * .8; }
  particles = particles.filter(p => p.t < p.life);
  if (msgT > 0 && msgT < 90) msgT -= dt;
  shake = Math.max(0, shake - dt * 2.4); flash = Math.max(0, flash - dt);
  if (AC && engineGain) {
    const on = state === 'play' && !muted;
    engineGain.gain.value += ((on ? 0.028 + P.throttle * 0.035 : 0) - engineGain.gain.value) * dt * 4;
    engineOsc.frequency.value = 52 + P.speed * 0.85 + (boost ? 22 : 0);
    windGain.gain.value += ((on ? clamp(P.speed / 900, 0, .09) : 0) - windGain.gain.value) * dt * 3;
  }
}
function damage(n, why) {
  P.hull -= n; combo = 0; shake = Math.min(1, shake + .7); flash = .3; flashCol = '#ff6b5a'; sfx.hit();
  if (P.hull <= 0) { P.hull = 0; state = 'lose'; sfx.lose(); say('THE GLIDER CAME APART', 'Press ENTER to fly again', 99); }
  else say(why, 'Hull ' + Math.round(P.hull) + '%', 2);
}

// ---------- rendering: chase view over a sea of clouds ----------
const F = 560; // focal length in px at 720p, scaled by height
function project(x, y, zAbs) {
  const dz = zAbs - P.dist;
  if (dz < 2) return null;
  const s = (F * (H / 720)) / dz;
  return { x: W / 2 + (x - P.x * 0.82) * s, y: H * 0.52 - (y - P.y) * s, s, dz };
}
function drawSky() {
  const sky = SKIES[MISSIONS[mission].hue];
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, sky[0]); g.addColorStop(0.55, sky[1]); g.addColorStop(0.82, sky[2]); g.addColorStop(1, '#fff3e0');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  // sun with halo, drifting slowly against heading
  const sx = W * 0.78 - (P.heading % 60), sy = H * 0.2;
  const sg = ctx.createRadialGradient(sx, sy, 4, sx, sy, H * 0.34);
  sg.addColorStop(0, 'rgba(255,246,214,.95)'); sg.addColorStop(0.12, 'rgba(255,224,160,.55)'); sg.addColorStop(1, 'rgba(255,224,160,0)');
  ctx.fillStyle = sg; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#fff6d6'; ctx.beginPath(); ctx.arc(sx, sy, H * 0.035, 0, TAU); ctx.fill();
  // far mountain silhouettes, two parallax layers
  for (let layer = 0; layer < 2; layer++) {
    ctx.fillStyle = layer ? 'rgba(52,64,110,.55)' : 'rgba(84,96,150,.38)';
    ctx.beginPath(); ctx.moveTo(0, H * 0.66);
    const off = (P.dist * (layer ? 0.05 : 0.02) + P.x * (layer ? 1.4 : 0.7)) % 260;
    for (let x = -260; x < W + 260; x += 65) {
      const hgt = 40 + 70 * Math.abs(Math.sin((x + off * 3 + layer * 90) * 0.011));
      ctx.lineTo(x - off, H * 0.66 - hgt * (H / 720));
      ctx.lineTo(x - off + 32, H * 0.66 - hgt * 0.45 * (H / 720));
    }
    ctx.lineTo(W, H * 0.66); ctx.closePath(); ctx.fill();
  }
  // storm wall behind: dark churn creeping in from the left as time runs out
  const M = MISSIONS[mission];
  const storm = clamp(1 - timeLeft / M.time, 0, 1);
  if (state !== 'menu' && storm > 0.04) {
    const sw = W * 0.34 * storm;
    const stg = ctx.createLinearGradient(0, 0, sw + 160, 0);
    stg.addColorStop(0, 'rgba(24,20,48,.88)'); stg.addColorStop(1, 'rgba(24,20,48,0)');
    ctx.fillStyle = stg; ctx.fillRect(0, 0, sw + 160, H);
    ctx.fillStyle = 'rgba(30,26,58,.8)';
    for (let i = 0; i < 9; i++) {
      const cy = (i / 9) * H + Math.sin(elapsed * 1.4 + i * 2.2) * 16;
      ctx.beginPath(); ctx.ellipse(sw * (0.35 + 0.1 * Math.sin(i * 3.1 + elapsed)), cy, 90 + 40 * Math.sin(i * 1.7), 52, 0, 0, TAU); ctx.fill();
    }
    if (rnd() < 0.012 && storm > 0.45) { flash = Math.max(flash, .12); flashCol = '#cdd8ff'; }
  }
}
function drawCloudSea() {
  // cloud sea floor: soft billows in perspective rows
  const horizon = H * 0.66;
  const g = ctx.createLinearGradient(0, horizon, 0, H);
  g.addColorStop(0, 'rgba(255,240,220,.0)'); g.addColorStop(0.25, '#f7e3c8'); g.addColorStop(1, '#e8c9a8');
  ctx.fillStyle = g; ctx.fillRect(0, horizon, W, H - horizon);
  for (let row = 0; row < 9; row++) {
    const dz = 40 + row * row * 16 + ((P.dist * 1.0) % 16);
    const y = horizon + (H - horizon) * Math.pow(1 - 40 / (dz + 40), 1.6) + row * 2;
    const s = 900 / dz;
    ctx.fillStyle = 'rgba(255,252,246,' + (0.35 + row * 0.07) + ')';
    for (let i = -2; i < 12; i++) {
      const cx = i * W / 9 + Math.sin(i * 7.3 + row * 2.1 + P.dist * 0.004) * 30 - (P.x * s * 0.35 % (W / 9));
      ctx.beginPath(); ctx.ellipse(cx, y, s * 2.6, s * 0.62, 0, 0, TAU); ctx.fill();
    }
  }
}
function drawIsle(isl) {
  const p = project(isl.x, isl.y, isl.z);
  if (!p || p.dz > 1500) return;
  const w = isl.s * p.s, top = p.y;
  // floating rock cone
  const rg = ctx.createLinearGradient(p.x - w, top, p.x + w, top + w * 1.15);
  rg.addColorStop(0, '#7a6a8f'); rg.addColorStop(0.5, '#57486e'); rg.addColorStop(1, '#382e4e');
  ctx.fillStyle = rg;
  ctx.beginPath();
  ctx.moveTo(p.x - w, top);
  for (let i = 1; i <= 5; i++) {
    const t = i / 5, sway = Math.sin(isl.seed + i * 2.4) * w * 0.14 * t;
    ctx.lineTo(p.x - w + 2 * w * t * 0.5 + sway - w * 0.5 * t, top + w * 1.12 * t);
  }
  for (let i = 4; i >= 0; i--) {
    const t = i / 5, sway = Math.sin(isl.seed + i * 3.1) * w * 0.12 * t;
    ctx.lineTo(p.x + w - w * t + sway, top + w * 1.12 * t);
  }
  ctx.closePath(); ctx.fill();
  // grassy cap
  ctx.fillStyle = isl.home ? '#57b06a' : '#4d9e63';
  ctx.beginPath(); ctx.ellipse(p.x, top, w, w * 0.20, 0, 0, TAU); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,.20)';
  ctx.beginPath(); ctx.ellipse(p.x - w * .3, top - w * .05, w * .55, w * .11, 0, 0, TAU); ctx.fill();
  // trees + hut / lighthouse on home isle
  if (w > 26) {
    ctx.fillStyle = '#2e6e42';
    for (let i = 0; i < 4; i++) {
      const tx = p.x + Math.sin(isl.seed * (i + 2)) * w * 0.62, th = w * (0.22 + 0.08 * Math.sin(isl.seed + i));
      ctx.beginPath(); ctx.moveTo(tx, top - th); ctx.lineTo(tx - w * .07, top); ctx.lineTo(tx + w * .07, top); ctx.closePath(); ctx.fill();
    }
  }
  if (isl.home && w > 30) {
    ctx.fillStyle = '#f4ead8'; ctx.fillRect(p.x + w * .34, top - w * .52, w * .13, w * .52);
    ctx.fillStyle = '#d9534a'; ctx.fillRect(p.x + w * .34, top - w * .52, w * .13, w * .12);
    ctx.fillRect(p.x + w * .34, top - w * .30, w * .13, w * .10);
    const beam = 0.35 + 0.3 * Math.sin(elapsed * 2.4);
    ctx.fillStyle = 'rgba(255,240,170,' + beam + ')';
    ctx.beginPath(); ctx.arc(p.x + w * .405, top - w * .56, w * .09, 0, TAU); ctx.fill();
    // runway strip with lit edge markers
    ctx.fillStyle = '#3c4054';
    ctx.beginPath();
    ctx.moveTo(p.x - w * .72, top + w * .10); ctx.lineTo(p.x + w * .55, top + w * .02);
    ctx.lineTo(p.x + w * .62, top + w * .16); ctx.lineTo(p.x - w * .6, top + w * .24);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#ffd27a';
    for (let i = 0; i < 6; i++) { ctx.beginPath(); ctx.arc(p.x - w * .66 + i * w * .24, top + w * .10 - i * w * .013, Math.max(1.6, w * .022), 0, TAU); ctx.fill(); }
  }
}
function drawGate(o, active) {
  const p = project(o.x, o.y, o.z);
  if (!p) return;
  const R = o.r * p.s;
  const pulse = 1 + 0.05 * Math.sin(elapsed * 4);
  ctx.save();
  ctx.globalAlpha = active ? 1 : 0.35;
  ctx.lineWidth = Math.max(2, R * 0.09);
  const gg = ctx.createLinearGradient(p.x - R, p.y - R, p.x + R, p.y + R);
  gg.addColorStop(0, '#ffe9a8'); gg.addColorStop(0.5, '#ffb63d'); gg.addColorStop(1, '#ff8a3d');
  ctx.strokeStyle = gg;
  ctx.shadowColor = '#ffb63d'; ctx.shadowBlur = active ? 26 : 6;
  ctx.beginPath(); ctx.arc(p.x, p.y, R * pulse, 0, TAU); ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.lineWidth = Math.max(1, R * 0.03); ctx.strokeStyle = 'rgba(255,246,214,.9)';
  ctx.beginPath(); ctx.arc(p.x, p.y, R * 0.86 * pulse, 0, TAU); ctx.stroke();
  // pennant flags around the ring, fluttering
  for (let i = 0; i < 8; i++) {
    const a = i / 8 * TAU + elapsed * 0.25;
    const fx = p.x + Math.cos(a) * R * pulse, fy = p.y + Math.sin(a) * R * pulse;
    ctx.fillStyle = i % 2 ? '#d9534a' : '#3d7ab8';
    ctx.beginPath(); ctx.moveTo(fx, fy);
    ctx.lineTo(fx + Math.cos(a) * R * .22, fy + Math.sin(a) * R * .22 + Math.sin(elapsed * 6 + i) * 3);
    ctx.lineTo(fx - Math.sin(a) * R * .12, fy + Math.cos(a) * R * .12);
    ctx.closePath(); ctx.fill();
  }
  ctx.restore();
}
function drawPlane() {
  const cx = W / 2, cy = H * 0.60 + Math.sin(elapsed * 2.2) * 4 - P.vy * 1.1;
  const u = H / 720;
  ctx.save();
  ctx.translate(cx, cy); ctx.rotate(P.bank * 0.85); ctx.scale(u, u * (1 - Math.abs(P.pitch) * 0.35));
  // soft shadow blob far below on the cloud sea
  ctx.fillStyle = 'rgba(40,40,80,.18)';
  ctx.beginPath(); ctx.ellipse(0, 190 / u * u, 120, 16, 0, 0, TAU); ctx.fill();
  // wings: canvas sail with scalloped trailing edge + painted sun stripes
  for (const side of [-1, 1]) {
    const wg = ctx.createLinearGradient(0, 0, side * 235, 30);
    wg.addColorStop(0, '#e85d4a'); wg.addColorStop(0.55, '#f28a4a'); wg.addColorStop(1, '#ffd27a');
    ctx.fillStyle = wg;
    ctx.beginPath();
    ctx.moveTo(side * 14, -6);
    ctx.quadraticCurveTo(side * 150, -34 - P.bank * side * 26, side * 238, -8 - P.bank * side * 40);
    for (let i = 0; i < 5; i++) {
      const t0 = 1 - i / 5, t1 = 1 - (i + 1) / 5;
      ctx.quadraticCurveTo(side * 238 * (t0 + t1) / 2, 26 - P.bank * side * 40 * (t0 + t1) / 2, side * (14 + 224 * t1), 16 - P.bank * side * 34 * t1);
    }
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(120,50,30,.55)'; ctx.lineWidth = 2; ctx.stroke();
    ctx.strokeStyle = 'rgba(255,246,214,.8)'; ctx.lineWidth = 5;
    ctx.beginPath(); ctx.moveTo(side * 60, -14); ctx.quadraticCurveTo(side * 150, -26 - P.bank * side * 26, side * 228, -8 - P.bank * side * 38); ctx.stroke();
    // struts
    ctx.strokeStyle = '#5a4632'; ctx.lineWidth = 3.4;
    ctx.beginPath(); ctx.moveTo(side * 10, 26); ctx.lineTo(side * 150, -16 - P.bank * side * 24); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(side * 10, 26); ctx.lineTo(side * 96, 2 - P.bank * side * 14); ctx.stroke();
  }
  // tail
  ctx.fillStyle = '#d9534a';
  ctx.beginPath(); ctx.moveTo(-58, 66); ctx.lineTo(58, 66); ctx.lineTo(38, 88); ctx.lineTo(-38, 88); ctx.closePath(); ctx.fill();
  ctx.beginPath(); ctx.moveTo(0, 34); ctx.lineTo(13, 86); ctx.lineTo(-13, 86); ctx.closePath(); ctx.fillStyle = '#b83a32'; ctx.fill();
  // fuselage: varnished wood boat hull
  const fg = ctx.createLinearGradient(-30, 0, 30, 0);
  fg.addColorStop(0, '#8a5a34'); fg.addColorStop(0.5, '#c98a4e'); fg.addColorStop(1, '#7a4c2a');
  ctx.fillStyle = fg;
  ctx.beginPath();
  ctx.moveTo(0, -58);
  ctx.quadraticCurveTo(30, -30, 27, 18); ctx.quadraticCurveTo(24, 62, 9, 92);
  ctx.lineTo(-9, 92); ctx.quadraticCurveTo(-24, 62, -27, 18); ctx.quadraticCurveTo(-30, -30, 0, -58);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(90,55,25,.7)'; ctx.lineWidth = 2; ctx.stroke();
  // mail sacks strapped behind the seat
  ctx.fillStyle = '#e8d9b0';
  ctx.beginPath(); ctx.ellipse(-17, 44, 13, 17, 0.3, 0, TAU); ctx.fill();
  ctx.beginPath(); ctx.ellipse(17, 44, 13, 17, -0.3, 0, TAU); ctx.fill();
  ctx.fillStyle = '#d9534a'; ctx.font = 'bold 15px system-ui'; ctx.textAlign = 'center';
  ctx.fillText('✉', -17, 50); ctx.fillText('✉', 17, 50);
  // cockpit: pilot with scarf streaming
  ctx.fillStyle = '#2e4055';
  ctx.beginPath(); ctx.ellipse(0, 6, 21, 26, 0, 0, TAU); ctx.fill();
  ctx.fillStyle = '#f2c49b'; ctx.beginPath(); ctx.arc(0, -14, 13.5, 0, TAU); ctx.fill();
  ctx.fillStyle = '#7a4c2a';
  ctx.beginPath(); ctx.arc(0, -18, 14, Math.PI * 1.02, Math.PI * 1.98); ctx.fill();
  ctx.fillRect(-14, -20, 28, 5);
  ctx.fillStyle = '#22303f';
  ctx.beginPath(); ctx.ellipse(-6, -14, 5.4, 4, 0, 0, TAU); ctx.fill();
  ctx.beginPath(); ctx.ellipse(6, -14, 5.4, 4, 0, 0, TAU); ctx.fill();
  ctx.fillStyle = 'rgba(180,230,255,.85)';
  ctx.beginPath(); ctx.ellipse(-7, -15.5, 2, 1.4, -0.4, 0, TAU); ctx.fill();
  ctx.beginPath(); ctx.ellipse(5, -15.5, 2, 1.4, -0.4, 0, TAU); ctx.fill();
  // scarf
  ctx.strokeStyle = '#3d9db8'; ctx.lineWidth = 7; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(8, -4);
  ctx.quadraticCurveTo(30 + Math.sin(elapsed * 7) * 7, 12, 22 + Math.sin(elapsed * 7 + 1) * 11, 40 + P.speed * 0.14);
  ctx.stroke(); ctx.lineCap = 'butt';
  // propeller blur at the nose
  ctx.save(); ctx.translate(0, -58); ctx.scale(1, 0.30);
  ctx.fillStyle = 'rgba(240,240,255,.20)';
  ctx.beginPath(); ctx.arc(0, 0, 52, 0, TAU); ctx.fill();
  ctx.restore();
  ctx.fillStyle = '#3a2c1e'; ctx.beginPath(); ctx.arc(0, -58, 6.5, 0, TAU); ctx.fill();
  // parcel ready indicator under the hull
  const o = objectives[objIdx];
  if (o && o.kind === 'drop' && parcelsLeft > 0) {
    ctx.fillStyle = '#ffe9a8'; ctx.strokeStyle = '#a86a1e'; ctx.lineWidth = 2;
    const bob = Math.sin(elapsed * 5) * 2.5;
    ctx.fillRect(-13, 62 + bob, 26, 19); ctx.strokeRect(-13, 62 + bob, 26, 19);
    ctx.beginPath(); ctx.moveTo(-13, 62 + bob); ctx.lineTo(13, 81 + bob); ctx.moveTo(13, 62 + bob); ctx.lineTo(-13, 81 + bob); ctx.stroke();
  }
  ctx.restore();
}
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function gauge(x, y, r, frac, label, value, col) {
  ctx.save();
  ctx.fillStyle = 'rgba(14,20,38,.72)'; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
  ctx.strokeStyle = 'rgba(255,226,160,.85)'; ctx.lineWidth = 2; ctx.stroke();
  for (let i = 0; i <= 10; i++) {
    const a = Math.PI * 0.75 + i / 10 * Math.PI * 1.5;
    ctx.strokeStyle = i > 8 ? '#ff8a6b' : 'rgba(255,255,255,.75)'; ctx.lineWidth = i % 5 ? 1.4 : 2.6;
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(a) * r * .8, y + Math.sin(a) * r * .8);
    ctx.lineTo(x + Math.cos(a) * r * .93, y + Math.sin(a) * r * .93); ctx.stroke();
  }
  const a = Math.PI * 0.75 + clamp(frac, 0, 1) * Math.PI * 1.5;
  ctx.strokeStyle = col; ctx.lineWidth = 3.4; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(a) * r * .74, y + Math.sin(a) * r * .74); ctx.stroke();
  ctx.lineCap = 'butt'; ctx.fillStyle = '#ffe2a0'; ctx.beginPath(); ctx.arc(x, y, 3.4, 0, TAU); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.textAlign = 'center';
  ctx.font = 'bold ' + Math.round(r * .34) + 'px system-ui'; ctx.fillText(value, x, y + r * .52);
  ctx.font = '600 ' + Math.round(r * .21) + 'px system-ui'; ctx.fillStyle = 'rgba(255,255,255,.8)';
  ctx.fillText(label, x, y + r * .78);
  ctx.restore();
}
function bar(x, y, w, frac, col, label) {
  ctx.fillStyle = 'rgba(14,20,38,.66)'; roundRect(x, y, w, 17, 8); ctx.fill();
  ctx.fillStyle = col; roundRect(x + 2, y + 2, Math.max(0, (w - 4) * clamp(frac, 0, 1)), 13, 6); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.font = 'bold 10.5px system-ui'; ctx.textAlign = 'left';
  ctx.fillText(label, x + 8, y + 12.5);
}
function drawHUD() {
  const u = H / 720, M = MISSIONS[mission];
  // top bar: mission, score, storm timer
  ctx.fillStyle = 'rgba(12,17,34,.62)'; roundRect(14, 12, 372 * u + 90, 58 * u + 12, 14); ctx.fill();
  ctx.textAlign = 'left'; ctx.fillStyle = '#ffe2a0';
  ctx.font = 'bold ' + Math.round(19 * u + 4) + 'px system-ui';
  ctx.fillText('MISSION ' + (mission + 1) + '/5 · ' + M.name, 28, 38 * u + 8);
  ctx.fillStyle = '#fff'; ctx.font = '600 ' + Math.round(15 * u + 3) + 'px system-ui';
  ctx.fillText('Score ' + (totalScore + score) + '   Combo ×' + combo + '   ✉ ' + delivered + '/' + M.drops + '   ◎ ' + gatesHit + '/' + M.gates, 28, 62 * u + 10);
  const tw = 300 * u + 60, tx = W / 2 - tw / 2;
  ctx.fillStyle = 'rgba(12,17,34,.62)'; roundRect(tx, 12, tw, 46, 13); ctx.fill();
  const tf = clamp(timeLeft / M.time, 0, 1);
  ctx.fillStyle = tf < 0.22 ? '#ff6b5a' : tf < 0.45 ? '#ffb63d' : '#7ad9a8';
  roundRect(tx + 4, 34, (tw - 8) * tf, 13, 6); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.font = 'bold 15px system-ui';
  ctx.fillText('⛈ STORM IN ' + Math.max(0, Math.ceil(timeLeft)) + 's', W / 2, 28);
  // compass strip
  ctx.fillStyle = 'rgba(12,17,34,.55)'; roundRect(W - 252 * u - 40, 12, 238 * u + 26, 46, 13); ctx.fill();
  ctx.font = 'bold 14px system-ui';
  for (let d = -60; d <= 60; d += 30) {
    const hdg = ((Math.round(P.heading / 30) * 30 + d) % 360 + 360) % 360;
    const x = W - 133 * u - 27 + (d - (P.heading % 30)) * 1.65 * u;
    ctx.fillStyle = hdg % 90 === 0 ? '#ffe2a0' : 'rgba(255,255,255,.75)';
    ctx.fillText(hdg % 90 === 0 ? 'NESW'[hdg / 90] : String(hdg), x, 34);
    ctx.fillRect(x - 1, 40, 2, 7);
  }
  ctx.fillStyle = '#ff8a6b';
  ctx.beginPath(); ctx.moveTo(W - 133 * u - 27, 52); ctx.lineTo(W - 140 * u - 27, 60); ctx.lineTo(W - 126 * u - 27, 60); ctx.closePath(); ctx.fill();
  // instruments bottom-left, bars bottom-right
  const gr = 54 * u + 12;
  gauge(24 + gr, H - 24 - gr, gr, P.speed / 110, 'SPEED kt', String(Math.round(P.speed * 1.9)), '#ffd27a');
  gauge(44 + gr * 3, H - 24 - gr, gr, P.y / 120, 'ALTITUDE ft', String(Math.round(P.y * 38)), '#9fe8ff');
  const bx = W - 252 * u - 30, bw = 228 * u + 16;
  bar(bx, H - 118 * u - 16, bw, P.hull / 100, P.hull > 45 ? '#7ad9a8' : '#ff6b5a', 'HULL ' + Math.round(P.hull) + '%');
  bar(bx, H - 92 * u - 16, bw, P.energy / 100, '#ffd27a', 'ENERGY — dive / thermal to refill');
  bar(bx, H - 66 * u - 16, bw, P.throttle, '#7ab8ff', 'THROTTLE W/S · SHIFT boost');
  ctx.fillStyle = 'rgba(255,255,255,.92)'; ctx.textAlign = 'right'; ctx.font = '600 13.5px system-ui';
  ctx.fillText('Parcels ✉ ×' + parcelsLeft + (inThermal ? '   ·   ♨ THERMAL LIFT!' : '') + (Math.abs(gust) > .45 ? '   ·   💨 GUST ' + (gust > 0 ? '→' : '←') : ''), W - 24, H - 26 * u - 8);
  // objective marker + distance + drop reticle
  const o = objectives[objIdx];
  if (o && state === 'play') {
    const p = project(o.x, o.kind === 'drop' ? o.y + 10 : o.y, o.z);
    const dist = Math.max(0, Math.round(o.z - P.dist));
    const label = o.kind === 'gate' ? '◎ GATE ' + dist + 'm' : o.kind === 'drop' ? '✉ DROP PAD ' + dist + 'm — SPACE' : '⌂ HOME ISLE ' + dist + 'm';
    let mx = W / 2, my = 92;
    if (p && p.dz < 1400) { mx = clamp(p.x, 90, W - 90); my = clamp(p.y - (o.r * p.s) - 34, 84, H - 150); }
    ctx.fillStyle = 'rgba(12,17,34,.72)'; roundRect(mx - 118, my - 20, 236, 34, 10); ctx.fill();
    ctx.strokeStyle = o.kind === 'drop' ? '#7ad9ff' : '#ffd27a'; ctx.lineWidth = 1.6; roundRect(mx - 118, my - 20, 236, 34, 10); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.font = 'bold 15.5px system-ui';
    ctx.fillText(label, mx, my + 2);
    ctx.fillStyle = '#ffd27a';
    ctx.beginPath(); ctx.moveTo(mx, my + 24); ctx.lineTo(mx - 8, my + 13); ctx.lineTo(mx + 8, my + 13); ctx.closePath(); ctx.fill();
    if (o.kind === 'drop' && parcelsLeft > 0) {
      // predicted parcel landing point: solve fall time from current height
      const dy = Math.max(0, P.y - 2 - (o.y + 2));
      const tf2 = (-2 + Math.sqrt(4 + 52 * dy)) / 26;
      const lx = P.x + P.vx * .6 * tf2, lz = P.dist + 6 + P.speed * .92 * tf2;
      const lp = project(lx, o.y + 2, lz);
      if (lp) {
        const good = Math.hypot(lx - o.x, lz - o.z) < o.r + 4;
        ctx.strokeStyle = good ? '#7dff9a' : 'rgba(255,255,255,.85)';
        ctx.lineWidth = 2.4;
        ctx.beginPath(); ctx.arc(lp.x, lp.y, 17 + 3 * Math.sin(elapsed * 6), 0, TAU); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(lp.x - 24, lp.y); ctx.lineTo(lp.x - 8, lp.y); ctx.moveTo(lp.x + 8, lp.y); ctx.lineTo(lp.x + 24, lp.y);
        ctx.moveTo(lp.x, lp.y - 8); ctx.lineTo(lp.x, lp.y + 8); ctx.stroke();
        if (good) { ctx.fillStyle = '#7dff9a'; ctx.font = 'bold 16px system-ui'; ctx.fillText('DROP NOW! [SPACE]', lp.x, lp.y - 30); }
      }
    }
  }
  if (msgT > 0 && msg) {
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(12,17,34,.58)';
    const wdt = Math.max(ctx.measureText(msg).width, 420) + 90;
    roundRect(W / 2 - wdt / 2, H * 0.155, wdt, subMsg ? 74 : 50, 16); ctx.fill();
    ctx.fillStyle = '#ffe9a8'; ctx.font = 'bold ' + Math.round(27 * u + 5) + 'px system-ui';
    ctx.fillText(msg, W / 2, H * 0.155 + 36 * u + 6);
    if (subMsg) { ctx.fillStyle = '#fff'; ctx.font = '600 ' + Math.round(15 * u + 3) + 'px system-ui'; ctx.fillText(subMsg, W / 2, H * 0.155 + 62 * u + 6); }
  }
  ctx.fillStyle = 'rgba(255,255,255,.75)'; ctx.textAlign = 'left'; ctx.font = '600 12.5px system-ui';
  ctx.fillText('Mouse / ←→↑↓ steer · W/S throttle · SHIFT boost · SPACE drop · P pause · M mute', 22, H - 8);
}
function drawPad(o, active) {
  const p = project(o.x, o.y, o.z);
  if (!p) return;
  const w = o.r * p.s;
  ctx.save(); ctx.globalAlpha = active ? 1 : 0.4;
  // light column so the pad reads from far away
  const lg = ctx.createLinearGradient(0, p.y - w * 6, 0, p.y);
  lg.addColorStop(0, 'rgba(120,220,255,0)'); lg.addColorStop(1, 'rgba(120,220,255,.34)');
  ctx.fillStyle = lg; ctx.fillRect(p.x - w * .5, p.y - w * 6, w, w * 6);
  ctx.fillStyle = '#2e7a8f';
  ctx.beginPath(); ctx.ellipse(p.x, p.y, w, w * .30, 0, 0, TAU); ctx.fill();
  for (let i = 3; i >= 1; i--) {
    ctx.strokeStyle = i % 2 ? '#bdf0ff' : '#ffd27a';
    ctx.lineWidth = Math.max(1.5, w * .05);
    ctx.beginPath(); ctx.ellipse(p.x, p.y, w * i / 3 * (1 + .04 * Math.sin(elapsed * 5)), w * .30 * i / 3, 0, 0, TAU); ctx.stroke();
  }
  ctx.fillStyle = '#fff';
  ctx.font = 'bold ' + Math.max(10, w * .5) + 'px system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.fillText('✉', p.x, p.y + w * .18);
  ctx.restore();
}
function drawRock(r) {
  const p = project(r.x, r.y, r.z);
  if (!p || p.dz > 1300) return;
  const s = r.s * p.s;
  ctx.fillStyle = r.hit ? 'rgba(90,80,100,.55)' : '#5d4f73';
  ctx.beginPath();
  for (let i = 0; i < 7; i++) {
    const a = i / 7 * TAU, rad = s * (0.72 + 0.38 * Math.abs(Math.sin(r.seed + i * 2.7)));
    const x = p.x + Math.cos(a) * rad, y = p.y + Math.sin(a) * rad * 0.82;
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  }
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,.22)';
  ctx.beginPath(); ctx.ellipse(p.x - s * .3, p.y - s * .38, s * .42, s * .2, -0.5, 0, TAU); ctx.fill();
  ctx.fillStyle = '#4d9e63';
  ctx.beginPath(); ctx.ellipse(p.x, p.y - s * .62, s * .55, s * .16, 0, 0, TAU); ctx.fill();
}
function drawThermal(t) {
  const p = project(t.x, 30, t.z);
  if (!p || p.dz > 1100) return;
  ctx.save();
  for (let i = 0; i < 14; i++) {
    const ph = (elapsed * 0.55 + i / 14) % 1;
    const y = p.y - ph * H * 0.52 * (p.s * 0.09 + 0.35);
    const x = p.x + Math.sin(ph * TAU * 2 + i) * t.r * p.s * (1 - ph * .5);
    ctx.fillStyle = 'rgba(255,244,200,' + (0.75 * (1 - ph)) + ')';
    ctx.beginPath(); ctx.arc(x, y, Math.max(1.4, 4.4 * p.s * .12 * (1 - ph * .6)), 0, TAU); ctx.fill();
  }
  ctx.restore();
}
function drawWorld() {
  drawSky(); drawCloudSea();
  const sorted = [];
  for (const isl of isles) sorted.push({ z: isl.z, f: () => drawIsle(isl) });
  for (const r of rocks) sorted.push({ z: r.z, f: () => drawRock(r) });
  for (const t of thermals) sorted.push({ z: t.z, f: () => drawThermal(t) });
  objectives.forEach((o, i) => {
    if (o.done || i < objIdx) return;
    if (o.kind === 'gate') sorted.push({ z: o.z, f: () => drawGate(o, i === objIdx) });
    else if (o.kind === 'drop') sorted.push({ z: o.z, f: () => drawPad(o, i === objIdx) });
  });
  sorted.sort((a, b) => b.z - a.z);
  for (const s of sorted) if (s.z - P.dist > -60) s.f();
  // clouds between camera and world, then birds
  for (const c of clouds) {
    const cz = P.dist + ((c.z - P.dist) % 900 + 900) % 900;
    const p = project(c.x, c.y, cz);
    if (!p || p.dz < 95) continue;
    const w = Math.min(330, c.s * p.s);
    ctx.fillStyle = 'rgba(255,252,248,' + c.a * clamp(p.dz / 220, 0, 1) + ')';
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.ellipse(p.x + (i - 1.5) * w * .42, p.y + Math.sin(i * 2.4) * w * .07, w * (0.5 - i * .05), w * .20, 0, 0, TAU);
      ctx.fill();
    }
  }
  ctx.strokeStyle = 'rgba(40,44,70,.85)'; ctx.lineWidth = 2;
  for (const b of birds) {
    const p = project(b.x, b.y, b.z);
    if (!p) continue;
    const w = Math.max(3, 2.6 * p.s), flap = Math.sin(b.ph) * w * .55;
    ctx.beginPath();
    ctx.moveTo(p.x - w, p.y - flap); ctx.quadraticCurveTo(p.x - w * .3, p.y + w * .25, p.x, p.y);
    ctx.quadraticCurveTo(p.x + w * .3, p.y + w * .25, p.x + w, p.y - flap); ctx.stroke();
  }
  // parcels falling
  for (const pc of parcels) {
    const p = project(pc.x, pc.y, pc.z);
    if (!p) continue;
    const s = Math.max(4, 2.4 * p.s);
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(Math.sin(pc.spin) * .5);
    ctx.fillStyle = '#ffe9a8'; ctx.strokeStyle = '#a86a1e'; ctx.lineWidth = 1.6;
    ctx.fillRect(-s, -s * .7, s * 2, s * 1.4); ctx.strokeRect(-s, -s * .7, s * 2, s * 1.4);
    ctx.beginPath(); ctx.moveTo(-s, -s * .7); ctx.lineTo(s, s * .7); ctx.moveTo(s, -s * .7); ctx.lineTo(-s, s * .7); ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = 'rgba(255,233,168,.55)'; ctx.setLineDash([4, 6]);
    ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x, p.y + s * 5); ctx.stroke(); ctx.setLineDash([]);
  }
  // particles
  for (const p of particles) {
    const pr = p.rel ? project(p.x, p.y, P.dist + 10 + p.z) : project(p.x, p.y, p.z);
    if (!pr) continue;
    ctx.globalAlpha = clamp(1 - p.t / p.life, 0, 1);
    ctx.fillStyle = p.col;
    ctx.beginPath(); ctx.arc(pr.x, pr.y, Math.max(1, p.s * pr.s * .22), 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;
  drawPlane();
  // speed streaks at boost / dive
  if (P.speed > 74 && state === 'play') {
    ctx.strokeStyle = 'rgba(255,255,255,.4)'; ctx.lineWidth = 2;
    for (let i = 0; i < 14; i++) {
      const a = i / 14 * TAU + elapsed * .7, r0 = H * .34, r1 = r0 + (P.speed - 70) * 2.2;
      ctx.beginPath();
      ctx.moveTo(W / 2 + Math.cos(a) * r0 * 1.5, H / 2 + Math.sin(a) * r0);
      ctx.lineTo(W / 2 + Math.cos(a) * r1 * 1.5, H / 2 + Math.sin(a) * r1);
      ctx.stroke();
    }
  }
  if (flash > 0) { ctx.globalAlpha = clamp(flash, 0, .45); ctx.fillStyle = flashCol; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1; }
}
function panel(title, lines, foot, col) {
  ctx.fillStyle = 'rgba(10,14,30,.52)'; ctx.fillRect(0, 0, W, H);
  const pw = Math.min(760, W - 60), ph = 128 + lines.length * 34, x = W / 2 - pw / 2, y = H / 2 - ph / 2 - 30;
  ctx.fillStyle = 'rgba(16,22,44,.92)'; roundRect(x, y, pw, ph, 22); ctx.fill();
  ctx.strokeStyle = col || '#ffd27a'; ctx.lineWidth = 2.4; roundRect(x, y, pw, ph, 22); ctx.stroke();
  ctx.textAlign = 'center';
  ctx.fillStyle = col || '#ffe2a0';
  ctx.font = 'bold ' + Math.round(clamp(W * .045, 30, 54)) + 'px system-ui';
  ctx.fillText(title, W / 2, y + 66);
  ctx.fillStyle = '#fff'; ctx.font = '600 ' + Math.round(clamp(W * .016, 14, 20)) + 'px system-ui';
  lines.forEach((l, i) => ctx.fillText(l, W / 2, y + 112 + i * 34));
  if (foot) {
    const pulse = .72 + .28 * Math.sin(performance.now() / 280);
    ctx.globalAlpha = pulse; ctx.fillStyle = '#ffd27a';
    ctx.font = 'bold ' + Math.round(clamp(W * .018, 15, 22)) + 'px system-ui';
    ctx.fillText(foot, W / 2, y + ph + 44); ctx.globalAlpha = 1;
  }
}
function drawScreens() {
  if (state === 'menu') {
    panel('✉  STORMPOST', [
      'Mail run through the living sky',
      'Thread gold gates ◎ · drop daylight parcels ✉ on glowing pads',
      'Dive to gain speed · climb bleeds it · thermals ♨ give it back',
      'Five routes. Rising wind. The storm eats the sky behind you.',
      '',
      'Mouse / ←→↑↓ steer · W/S throttle · SHIFT boost · SPACE drop',
      'P pause · R restart · M mute',
    ], 'CLICK or press ENTER to take off');
  } else if (state === 'pause') {
    panel('PAUSED', ['The storm waits for no one… except now.', 'Score ' + (totalScore + score) + ' · Mission ' + (mission + 1) + ' · ' + MISSIONS[mission].name], 'P / CLICK to resume · R restart mission', '#9fe8ff');
  } else if (state === 'missionclear') {
    panel('MISSION ' + (mission + 1) + ' COMPLETE!', [
      MISSIONS[mission].name + ' delivered before the storm.',
      'Gates ◎ ' + gatesHit + '/' + MISSIONS[mission].gates + '   ·   Parcels ✉ ' + delivered + '/' + MISSIONS[mission].drops + '   ·   Best combo ×' + bestCombo,
      'Mission score ' + score + '   ·   Total ' + (totalScore + score),
      mission + 1 < MISSIONS.length ? 'Next: ' + MISSIONS[mission + 1].name + ' — wind ' + Math.round(MISSIONS[mission + 1].wind * 100) + '%' : 'That was the last route!',
    ], mission + 1 < MISSIONS.length ? 'ENTER / CLICK for the next route' : 'ENTER to finish', '#7ad9a8');
  } else if (state === 'win') {
    panel('🏆 ALL ROUTES DELIVERED!', [
      'Every isle has its daylight. The storm breaks behind you.',
      'Final score ' + (totalScore + score) + '   ·   Best combo ×' + bestCombo,
      'Rating: ' + ((totalScore + score) > 9000 ? '★★★ Stormpost Legend' : (totalScore + score) > 6000 ? '★★ Sky Courier' : '★ Mail Glider'),
    ], 'ENTER / CLICK to fly again', '#ffd27a');
  } else if (state === 'lose') {
    panel('⛈ ROUTE LOST', [
      msg || 'The storm took the route.',
      'Reached mission ' + (mission + 1) + ' · ' + MISSIONS[mission].name,
      'Score ' + (totalScore + score) + '   ·   Best combo ×' + bestCombo,
      'Tip: dive for energy, ride ♨ thermals, drop when the reticle turns green.',
    ], 'ENTER / CLICK to fly again', '#ff8a6b');
  }
}
let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  let dt = Math.min(0.05, (now - last) / 1000); last = now;
  if (params.get('shot')) dt = 0; // staged screenshot: hold the composed frame
  if (state === 'menu') { elapsed += dt; P.dist += dt * 16; P.y = 46 + Math.sin(elapsed * .8) * 5; P.bank = Math.sin(elapsed * .5) * .35; }
  update(dt);
  ctx.save();
  if (shake > 0) ctx.translate(rr(-1, 1) * shake * 9, rr(-1, 1) * shake * 7);
  drawWorld();
  ctx.restore();
  if (state === 'play' || state === 'pause' || state === 'missionclear') drawHUD();
  drawScreens();
}
// ---------- boot + screenshot staging ----------
buildMission(0);
const shot = params.get('shot');
if (shot === 'play') {
  state = 'play'; elapsed = 6; timeLeft = 58;
  P.dist = 150; P.x = objectives[0].x * .55; P.y = objectives[0].y + 4; P.speed = 63; P.throttle = .72; P.bank = -.3;
  score = 450; combo = 2; gatesHit = 1;
  say('GATE THREADED  +345', 'Combo ×2', 99);
} else if (shot === 'end') {
  mission = 4; buildMission(4); state = 'win'; totalScore = 8450; score = 0; bestCombo = 6;
  P.dist = 420; P.y = 52;
} else if (shot === 'start') {
  state = 'menu'; P.dist = 90;
}
requestAnimationFrame(frame);

