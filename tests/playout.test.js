import { test, assert, equal } from './harness.js';
import { deriveSeed } from '../src/engine/rng.js';
import { DEFAULT_CONFIG } from '../src/engine/game.js';
import { distances } from '../src/engine/graph.js';
import { generateMap } from '../src/mapgen/generate.js';
import { playGame, runSeries } from '../src/sim/sim.js';
import { BOTS } from '../src/bots/bots.js';

const MAX_ROUNDS = 10 + 8 + 4; // round limit with the default tickets

function checkInvariants(state) {
  const f = state.fugitive;
  const cfg = state.config;

  // The fugitive's real position is always inside the public belief set.
  if (state.phase !== 'over') {
    assert(state.belief.includes(f.pos), `belief lost the fugitive at round ${state.round}`);
    assert(!state.detectives.some((d) => d.pos === f.pos), 'fugitive shares a station while the game goes on');
  }

  // Detectives never share a station.
  const positions = state.detectives.map((d) => d.pos);
  equal(new Set(positions).size, positions.length, 'detectives share a station');

  // Ticket conservation: fugitive holds start + detectives' spent - own spent.
  for (const mode of ['taxi', 'bus', 'metro']) {
    const spentByDetectives = state.detectives.reduce((sum, d) => sum + cfg.detectiveTickets[mode] - d.tickets[mode], 0);
    const spentByFugitive = f.log.filter((e) => e.ticket === mode).length;
    equal(f.tickets[mode], cfg.fugitiveTickets[mode] + spentByDetectives - spentByFugitive, `${mode} tickets`);
    assert(state.detectives.every((d) => d.tickets[mode] >= 0), 'negative detective tickets');
  }
  equal(f.tickets.black, cfg.blackTickets - f.log.filter((e) => e.ticket === 'black').length, 'black tickets');
  assert(f.tickets.double >= 0, 'negative double moves');
  assert(state.round <= MAX_ROUNDS, `too many rounds: ${state.round}`);
  assert(f.log.length <= MAX_ROUNDS + cfg.doubleMoves, 'too many fugitive moves');
}

test('playout: invariants hold in random and heuristic games', () => {
  const pairs = [
    ['random', 'random'],
    ['evade', 'chase'],
    ['random', 'chase'],
    ['evade', 'random'],
    ['hide', 'hunt'],
  ];
  for (const mapSeed of [1, 2]) {
    const map = generateMap(mapSeed, { nodeCount: 120 });
    for (const [fugitive, detective] of pairs) {
      for (let g = 0; g < 15; g++) {
        const result = playGame({
          map,
          seed: deriveSeed(mapSeed, g),
          fugitiveBot: BOTS[fugitive],
          detectiveBot: BOTS[detective],
          onState: checkInvariants,
        });
        assert(result.winner === 'fugitive' || result.winner === 'detectives', 'game has a winner');
      }
    }
  }
});

test('playout: searching bots play legal games', () => {
  const map = generateMap(4, { nodeCount: 60 });
  for (const [fugitive, detective] of [
    ['search', 'chase'],
    ['hide', 'ambush'],
    ['search', 'ambush'],
  ]) {
    const result = playGame({
      map,
      seed: 9,
      fugitiveBot: BOTS[fugitive],
      detectiveBot: BOTS[detective],
      onState: checkInvariants,
    });
    assert(result.winner !== null, `${fugitive} vs ${detective} has a winner`);
  }
});

test('playout: start positions respect the minimum distance', () => {
  const map = generateMap(5);
  const dist = distances(map);
  for (let g = 0; g < 30; g++) {
    let first = null;
    playGame({
      map,
      seed: g,
      fugitiveBot: BOTS.random,
      detectiveBot: BOTS.random,
      onState: (s) => {
        if (!first) first = s;
      },
    });
    equal(first.detectives.length, DEFAULT_CONFIG.detectives);
    assert(first.startDistance >= 1, 'start distance recorded');
    for (const d of first.detectives) {
      assert(dist[first.fugitive.pos][d.pos] >= first.startDistance, 'fugitive starts too close');
    }
    assert(map.starts.includes(first.fugitive.pos), 'fugitive starts on a start candidate');
  }
});

test('playout: a series is reproducible from its seed', () => {
  const options = { maps: 2, gamesPerMap: 5, seed: 3, mapParams: { nodeCount: 80 } };
  equal(runSeries(options), runSeries(options));
});
