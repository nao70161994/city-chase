// Game screen: one human against bots. Rendering only shows what observe() allows.

import { newGame, legalActions, apply, observe, sideToMove, roundLimit } from '../engine/game.js';
import { generateMap } from '../mapgen/generate.js';
import { createRng, deriveSeed } from '../engine/rng.js';
import { BOTS } from '../bots/bots.js';
import { setupOnline } from './online.js';

const SCALE = 1000;
const MAP_W = (4 / 3) * SCALE;
const MAP_H = SCALE;
const BOT_DELAY_MS = 450;
const SVG_NS = 'http://www.w3.org/2000/svg';
const DETECTIVE_COLORS = ['#2563eb', '#0d9488', '#ea580c', '#9333ea', '#be123c'];
const TICKET_NAMES = { taxi: 'タクシー', bus: 'バス', metro: '地下鉄', black: 'ブラック' };
const TICKET_SHORT = { taxi: 'T', bus: 'B', metro: 'M', black: '黒' };
// CPU strength: which bot plays each side.
const LEVELS = {
  easy: { fugitive: 'evade', detectives: 'chase' },
  normal: { fugitive: 'hide', detectives: 'hunt' },
  hard: { fugitive: 'search', detectives: 'ambush' },
};
const END_TEXT = {
  captured: '逃走者が捕まりました',
  fugitiveStuck: '逃走者が動けなくなりました',
  detectivesStuck: '刑事が全員動けなくなりました',
  survived: '逃走者が最終ラウンドまで逃げ切りました',
};

const $ = (id) => document.getElementById(id);
const svg = $('map');
const layers = { edges: $('edges'), stations: $('stations'), marks: $('marks') };
const panel = $('panel');

const game = {
  state: null,
  role: 'fugitive',
  level: 'hard',
  seed: 0,
  botRng: null,
  selected: 0, // detective being moved by the human
  pending: null, // { to, tickets } waiting for a ticket choice
  useDouble: false,
  busy: false,
  timer: 0,
  online: false, // true while the state comes from a server
  disconnected: false,
  spectator: false,
  notice: '', // last error from the server
};

const viewBox = { x: 0, y: 0, w: MAP_W, h: MAP_H };

function svgEl(name, attrs, parent) {
  const node = document.createElementNS(SVG_NS, name);
  for (const key in attrs) node.setAttribute(key, attrs[key]);
  if (parent) parent.appendChild(node);
  return node;
}

const px = (node) => ({ x: node.x * SCALE, y: node.y * SCALE });

// ---------------------------------------------------------------- game flow

function startGame({ role, nodes, seed, level }) {
  const map = generateMap(seed, { nodeCount: nodes });
  const state = newGame(map, {}, deriveSeed(seed, 7));
  clearTimeout(game.timer);
  game.role = role;
  game.level = LEVELS[level] ? level : 'hard';
  game.seed = seed;
  game.state = state;
  game.botRng = createRng(deriveSeed(seed, 8));
  game.pending = null;
  game.useDouble = false;
  game.busy = false;
  game.online = false;
  game.disconnected = false;
  game.spectator = false;
  game.notice = '';
  drawMap(map);
  fitView();
  advance();
  if (role === 'fugitive') focusOn(game.state.fugitive.pos);
}

/** A state arrived from the server. `fresh` marks the first state of a new game. */
function onlineState(state, side, fresh) {
  clearTimeout(game.timer);
  game.online = true;
  game.disconnected = false;
  game.spectator = side === null;
  game.role = side === 'fugitive' ? 'fugitive' : 'detectives';
  game.state = state;
  game.notice = '';
  if (fresh) {
    game.pending = null;
    game.useDouble = false;
    drawMap(state.map);
    fitView();
  }
  if (sideToMove(state) !== game.role) game.pending = null;
  advance();
  if (fresh && side === 'fugitive') focusOn(state.fugitive.pos);
}

function humanToMove() {
  return !game.disconnected && game.state.phase !== 'over' &&
    sideToMove(game.state) === game.role && !game.busy && !game.spectator;
}

