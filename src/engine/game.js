// Game rules. See docs/rules.md and docs/engine.md.
// Pure logic: no DOM, no network, no Math.random. States are never mutated.

import { createRng } from './rng.js';
import { MODES, getGraph, distances } from './graph.js';

export const DEFAULT_CONFIG = {
  detectives: 5,
  detectiveTickets: { taxi: 10, bus: 8, metro: 4 },
  fugitiveTickets: { taxi: 4, bus: 3, metro: 3 },
  blackTickets: 5,
  doubleMoves: 2,
  revealMoves: [3, 8, 13, 18, 24],
  minStartDistance: 3,
  // Round limit. null = one detective's ticket total (22 with the defaults).
  maxRounds: null,
};

/** The round after which an uncaught fugitive wins. */
export function roundLimit(config) {
  if (config.maxRounds != null) return config.maxRounds;
  const t = config.detectiveTickets;
  return t.taxi + t.bus + t.metro;
}

/**
 * Start a new game with random start positions taken from map.starts.
 * The fugitive starts at least config.minStartDistance moves away from every
 * detective; the distance is relaxed only if the map cannot satisfy it.
 */
export function newGame(map, configOverrides = {}, seed = 0) {
  const config = { ...DEFAULT_CONFIG, ...configOverrides };
  const rng = createRng(seed);
  const dist = distances(map);
  const need = config.detectives + 1;
  if (!map.starts || map.starts.length < need) throw new Error('not enough start candidates');

  for (let minDist = config.minStartDistance; minDist >= 1; minDist--) {
    for (let tries = 0; tries < 200; tries++) {
      const drawn = rng.shuffle(map.starts).slice(0, need);
      const fugitive = drawn[0];
      const detectives = drawn.slice(1);
      if (detectives.every((d) => dist[fugitive][d] >= minDist)) {
        const belief = map.starts.filter(
          (s) => !detectives.includes(s) && detectives.every((d) => dist[s][d] >= minDist),
        );
        return beginFugitive(createState(map, config, { fugitive, detectives, belief, startDistance: minDist }));
      }
    }
  }
  throw new Error('could not place the fugitive away from the detectives');
}

/**
 * Build a state from explicit positions (used by newGame and by tests).
 * @param {{fugitive:number, detectives:number[], belief?:number[], startDistance?:number}} setup
 */
export function createState(map, configOverrides, setup) {
  const config = { ...DEFAULT_CONFIG, ...configOverrides, detectives: setup.detectives.length };
  const belief = setup.belief
    ? setup.belief.slice().sort((a, b) => a - b)
    : map.nodes.map((n) => n.id).filter((id) => !setup.detectives.includes(id));
  return {
    map,
    config,
    round: 1,
    phase: 'fugitive',
    startDistance: setup.startDistance ?? 0,
    fugitive: {
      pos: setup.fugitive,
      tickets: { ...config.fugitiveTickets, black: config.blackTickets, double: config.doubleMoves },
      log: [],
    },
    detectives: setup.detectives.map((pos) => ({
      pos,
      tickets: { ...config.detectiveTickets },
      movedThisRound: false,
    })),
    belief,
    winner: null,
    endReason: null,
  };
}

/** All actions available to the side to move. Empty when the game is over. */
export function legalActions(state) {
  if (state.phase === 'over') return [];
  if (state.phase === 'detectives') return detectiveActions(state);
  return fugitiveActions(state);
}

function fugitiveActions(state) {
  const { adj } = getGraph(state.map);
  const f = state.fugitive;
  const moves = [];
  const blackTargets = new Set();
  for (const mode of MODES) {
    for (const to of adj[mode][f.pos]) {
      if (f.tickets[mode] > 0) moves.push({ by: 'fugitive', to, ticket: mode });
      blackTargets.add(to);
    }
  }
  if (f.tickets.black > 0) {
    for (const to of [...blackTargets].sort((a, b) => a - b)) moves.push({ by: 'fugitive', to, ticket: 'black' });
  }
  if (state.phase === 'fugitive' && f.tickets.double > 0) {
    return [...moves, ...moves.map((m) => ({ ...m, double: true }))];
  }
  return moves;
}

function detectiveActions(state) {
  const actions = [];
  state.detectives.forEach((d, index) => {
    if (!d.movedThisRound) actions.push(...movesOfDetective(state, index));
  });
  return actions;
}

