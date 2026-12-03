import { getGraph, MODES } from '../engine/graph.js';
import { legalActions } from '../engine/game.js';
import { prepareEscapeScores } from './policy.js';

// Match remaining detectives to distinct possible fugitive stations. Stations
// currently blocked by comrades are excluded, so each matching is executable.
export function roundCoverage(view, actions) {
  const belief = new Set(view.belief);
  const { adj } = getGraph(view.map);
  const reachable = view.detectives.map((d) => {
    if (d.movedThisRound) return [];
    const targets = new Set();
    for (const mode of MODES) {
      if (d.tickets[mode] <= 0) continue;
      for (const to of adj[mode][d.pos]) if (belief.has(to)) targets.add(to);
    }
    return [...targets];
  });
  const positions = new Set(view.detectives.map((d) => d.pos));
  const cached = new Map();
  return actions.map(({ index, to }) => {
    const key = `${index}:${to}`;
    if (cached.has(key)) return cached.get(key);
    const vacated = view.detectives[index].pos;
    const assigned = new Map();
    function assign(detective, visited) {
      for (const target of reachable[detective]) {
        if (target === to || (target !== vacated && positions.has(target)) || visited.has(target)) continue;
        visited.add(target);
        const other = assigned.get(target);
        if (other === undefined || assign(other, visited)) {
          assigned.set(target, detective);
          return true;
        }
      }
      return false;
    }
    reachable.forEach((_, i) => {
      if (i !== index) assign(i, new Set());
    });
    const chance = (assigned.size + Number(belief.has(to))) / Math.max(1, belief.size);
    cached.set(key, chance);
    return chance;
  });
}

// Approximate the public location distribution by following the announced ticket
// sequence from the last reveal (or a uniform prior over start stations).
export function locationWeights(view) {
  const { adj, any, n } = getGraph(view.map);
  const log = view.fugitive.log;
  const reveal = log.findLastIndex((entry) => entry.revealed);
  const starts = reveal >= 0 ? [log[reveal].to] : view.map.starts;
  let mass = new Float64Array(n);
  for (const position of starts) mass[position] = 1 / starts.length;
  for (const { ticket } of log.slice(reveal + 1)) {
    const next = new Float64Array(n);
    const neighbors = ticket === 'black' ? any : adj[ticket];
    for (let from = 0; from < n; from++) {
      if (!mass[from]) continue;
      const count = neighbors[from].length;
      for (const to of neighbors[from]) next[to] += mass[from] / count;
    }
    mass = next;
  }
  const total = view.belief.reduce((sum, pos) => sum + mass[pos], 0);
  return view.belief.map((pos) => total ? .8 * mass[pos] / total + .2 / view.belief.length : 1 / view.belief.length);
}

// Past detective moves eliminate candidates at the time of each sighting or
// search. Track those eliminations before propagating the next public ticket.
export function trackPublicLocations(history, weights, cache) {
  const { map } = history[0];
  const { adj, any, n } = getGraph(map);
  const prior = cache?.get(history);
  let mass = prior?.mass ?? new Float64Array(n);
  if (!prior) for (const position of history[0].belief) mass[position] = 1;
  for (let i = prior?.length ?? 1; i < history.length; i++) {
    const before = history[i - 1];
    const after = history[i];
    if (after.fugitive.log.length > before.fugitive.log.length) {
      const { ticket } = after.fugitive.log.at(-1);
      const blocked = new Set(before.detectives.map((d) => d.pos));
      const neighbors = ticket === 'black' ? any : adj[ticket];
      const next = new Float64Array(n);
      const scoreEscape = weights ? prepareEscapeScores(before, weights) : null;
      before.belief.forEach((from) => {
        if (weights && mass[from]) {
          const imagined = { ...before, fugitive: { ...before.fugitive, pos: from } };
          const actions = legalActions(imagined).filter((action) => !blocked.has(action.to));
          if (!actions.length) return;
          const scores = scoreEscape(actions);
          const max = Math.max(...scores);
          const distribution = scores.map((score) => Math.exp((score - max) / 1.5));
          const total = distribution.reduce((sum, value) => sum + value, 0);
          const twice = before.phase === 'fugitive' && after.phase === 'fugitiveSecond';
          actions.forEach((action, j) => {
            if (action.ticket === ticket && Boolean(action.double) === twice) {
              next[action.to] += mass[from] * (.8 * distribution[j] / total + .2 / actions.length);
            }
          });
          return;
        }
        const exits = neighbors[from].filter((to) => !blocked.has(to));
        for (const to of exits) next[to] += mass[from] / exits.length;
      });
      mass = next;
    }
    const retained = new Float64Array(n);
    const total = after.belief.reduce((sum, pos) => sum + mass[pos], 0);
    for (const pos of after.belief) retained[pos] = total ? mass[pos] / total : 1 / after.belief.length;
    mass = retained;
  }
  cache?.set(history, { length: history.length, mass });
  const belief = history.at(-1).belief;
  return belief.map((position) => history.length === 1 ? 1 / belief.length : .9 * mass[position] + .1 / belief.length);
}
