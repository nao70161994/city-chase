// Simple bots. A bot is a function (view, actions, rng) => action.
// `view` is what observe() returns for that side; bots never see hidden state.

import { getGraph, distances } from '../engine/graph.js';
import { legalActions, apply, sideToMove } from '../engine/game.js';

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

/**
 * Detective bot with one move of lookahead over the belief set.
 * For every place the fugitive could be, it assumes the fugitive then steps to
 * the neighbour farthest from all detectives, and picks the detective move that
 * leaves the least room on average. Also spreads ticket use across the kinds
 * and avoids moves that leave a detective stranded.
 */
export function makeHuntBot(weights = {}) {
  // Measured: the "mean" term (each detective closes in on the belief set) is
  // essential; without it detectives far from every candidate just wander.
  const w = { room: 0.3, gap: 1, mean: 0.5, ticket: 0.15, stranded: 3, ...weights };
  return function huntBot(view, actions, rng) {
    const dist = distances(view.map);
    const { any, adj } = getGraph(view.map);
    const belief = view.belief;
    const positions = view.detectives.map((d) => d.pos);
    const occupied = new Set(positions);
    const initial = view.config.detectiveTickets;
    const distancesWithout = new Map();
    const positionScores = new Map();

    const evaluate = (to, mover) => {
      const from = positions[mover];
      const key = mover * any.length + to;
      if (positionScores.has(key)) return positionScores.get(key);
      if (!distancesWithout.has(mover)) {
        const nearest = new Int16Array(any.length).fill(99);
        for (let i = 0; i < positions.length; i++) {
          if (i === mover) continue;
          const fromDetective = dist[positions[i]];
          for (let j = 0; j < nearest.length; j++) nearest[j] = Math.min(nearest[j], fromDetective[j]);
        }
        distancesWithout.set(mover, nearest);
      }
      const other = distancesWithout.get(mover);
      const fromDestination = dist[to];
      const isOccupied = (node) => node === to || (node !== from && occupied.has(node));
      let room = 0;
      let gap = 0;
      let mean = 0;
      for (const b of belief) {
        mean += fromDestination[b];
        if (isOccupied(b)) continue; // captured there, or ruled out
        if (w.room) {
          let best = 0;
          for (const q of any[b]) {
            if (isOccupied(q)) continue;
            const nearest = Math.min(other[q], fromDestination[q]);
            if (nearest > best) best = nearest;
          }
          room += Math.min(best, 4);
        }
        gap += Math.min(other[b], fromDestination[b]);
      }
      const score = (w.room * room + w.gap * gap + w.mean * mean) / belief.length;
      positionScores.set(key, score);
      return score;
    };

    let best = null;
    let bestScore = Infinity;
    for (const a of actions) {
      let score = evaluate(a.to, a.index);

      const tickets = { ...view.detectives[a.index].tickets };
      tickets[a.ticket]--;
      score += w.ticket * (1 - tickets[a.ticket] / initial[a.ticket]);
      const canLeave = ['taxi', 'bus', 'metro'].some((m) => tickets[m] > 0 && adj[m][a.to].length > 0);
      if (!canLeave) score += w.stranded;

      score += rng.next() * 0.001;
      if (score < bestScore) {
        bestScore = score;
        best = a;
      }
    }
    return best;
  };
}

export const huntBot = makeHuntBot();

/** Size of the belief set after the fugitive moves with the given ticket. */
function beliefAfter(view, ticket, occupied) {
  const { adj } = getGraph(view.map);
  const modes = ticket === 'black' ? ['taxi', 'bus', 'metro'] : [ticket];
  const spread = new Set();
  for (const from of view.belief) for (const m of modes) for (const to of adj[m][from]) spread.add(to);
  for (const pos of occupied) spread.delete(pos);
  return spread.size;
}

/**
 * Fugitive bot that weighs four things for each move: whether a detective can
 * reach the destination next turn, the distance to the nearest detective, the
 * number of safe exits, and how many places the detectives will still have to
 * consider afterwards. Black tickets are spent only when they widen that set
 * enough; a double move is used to get out of immediate danger.
 */
export function hideBot(view, actions, rng) {
  const dist = distances(view.map);
  const { any, adj } = getGraph(view.map);
  const f = view.fugitive;
  const detectives = view.detectives;
  const occupied = new Set(detectives.map((d) => d.pos));
  const revealNext = view.config.revealMoves.includes(f.log.length + 1);

  // How many detectives can step onto each station with the tickets they hold.
  const reach = new Map();
  for (const d of detectives) {
    const seen = new Set();
    for (const m of ['taxi', 'bus', 'metro']) {
      if (d.tickets[m] <= 0) continue;
      for (const to of adj[m][d.pos]) seen.add(to);
    }
    for (const to of seen) reach.set(to, (reach.get(to) || 0) + 1);
  }
  const nearest = (node) => {
    let n = 99;
    for (const d of detectives) if (dist[d.pos][node] < n) n = dist[d.pos][node];
    return n;
  };
  const sizeCache = new Map();
  const beliefSize = (ticket) => {
    if (revealNext) return 1;
    if (!sizeCache.has(ticket)) sizeCache.set(ticket, beliefAfter(view, ticket, occupied));
    return sizeCache.get(ticket);
  };

  let best = null;
  let bestScore = -Infinity;
  let bestDanger = false;
  for (const a of actions) {
    if (a.double) continue;
    let score;
    let danger = false;
    if (occupied.has(a.to)) {
      score = -1e6;
      danger = true;
    } else {
      const hidden = Math.max(1, beliefSize(a.ticket));
      const threats = reach.get(a.to) || 0;
      const gap = nearest(a.to);
      let exits = 0;
      for (const q of any[a.to]) if (!occupied.has(q) && nearest(q) >= 2) exits++;
      score = Math.min(gap, 5) * 6 + Math.min(exits, 5) * 3 + Math.log2(hidden) * 5;
      if (threats > 0) score -= (60 * threats) / Math.sqrt(hidden);
      if (a.ticket === 'black') score -= 6;
      else score += f.tickets[a.ticket] * 0.05;
      danger = (threats > 0 && hidden <= 3) || gap <= 1;
    }
    score += rng.next() * 0.01;
    if (score > bestScore) {
      bestScore = score;
      best = a;
      bestDanger = danger;
    }
  }
  if (bestDanger && f.tickets.double > 0) {
    const doubled = actions.find((a) => a.double && a.to === best.to && a.ticket === best.ticket);
    if (doubled) return doubled;
  }
  return best;
}

