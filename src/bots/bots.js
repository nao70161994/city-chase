// Simple bots. A bot is a function (view, actions, rng) => action.
// `view` is what observe() returns for that side; bots never see hidden state.

import { getGraph, distances } from '../engine/graph.js';

/** Picks any legal action. */
export function randomBot(view, actions, rng) {
  return rng.pick(actions);
}

/**
 * Detective baseline: move toward the places where the fugitive could be.
 * Scores each move by the average distance to the belief set, with a bonus
 * for stepping onto a possible location.
 */
export function chaseBot(view, actions, rng) {
  const dist = distances(view.map);
  const belief = view.belief;
  let best = null;
  let bestScore = Infinity;
  for (const a of actions) {
    let sum = 0;
    for (const b of belief) sum += dist[a.to][b];
    let score = sum / belief.length;
    if (belief.includes(a.to)) score -= 3 / belief.length;
    score += rng.next() * 0.01;
    if (score < bestScore) {
      bestScore = score;
      best = a;
    }
  }
  return best;
}

/**
 * Fugitive baseline: keep away from the nearest detective and prefer places
 * with many exits. Uses a black ticket right after a reveal and a double move
 * when a detective is adjacent to the best destination.
 */
export function evadeBot(view, actions, rng) {
  const dist = distances(view.map);
  const { any } = getGraph(view.map);
  const f = view.fugitive;
  const detectives = view.detectives.map((d) => d.pos);
  const occupied = new Set(detectives);
  const last = f.log[f.log.length - 1];
  const wantBlack = !!last && last.revealed;

  const single = actions.filter((a) => !a.double);
  let best = null;
  let bestScore = -Infinity;
  let bestThreat = 0;
  for (const a of single) {
    let threat = Infinity;
    for (const d of detectives) threat = Math.min(threat, dist[d][a.to]);
    const exits = any[a.to].filter((v) => !occupied.has(v)).length;
    let score = Math.min(threat, 4) * 10 + Math.min(exits, 6);
    if (a.ticket === 'black') score += wantBlack ? 2 : -2;
    else score += f.tickets[a.ticket] * 0.05;
    score += rng.next() * 0.01;
    if (score > bestScore) {
      bestScore = score;
      best = a;
      bestThreat = threat;
    }
  }
  if (bestThreat <= 1 && f.tickets.double > 0) {
    const doubled = actions.find((a) => a.double && a.to === best.to && a.ticket === best.ticket);
    if (doubled) return doubled;
  }
  return best;
}

export const BOTS = { random: randomBot, chase: chaseBot, evade: evadeBot };