/** Called after every state change: redraw, then let the bot move if it is its turn. */
function advance() {
  const state = game.state;
  const side = sideToMove(state);
  if (side === 'detectives' && game.role === 'detectives') {
    const movable = legalActions(state).map((a) => a.index);
    if (!movable.includes(game.selected)) game.selected = movable[0];
  }
  game.busy = side !== null && side !== game.role;
  render();
  if (!game.busy || game.online) return; // online: the other side is a remote player
  game.timer = setTimeout(() => {
    const bot = BOTS[LEVELS[game.level][side]];
    const action = bot(observe(state, side), legalActions(state), game.botRng);
    game.state = apply(state, action);
    advance();
  }, BOT_DELAY_MS);
}

/** Destinations the human can pick now: Map<station, ticket[]>. */
function currentTargets() {
  const targets = new Map();
  if (!humanToMove()) return targets;
  const state = game.state;
  let actions = legalActions(state).filter((a) => !a.double);
  if (game.role === 'detectives') {
    actions = actions.filter((a) => a.index === game.selected);
  } else {
    // Hide moves onto a detective (instant capture) unless nothing else is left.
    const occupied = new Set(state.detectives.map((d) => d.pos));
    const safe = actions.filter((a) => !occupied.has(a.to));
    if (safe.length) actions = safe;
  }
  for (const a of actions) {
    if (!targets.has(a.to)) targets.set(a.to, []);
    targets.get(a.to).push(a.ticket);
  }
  return targets;
}

function commit(to, ticket) {
  const state = game.state;
  const action =
    game.role === 'fugitive'
      ? { by: 'fugitive', to, ticket, ...(game.useDouble && state.phase === 'fugitive' ? { double: true } : {}) }
      : { by: 'detective', index: game.selected, to, ticket };
  game.pending = null;
  game.useDouble = false;
  if (game.online) {
    // The server applies the move and sends the new state back.
    game.busy = true;
    online.sendAction(action);
    render();
    return;
  }
  game.state = apply(state, action);
  advance();
}

function onStationTap(id) {
  if (!humanToMove()) return;
  const state = game.state;
  if (game.role === 'detectives') {
    const index = state.detectives.findIndex((d) => d.pos === id);
    if (index >= 0) {
      if (legalActions(state).some((a) => a.index === index)) {
        game.selected = index;
        game.pending = null;
        render();
      }
      return;
    }
  }
  const tickets = currentTargets().get(id);
  if (!tickets) {
    game.pending = null;
    render();
    return;
  }
  if (tickets.length === 1) {
    commit(id, tickets[0]);
  } else {
    game.pending = { to: id, tickets };
    render();
  }
}

// ---------------------------------------------------------------- drawing

function drawMap(map) {
  for (const layer of Object.values(layers)) layer.replaceChildren();
  // Wide lines first so the thin taxi lines stay visible on top.
  for (const mode of ['metro', 'bus', 'taxi']) {
    for (const e of map.edges) {
      if (e.mode !== mode) continue;
      const a = px(map.nodes[e.a]);
      const b = px(map.nodes[e.b]);
      svgEl('line', { class: `edge ${mode}`, x1: a.x, y1: a.y, x2: b.x, y2: b.y }, layers.edges);
    }
  }
  const bus = new Set(map.busStops);
  const metro = new Set(map.metroStops);
  for (const node of map.nodes) {
    const p = px(node);
    const kind = metro.has(node.id) ? 'metro' : bus.has(node.id) ? 'bus' : 'taxi';
    const g = svgEl('g', { class: `station ${kind}`, transform: `translate(${p.x} ${p.y})` }, layers.stations);
    svgEl('circle', { r: 11 }, g);
    svgEl('text', {}, g).textContent = String(node.id + 1);
  }
}

function drawPawn(node, label, color, extraClass = '') {
  const p = px(node);
  const g = svgEl('g', { class: `pawn ${extraClass}`, transform: `translate(${p.x} ${p.y})` }, layers.marks);
  svgEl('circle', { r: 14, fill: color }, g);
  svgEl('text', {}, g).textContent = label;
}