function movesOfDetective(state, index) {
  const { adj } = getGraph(state.map);
  const d = state.detectives[index];
  const occupied = new Set(state.detectives.map((o) => o.pos));
  const moves = [];
  for (const mode of MODES) {
    if (d.tickets[mode] <= 0) continue;
    for (const to of adj[mode][d.pos]) {
      if (!occupied.has(to)) moves.push({ by: 'detective', index, to, ticket: mode });
    }
  }
  return moves;
}

function sameAction(a, b) {
  return (
    a.by === b.by && a.to === b.to && a.ticket === b.ticket && !!a.double === !!b.double && a.index === b.index
  );
}

function clone(state) {
  return {
    ...state,
    fugitive: { ...state.fugitive, tickets: { ...state.fugitive.tickets }, log: state.fugitive.log.slice() },
    detectives: state.detectives.map((d) => ({ ...d, tickets: { ...d.tickets } })),
    belief: state.belief.slice(),
  };
}

function finish(state, winner, endReason) {
  state.phase = 'over';
  state.winner = winner;
  state.endReason = endReason;
  return state;
}

/** Apply an action and return the next state. Throws on an illegal action. */
export function apply(state, action) {
  if (!legalActions(state).some((a) => sameAction(a, action))) {
    throw new Error(`illegal action: ${JSON.stringify(action)}`);
  }
  const next = clone(state);
  return action.by === 'fugitive' ? applyFugitive(next, action) : applyDetective(next, action);
}

function applyFugitive(state, action) {
  const { adj } = getGraph(state.map);
  const f = state.fugitive;
  f.tickets[action.ticket]--;
  if (action.double) f.tickets.double--;
  f.pos = action.to;
  const revealed = state.config.revealMoves.includes(f.log.length + 1);
  f.log.push({ ticket: action.ticket, to: action.to, revealed });

  if (state.detectives.some((d) => d.pos === f.pos)) return finish(state, 'detectives', 'captured');

  // Public belief: where the fugitive could be, given what detectives saw.
  if (revealed) {
    state.belief = [f.pos];
  } else {
    const modes = action.ticket === 'black' ? MODES : [action.ticket];
    const spread = new Set();
    for (const from of state.belief) for (const m of modes) for (const to of adj[m][from]) spread.add(to);
    for (const d of state.detectives) spread.delete(d.pos);
    state.belief = [...spread].sort((a, b) => a - b);
  }

  if (action.double) {
    state.phase = 'fugitiveSecond';
    if (fugitiveActions(state).length === 0) return finish(state, 'detectives', 'fugitiveStuck');
    return state;
  }
  return beginDetectives(state);
}

function beginDetectives(state) {
  state.phase = 'detectives';
  for (const d of state.detectives) d.movedThisRound = false;
  if (detectiveActions(state).length === 0) return finish(state, 'fugitive', 'detectivesStuck');
  return state;
}

function beginFugitive(state) {
  state.phase = 'fugitive';
  if (fugitiveActions(state).length === 0) return finish(state, 'detectives', 'fugitiveStuck');
  return state;
}

function applyDetective(state, action) {
  const d = state.detectives[action.index];
  d.tickets[action.ticket]--;
  state.fugitive.tickets[action.ticket]++;
  d.pos = action.to;
  d.movedThisRound = true;

  if (d.pos === state.fugitive.pos) return finish(state, 'detectives', 'captured');
  state.belief = state.belief.filter((b) => b !== d.pos);

  // Detectives that cannot move this round simply stay where they are.
  if (detectiveActions(state).length > 0) return state;
  if (state.round >= roundLimit(state.config)) return finish(state, 'fugitive', 'survived');
  state.round++;
  return beginFugitive(state);
}

/**
 * The part of the state a side is allowed to see.
 * Detectives never receive hidden positions; send only this over the network.
 * @param {'fugitive'|'detectives'} role
 */
export function observe(state, role) {
  if (role === 'fugitive' || state.phase === 'over') return state;
  const f = state.fugitive;
  const last = f.log[f.log.length - 1];
  return {
    ...state,
    fugitive: {
      ...f,
      pos: last && last.revealed ? f.pos : null,
      log: f.log.map((e) => (e.revealed ? e : { ticket: e.ticket, to: null, revealed: false })),
    },
  };
}

/** Which side moves now: 'fugitive', 'detectives' or null when over. */
export function sideToMove(state) {
  if (state.phase === 'over') return null;
  return state.phase === 'detectives' ? 'detectives' : 'fugitive';
}