/**
 * Fugitive bot that searches: for each promising move it plays several short
 * games ahead (hideBot against chaseBot) and keeps the move that survives most
 * often. The fugitive sees the whole state, so the playouts use the real rules.
 */
export function makeSearchBot(options = {}) {
  const { playouts = 8, horizon = 5, width = 6 } = options;

  // Rank moves with hideBot's judgement by asking it repeatedly.
  const shortlist = (view, actions, rng) => {
    const picked = [];
    let pool = actions.filter((a) => !a.double);
    while (picked.length < width && pool.length) {
      const choice = hideBot(view, pool, rng);
      const base = pool.find((a) => a.to === choice.to && a.ticket === choice.ticket);
      picked.push(base);
      pool = pool.filter((a) => a !== base);
    }
    return picked;
  };

  const playout = (start, rng) => {
    let state = start;
    const lastRound = start.round + horizon;
    while (state.phase !== 'over' && state.round < lastRound) {
      const actions = legalActions(state);
      // chaseBot reads only public fields (map, belief), so the full state is safe to pass.
      const action = sideToMove(state) === 'fugitive' ? hideBot(state, actions, rng) : chaseBot(state, actions, rng);
      state = apply(state, action);
    }
    if (state.winner === 'detectives') return (0.3 * (state.round - start.round)) / horizon;
    return 1;
  };

  return function searchBot(view, actions, rng) {
    const candidates = shortlist(view, actions, rng);
    if (view.phase === 'fugitive' && view.fugitive.tickets.double > 0) {
      // Also consider spending a double move on the two best single moves.
      for (const c of candidates.slice(0, 2)) {
        const doubled = actions.find((a) => a.double && a.to === c.to && a.ticket === c.ticket);
        if (doubled) candidates.push(doubled);
      }
    }
    let best = candidates[0];
    let bestValue = -Infinity;
    candidates.forEach((action, rank) => {
      const after = apply(view, action);
      let value = 0;
      for (let i = 0; i < playouts; i++) value += playout(after, rng);
      value /= playouts;
      value -= rank * 0.004; // prefer hideBot's order on ties
      if (action.ticket === 'black') value -= 0.03; // scarce
      if (action.double) value -= 0.12; // only when it clearly helps
      if (value > bestValue) {
        bestValue = value;
        best = action;
      }
    });
    return best;
  };
}

export const searchBot = makeSearchBot();

/**
 * Detective bot that searches. It does not know where the fugitive is, so it
 * samples positions from the belief set, plays short games ahead from each
 * (hideBot against huntBot), and keeps the move that captures most often.
 */
export function makeAmbushBot(options = {}) {
  const { samples = 8, horizon = 3, width = 5 } = options;

  const shortlist = (view, actions, rng) => {
    const picked = [];
    let pool = actions;
    while (picked.length < width && pool.length) {
      const choice = huntBot(view, pool, rng);
      picked.push(choice);
      pool = pool.filter((a) => a !== choice);
    }
    return picked;
  };

  const playout = (start, rng) => {
    let state = start;
    const lastRound = start.round + horizon;
    while (state.phase !== 'over' && state.round <= lastRound) {
      const actions = legalActions(state);
      const action = sideToMove(state) === 'fugitive' ? hideBot(state, actions, rng) : huntBot(state, actions, rng);
      state = apply(state, action);
    }
    if (state.winner === 'detectives') return 1 - (0.1 * (state.round - start.round)) / horizon;
    return 0;
  };

  return function ambushBot(view, actions, rng) {
    const candidates = shortlist(view, actions, rng);
    if (candidates.length === 1) return candidates[0];
    // The same guesses are used for every candidate so the comparison is fair.
    const guesses = [];
    for (let i = 0; i < samples; i++) guesses.push(rng.pick(view.belief));
    let best = candidates[0];
    let bestValue = -Infinity;
    candidates.forEach((action, rank) => {
      let value = 0;
      for (const pos of guesses) {
        const imagined = { ...view, fugitive: { ...view.fugitive, pos } };
        value += playout(apply(imagined, action), rng);
      }
      value = value / samples - rank * 0.004; // prefer huntBot's order on ties
      if (value > bestValue) {
        bestValue = value;
        best = action;
      }
    });
    return best;
  };
}

export const ambushBot = makeAmbushBot();

export const BOTS = {
  random: randomBot,
  chase: chaseBot,
  evade: evadeBot,
  hunt: huntBot,
  hide: hideBot,
  search: searchBot,
  ambush: ambushBot,
};