function render() {
  const state = game.state;
  const view = observe(state, game.role);
  const nodes = state.map.nodes;
  const over = state.phase === 'over';
  layers.marks.replaceChildren();

  // After the game, show the whole route of the fugitive.
  if (over) {
    const route = view.fugitive.log.map((e) => px(nodes[e.to]));
    if (route.length > 1) {
      svgEl('polyline', { class: 'trail', points: route.map((p) => `${p.x},${p.y}`).join(' ') }, layers.marks);
    }
  }

  // Where the fugitive could be (public information).
  if (game.role === 'detectives' && !over) {
    for (const id of view.belief) {
      const p = px(nodes[id]);
      svgEl('circle', { class: 'belief', cx: p.x, cy: p.y, r: 19 }, layers.marks);
    }
  }

  const targets = currentTargets();
  const occupied = new Set(state.detectives.map((d) => d.pos));
  for (const id of targets.keys()) {
    const p = px(nodes[id]);
    let cls = 'target';
    if (game.role === 'fugitive' && occupied.has(id)) cls += ' danger';
    if (game.pending && game.pending.to === id) cls += ' chosen';
    svgEl('circle', { class: cls, cx: p.x, cy: p.y, r: 18 }, layers.marks);
  }

  const movable = new Set(humanToMove() && game.role === 'detectives' ? legalActions(state).map((a) => a.index) : []);
  view.detectives.forEach((d, i) => {
    let cls = '';
    if (game.role === 'detectives' && humanToMove()) {
      if (i === game.selected) cls = 'selected';
      else if (!movable.has(i)) cls = 'done';
    }
    drawPawn(nodes[d.pos], String(i + 1), DETECTIVE_COLORS[i % DETECTIVE_COLORS.length], cls);
  });

  if (view.fugitive.pos !== null) {
    drawPawn(nodes[view.fugitive.pos], 'X', '#111827');
  } else {
    const seen = [...view.fugitive.log].reverse().find((e) => e.revealed);
    if (seen) drawPawn(nodes[seen.to], 'X', '#111827', 'ghost');
  }

  $('round').textContent = `ラウンド ${state.round}/${roundLimit(state.config)}`;
  renderPanel(view);
}

function chip(kind, text, extra = '') {
  return `<span class="chip ${kind} ${extra}">${text}</span>`;
}

function statusLine(state) {
  if (game.disconnected) return '<div class="status">オンライン対戦の接続が切れています</div>';
  if (state.phase === 'over') {
    const won = (state.winner === 'fugitive') === (game.role === 'fugitive');
    const who = state.winner === 'fugitive' ? '逃走者の勝ち' : '刑事の勝ち';
    return `<div class="status ${won ? 'win' : 'lose'}">${who}。${END_TEXT[state.endReason]}。</div>`;
  }
  if (game.spectator) return '<div class="status">観戦中</div>';
  if (game.busy) return '<div class="status">相手が動いています…</div>';
  if (game.role === 'fugitive') {
    const second = state.phase === 'fugitiveSecond' ? '(ダブルムーブの2回目)' : '';
    return `<div class="status">あなたの番${second}: 移動先の駅をタップ</div>`;
  }
  return `<div class="status">刑事 ${game.selected + 1} の移動先をタップ(刑事をタップで切り替え)</div>`;
}

