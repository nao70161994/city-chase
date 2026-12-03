// Turns a game view into numbers for machine learning. See docs/ai.md.
// Everything here reads only what the given side may see.

import { getGraph, distances, MODES } from '../engine/graph.js';
import { roundLimit } from '../engine/game.js';

export const TICKETS = ['taxi', 'bus', 'metro', 'black'];
export const NODE_FEATURES = 12;
export const GLOBAL_FEATURES = 14;

const PHASES = { fugitive: 0, fugitiveSecond: 1, detectives: 2, over: 3 };
const clip = (v) => Math.min(1, Math.max(0, v));
const round4 = (v) => Math.round(v * 10000) / 10000;

function lastRevealed(view) {
  const log = view.fugitive.log;
  for (let i = log.length - 1; i >= 0; i--) if (log[i].revealed) return log[i].to;
  return -1;
}

/** Edge list for the map: [a, b, kind] with kind 0 = taxi, 1 = bus, 2 = metro. */
export function edgeList(map) {
  return map.edges.map((e) => [e.a, e.b, MODES.indexOf(e.mode)]);
}

/** Legal actions as small arrays (docs/ai.md 6.2, key `la`). */
export function encodeActions(actions) {
  return actions.map((a) =>
    a.by === 'fugitive'
      ? [a.to, TICKETS.indexOf(a.ticket), a.double ? 1 : 0]
      : [a.index, a.to, TICKETS.indexOf(a.ticket)],
  );
}

/**
 * The minimum needed to rebuild the features later (docs/ai.md 6.2).
 * @param {object} view  observe(state, side)
 * @param {'fugitive'|'detectives'} side
 */
export function rawRecord(view, side) {
  const f = view.fugitive;
  return {
    s: side === 'fugitive' ? 'f' : 'd',
    r: view.round,
    p: PHASES[view.phase],
    fp: f.pos === null ? -1 : f.pos,
    ft: [f.tickets.taxi, f.tickets.bus, f.tickets.metro, f.tickets.black, f.tickets.double],
    n: f.log.length,
    lr: lastRevealed(view),
    dp: view.detectives.map((d) => d.pos),
    dt: view.detectives.map((d) => [d.tickets.taxi, d.tickets.bus, d.tickets.metro]),
    mv: view.detectives.map((d) => (d.movedThisRound ? 1 : 0)),
    b: view.belief.slice(),
  };
}

/** Short text that identifies a full state; used to compare engines. */
export function digest(state) {
  const f = state.fugitive;
  return [
    state.round,
    PHASES[state.phase],
    f.pos,
    [f.tickets.taxi, f.tickets.bus, f.tickets.metro, f.tickets.black, f.tickets.double].join('.'),
    state.detectives.map((d) => `${d.pos}:${d.tickets.taxi}.${d.tickets.bus}.${d.tickets.metro}:${d.movedThisRound ? 1 : 0}`).join(','),
    state.belief.join('.'),
    state.winner || '-',
    state.endReason || '-',
    f.log.map(({ ticket, to, revealed }) => `${ticket}:${to}:${revealed ? 1 : 0}`).join(','),
  ].join('|');
}

/**
 * Full feature arrays (docs/ai.md 4).
 * @returns {{x:number[][], g:number[]}}
 */
export function features(view, side) {
  const map = view.map;
  const { adj } = getGraph(map);
  const dist = distances(map);
  const n = map.nodes.length;
  const f = view.fugitive;
  const cfg = view.config;
  const bus = new Set(map.busStops);
  const metro = new Set(map.metroStops);
  const belief = new Set(view.belief);
  const seen = lastRevealed(view);

  const here = new Array(n).fill(0);
  const waiting = new Array(n).fill(0);
  const reach = new Array(n).fill(0);
  for (const d of view.detectives) {
    here[d.pos] = 1;
    if (!d.movedThisRound) waiting[d.pos] = 1;
    const targets = new Set();
    for (const m of MODES) if (d.tickets[m] > 0) for (const to of adj[m][d.pos]) targets.add(to);
    for (const to of targets) reach[to]++;
  }

  const x = [];
  for (let i = 0; i < n; i++) {
    let nearest = 99;
    for (const d of view.detectives) if (dist[d.pos][i] < nearest) nearest = dist[d.pos][i];
    x.push([
      bus.has(i) ? 1 : 0,
      metro.has(i) ? 1 : 0,
      round4(clip(adj.taxi[i].length / 8)),
      round4(clip(adj.bus[i].length / 6)),
      round4(clip(adj.metro[i].length / 4)),
      here[i],
      waiting[i],
      belief.has(i) ? 1 : 0,
      side === 'fugitive' && f.pos === i ? 1 : 0,
      seen === i ? 1 : 0,
      round4(clip(nearest / 8)),
      round4(clip(reach[i] / 3)),
    ]);
  }

  const moves = f.log.length;
  const nextReveal = cfg.revealMoves.find((m) => m > moves);
  const sum = (mode) => view.detectives.reduce((total, d) => total + d.tickets[mode], 0);
  const g = [
    view.round / roundLimit(cfg),
    view.phase === 'fugitiveSecond' ? 1 : 0,
    side === 'fugitive' ? 1 : 0,
    nextReveal === undefined ? 1 : clip((nextReveal - moves) / 6),
    clip(f.tickets.taxi / 10),
    clip(f.tickets.bus / 10),
    clip(f.tickets.metro / 10),
    clip(f.tickets.black / 5),
    clip(f.tickets.double / 2),
    view.belief.length / n,
    clip(sum('taxi') / 50),
    clip(sum('bus') / 40),
    clip(sum('metro') / 20),
    view.detectives.filter((d) => !d.movedThisRound).length / view.detectives.length,
  ].map(round4);

  return { x, g };
}
