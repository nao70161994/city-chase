// A linear policy over graph and ticket features, ranked over legal actions.
import { getGraph, distances, MODES } from '../engine/graph.js';

const FUTURE = Object.freeze([2.8, 0.8, 1.2, -5, -1.8, 1, 0.5, -0.5, -0.9, 0.7, 0.4]);
const PURSUIT = Object.freeze([6, 1.8, 2.5, 1.2, 1.2, -0.7, 1.2, 0.4, -0.35, -1.2]);

export const INITIAL_WEIGHTS = Object.freeze({ fugitive: FUTURE, detectives: PURSUIT });

const sum = (values) => values.reduce((total, value) => total + value, 0);

function destinations(adj, position, tickets, allowBlack = false) {
  const result = new Set();
  for (const mode of MODES) {
    if (tickets[mode] > 0 || (allowBlack && tickets.black > 0)) {
      for (const to of adj[mode][position]) result.add(to);
    }
  }
  return result;
}

function prepareEscapeFeatures(view, adj, dist) {
  const detectives = view.detectives;
  const size = view.map.nodes.length;
  const occupied = new Set(detectives.map((d) => d.pos));
  const threats = new Uint8Array(size);
  for (const d of detectives) {
    for (const to of destinations(adj, d.pos, d.tickets)) threats[to]++;
  }
  const gap = new Uint8Array(size).fill(255);
  function distanceFromDetectives(pos) {
    if (gap[pos] === 255) {
      let nearest = 99;
      for (const d of detectives) nearest = Math.min(nearest, dist[d.pos][pos]);
      gap[pos] = nearest;
    }
    return gap[pos];
  }
  const hand = view.fugitive.tickets;
  const moves = view.fugitive.log.length;
  const reveal = view.config.revealMoves.includes(moves + 1);
  const hidden = new Map();
  const featureCache = new Map();

  return ({ to, ticket, double = false }) => {
    const key = `${to}:${ticket}`;
    if (!featureCache.has(key)) {
      if (!hidden.has(ticket)) {
        const modes = ticket === 'black' ? MODES : [ticket];
        const possible = new Set();
        for (const from of view.belief) {
          for (const mode of modes) {
            for (const dest of adj[mode][from]) if (!occupied.has(dest)) possible.add(dest);
          }
        }
        hidden.set(ticket, reveal ? 0 : Math.log2(Math.max(1, possible.size)) / Math.log2(size));
      }
      const remaining = { ...hand, [ticket]: hand[ticket] - 1 };
      const exits = [...destinations(adj, to, remaining, true)].filter((v) => !occupied.has(v));
      const safe = exits.filter((v) => threats[v] === 0);
      const distance = Math.min(1, distanceFromDetectives(to) / 5);
      const nextDistance = safe.reduce((best, v) => Math.max(best, Math.min(1, distanceFromDetectives(v) / 5)), 0);
      featureCache.set(key, { safe, distance, nextDistance, exits: exits.length });
    }
    const { safe, distance, nextDistance, exits } = featureCache.get(key);
    return [
      distance, Math.min(1, exits / 8), hidden.get(ticket), double && exits ? 0 : Math.min(1, threats[to] / 2),
      Number(ticket === 'black'), Number(occupied.has(to)) * -20, Math.min(1, hand[ticket] / 8),
      Number(double), Number(double && threats[to] === 0), double ? nextDistance : 0,
      Math.min(1, safe.length / 8),
    ];
  };
}

function pursuitFeatures(view, actions, adj, dist) {
  const candidates = view.belief;
  const detectives = view.detectives;
  const reachByDetective = detectives.map((d) => destinations(adj, d.pos, d.tickets));
  const teamReach = new Uint8Array(view.map.nodes.length);
  for (const [i, d] of detectives.entries()) {
    if (!d.movedThisRound) for (const target of reachByDetective[i]) teamReach[target]++;
  }
  const scale = Math.max(1, candidates.length);
  const closestOther = detectives.map((_, i) => candidates.map((target) => (
    detectives.reduce((best, d, j) => i === j ? best : Math.min(best, dist[d.pos][target]), 10)
  )));
  const positions = detectives.map((d) => d.pos);
  return actions.map(({ index, to, ticket }) => {
    const d = detectives[index];
    const tickets = { ...d.tickets, [ticket]: d.tickets[ticket] - 1 };
    const reach = destinations(adj, to, tickets);
    let capture = 0;
    let approach = 0;
    let close = 0;
    let controlled = 0;
    let next = 0;
    for (const [j, target] of candidates.entries()) {
      capture += Number(target === to);
      approach += dist[d.pos][target] - dist[to][target];
      const other = closestOther[index][j];
      close += Math.min(dist[d.pos][target], other) - Math.min(dist[to][target], other);
      next += Number(reach.has(target));
      const blocked = target !== d.pos && positions.includes(target);
      const othersReach = teamReach[target] - Number(reachByDetective[index].has(target));
      controlled += Number(target === to || (!blocked && othersReach > 0));
    }
    return [
      capture / scale, approach / scale, close / scale, next / scale, controlled / scale,
      1 - tickets[ticket] / Math.max(1, view.config.detectiveTickets[ticket]),
      Number(reach.size > 0), Math.min(1, reach.size / 8), Number(ticket === 'metro'),
      Number(tickets.taxi === 0),
    ];
  });
}

export function actionFeatures(side, view, actions) {
  const { adj } = getGraph(view.map);
  const dist = distances(view.map);
  return side === 'fugitive'
    ? actions.map(prepareEscapeFeatures(view, adj, dist))
    : pursuitFeatures(view, actions, adj, dist);
}

export function actionScores(side, weights, view, actions) {
  return actionFeatures(side, view, actions).map((row) => sum(row.map((feature, i) => feature * weights[i])));
}

export function prepareEscapeScores(view, weights) {
  const featureRow = prepareEscapeFeatures(view, getGraph(view.map).adj, distances(view.map));
  const scores = new Map();
  return (actions) => actions.map((action) => {
    const key = `${action.to}:${action.ticket}:${Boolean(action.double)}`;
    if (!scores.has(key)) scores.set(key, sum(featureRow(action).map((feature, i) => feature * weights[i])));
    return scores.get(key);
  });
}

export function linearPolicy(side, weights, noise = 1e-7) {
  return (view, actions, rng) => {
    if (actions.length === 1) return actions[0];
    const scores = actionScores(side, weights, view, actions);
    let best = 0;
    let score = -Infinity;
    for (let i = 0; i < scores.length; i++) {
      const value = scores[i] + rng.next() * noise;
      if (value > score) {
        score = value;
        best = i;
      }
    }
    return actions[best];
  };
}