function renderPanel(view) {
  const state = game.state;
  const f = view.fugitive;
  const parts = [statusLine(state)];
  if (game.notice) parts.push(`<div class="notice">${game.notice}</div>`);

  if (game.pending) {
    const buttons = game.pending.tickets
      .map((t) => `<button type="button" class="ticket ${t}" data-ticket="${t}">${TICKET_NAMES[t]}</button>`)
      .join('');
    parts.push(
      `<div class="group"><span class="label">駅 ${game.pending.to + 1} へ</span>${buttons}` +
        '<button type="button" data-cancel="1">やめる</button></div>',
    );
  }

  if (state.phase === 'over') {
    parts.push(
      game.online
        ? '<div class="group"><button type="button" class="primary" data-again="1">待合室へ</button></div>'
        : '<div class="group"><button type="button" class="primary" data-again="1">もう一度</button>' +
            `<span class="label">シード ${game.seed}</span></div>`,
    );
  } else if (game.role === 'fugitive' && humanToMove() && state.phase === 'fugitive' && f.tickets.double > 0) {
    parts.push(
      `<div class="group"><button type="button" data-double="1" class="${game.useDouble ? 'on' : ''}">` +
        `ダブルムーブ: ${game.useDouble ? '使う' : '使わない'}</button></div>`,
    );
  }

  const ticketChips = ['taxi', 'bus', 'metro', 'black']
    .map((t) => chip(t, `${TICKET_SHORT[t]} ${f.tickets[t]}`, f.tickets[t] ? '' : 'zero'))
    .join('');
  parts.push(
    `<div class="group"><span class="label">逃走者</span>${ticketChips}` +
      chip('double', `×2 ${f.tickets.double}`, f.tickets.double ? '' : 'zero') +
      '</div>',
  );

  // Travel log: one slot per possible move, reveal slots outlined.
  const slots = roundLimit(state.config) + state.config.doubleMoves;
  const reveal = new Set(state.config.revealMoves);
  let log = '';
  for (let i = 0; i < slots; i++) {
    const entry = f.log[i];
    const mark = reveal.has(i + 1) ? 'reveal' : '';
    if (!entry) log += chip('empty', String(i + 1), mark);
    else log += chip(entry.ticket, entry.to === null ? TICKET_SHORT[entry.ticket] : String(entry.to + 1), mark);
  }
  parts.push(`<div class="group"><span class="label">移動ログ</span>${log}</div>`);

  const rows = view.detectives
    .map((d, i) => {
      const sel = game.role === 'detectives' && humanToMove() && i === game.selected ? 'sel' : '';
      const color = DETECTIVE_COLORS[i % DETECTIVE_COLORS.length];
      return (
        `<tr class="${sel}"><td><span class="dot" style="background:${color}"></span>刑事 ${i + 1}</td>` +
        `<td>駅 ${d.pos + 1}</td>` +
        `<td>${chip('taxi', `T ${d.tickets.taxi}`, d.tickets.taxi ? '' : 'zero')}</td>` +
        `<td>${chip('bus', `B ${d.tickets.bus}`, d.tickets.bus ? '' : 'zero')}</td>` +
        `<td>${chip('metro', `M ${d.tickets.metro}`, d.tickets.metro ? '' : 'zero')}</td></tr>`
      );
    })
    .join('');
  parts.push(`<table class="team">${rows}</table>`);

  panel.innerHTML = parts.join('');
}

panel.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.ticket && game.pending && humanToMove()) commit(game.pending.to, button.dataset.ticket);
  else if (button.dataset.cancel) {
    game.pending = null;
    render();
  } else if (button.dataset.double) {
    game.useDouble = !game.useDouble;
    render();
  } else if (button.dataset.again) openSetup();
});

// ---------------------------------------------------------------- pan and zoom

function applyViewBox() {
  svg.setAttribute('viewBox', `${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`);
}

function fitView() {
  const margin = 40;
  Object.assign(viewBox, { x: -margin, y: -margin, w: MAP_W + margin * 2, h: MAP_H + margin * 2 });
  applyViewBox();
}

function focusOn(id) {
  const p = px(game.state.map.nodes[id]);
  const rect = svg.getBoundingClientRect();
  const w = Math.min(MAP_W, 520);
  const h = w * (rect.height / Math.max(rect.width, 1));
  Object.assign(viewBox, { x: p.x - w / 2, y: p.y - h / 2, w, h });
  applyViewBox();
}

function toMapPoint(clientX, clientY) {
  // Computed by hand (viewBox fitted with "xMidYMid meet"); getScreenCTM is
  // unreliable when the page itself is zoomed.
  const rect = svg.getBoundingClientRect();
  const scale = Math.min(rect.width / viewBox.w, rect.height / viewBox.h) || 1;
  const left = rect.left + (rect.width - viewBox.w * scale) / 2;
  const top = rect.top + (rect.height - viewBox.h * scale) / 2;
  return { x: viewBox.x + (clientX - left) / scale, y: viewBox.y + (clientY - top) / scale };
}

function zoomAt(clientX, clientY, factor) {
  const p = toMapPoint(clientX, clientY);
  const w = Math.min(Math.max(viewBox.w * factor, 180), MAP_W * 2.5);
  const k = w / viewBox.w;
  viewBox.x = p.x - (p.x - viewBox.x) * k;
  viewBox.y = p.y - (p.y - viewBox.y) * k;
  viewBox.w = w;
  viewBox.h *= k;
  applyViewBox();
}

const pointers = new Map();
let dragged = false;
let pinchDistance = 0;

svg.addEventListener('pointerdown', (event) => {
  try {
    svg.setPointerCapture(event.pointerId);
  } catch {
    // Not an active pointer (for example a scripted event); capture is optional.
  }
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (pointers.size === 1) dragged = false;
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
    dragged = true;
  }
});

svg.addEventListener('pointermove', (event) => {
  const prev = pointers.get(event.pointerId);
  if (!prev) return;
  const now = { x: event.clientX, y: event.clientY };
  if (pointers.size === 1) {
    const dx = now.x - prev.x;
    const dy = now.y - prev.y;
    if (!dragged && Math.hypot(dx, dy) < 6) return; // still a tap
    dragged = true;
    const before = toMapPoint(prev.x, prev.y);
    const after = toMapPoint(now.x, now.y);
    viewBox.x -= after.x - before.x;
    viewBox.y -= after.y - before.y;
    applyViewBox();
  } else if (pointers.size === 2) {
    pointers.set(event.pointerId, now);
    const [a, b] = [...pointers.values()];
    const distance = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchDistance > 0 && distance > 0) zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, pinchDistance / distance);
    pinchDistance = distance;
    return;
  }
  pointers.set(event.pointerId, now);
});

function endPointer(event) {
  const wasTap = pointers.size === 1 && !dragged && event.type === 'pointerup';
  pointers.delete(event.pointerId);
  if (!wasTap || !game.state) return;
  // Pick the nearest station within a finger-sized radius.
  const p = toMapPoint(event.clientX, event.clientY);
  let best = -1;
  let bestDistance = 26;
  for (const node of game.state.map.nodes) {
    const d = Math.hypot(node.x * SCALE - p.x, node.y * SCALE - p.y);
    if (d < bestDistance) {
      bestDistance = d;
      best = node.id;
    }
  }
  if (best >= 0) onStationTap(best);
}
svg.addEventListener('pointerup', endPointer);
svg.addEventListener('pointercancel', endPointer);

svg.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    zoomAt(event.clientX, event.clientY, event.deltaY > 0 ? 1.15 : 1 / 1.15);
  },
  { passive: false },
);

// ---------------------------------------------------------------- setup

const setup = $('setup');
const form = $('setup-form');
const cpuNote = $('cpu-note');

const online = setupOnline({
  onGame: onlineState,
  onNotice: (text) => {
    if (!game.online || !game.state) return;
    game.notice = text;
    game.busy = sideToMove(game.state) !== game.role; // a rejected move: let the player try again
    render();
  },
  onLeave: () => {
    if (!game.online) return;
    game.disconnected = true;
    game.pending = null;
    game.useDouble = false;
    online.showLobby();
    render();
  },
});

function openSetup() {
  // A fresh seed for each new game; picking a seed is not game logic.
  form.elements.seed.value = String(Math.floor(Math.random() * 1000000));
  if (online.active() || game.disconnected) online.showLobby();
  setup.hidden = false;
}

function launchCpu({ role, nodes, seed, level }) {
  cpuNote.hidden = true;
  try {
    startGame({ role, nodes, seed, level });
  } catch {
    setup.hidden = false;
    online.showTab('cpu');
    cpuNote.textContent = '対局を開始できませんでした。設定を変更してもう一度お試しください。';
    cpuNote.hidden = false;
    return;
  }
  if (online.active()) online.leave();
  setup.hidden = true;
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const data = new FormData(form);
  launchCpu({
    role: data.get('role'),
    nodes: Number(data.get('nodes')),
    seed: Number(data.get('seed')) || 0,
    level: data.get('level'),
  });
});

$('menu').addEventListener('click', openSetup);
$('fit').addEventListener('click', fitView);
$('focus').addEventListener('click', () => {
  if (!game.state) return;
  const view = observe(game.state, game.role);
  if (game.role === 'fugitive') focusOn(view.fugitive.pos);
  else focusOn(view.detectives[game.selected].pos);
});

// Start directly from the URL: ?role=detectives&nodes=120&seed=42
const query = new URLSearchParams(location.search);
if (query.has('seed')) {
  const nodes = Number(query.get('nodes'));
  const supported = [...form.elements.nodes.options].some((option) => Number(option.value) === nodes);
  launchCpu({
    role: query.get('role') === 'detectives' ? 'detectives' : 'fugitive',
    nodes: supported ? nodes : Number(form.elements.nodes.value),
    seed: Number(query.get('seed')) || 0,
    level: query.get('level') || 'hard',
  });
} else {
  fitView();
  openSetup();
}

// Offline support. Fails quietly where service workers are unavailable.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// For debugging from the console.
window.cityChase = game;
