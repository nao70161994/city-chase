import { BOTS } from '../bots/bots.js';
import { roundLimit } from '../engine/game.js';
import { distances, getGraph, MODES } from '../engine/graph.js';
import { createRng, deriveSeed } from '../engine/rng.js';
import { generateMap } from '../mapgen/generate.js';
import { playGame } from '../sim/sim.js';
import { mapSpec } from './evaluate.js';
import { linearPolicy } from './policy.js';

export function valueFeatures(state) {
  const { any, adj } = getGraph(state.map);
  const dist = distances(state.map);
  const pos = state.fugitive.pos;
  const distancesToFugitive = state.detectives.map((d) => dist[d.pos][pos]);
  const threats = state.detectives.filter((d) => MODES.some((mode) => d.tickets[mode] > 0 && adj[mode][d.pos].includes(pos)));
  const nearest = Math.min(...distancesToFugitive);
  return [
    1,
    state.round / roundLimit(state.config),
    Math.min(1, nearest / 5),
    Math.min(1, distancesToFugitive.reduce((a, b) => a + b, 0) / (5 * state.detectives.length)),
    threats.length / state.detectives.length,
    Math.min(1, any[pos].length / 8),
    Math.log2(Math.max(1, state.belief.length)) / Math.log2(state.map.nodes.length),
    Math.min(1, state.fugitive.tickets.black / 5),
    Math.min(1, state.fugitive.tickets.double / 2),
    Number(state.phase === 'detectives'),
    Number(Boolean(state.fugitive.log.at(-1)?.revealed)),
  ];
}

function probability(weights, features) {
  const logit = features.reduce((sum, value, i) => sum + value * weights[i], 0);
  return 1 / (1 + Math.exp(-logit));
}

export function valueEstimate(state, weights) {
  return probability(weights, valueFeatures(state));
}

export function trainValue(checkpoint, games, profile = 'mixed', league) {
  if (!Number.isInteger(games) || games < 1) throw new RangeError('value training requires a positive number of games');
  if (!['mixed', 'pursuit', 'league'].includes(profile)) throw new RangeError('unknown value training profile');
  if (profile === 'league' && !league) throw new Error('league training requires both opponent policies');
  const rng = createRng(deriveSeed(checkpoint.seed, checkpoint.generation + 0x10000000));
  const models = {
    fugitive: linearPolicy('fugitive', checkpoint.weights.fugitive, .45),
    detectives: linearPolicy('detectives', checkpoint.weights.detectives, .45),
  };
  const examples = [];
  let wins = 0;
  const opponents = checkpoint.history.map(({ weights }) => linearPolicy('detectives', weights.detectives, .45));
  for (let i = 0; i < games; i++) {
    const { seed: mapSeed, nodeCount } = mapSpec('train', rng.int(0x40000000));
    const map = generateMap(mapSeed, { nodeCount });
    const boards = [];
    let fugitiveBot = (profile === 'pursuit' ? i % 4 !== 3 : i % 4 === 1) ? BOTS.search : models.fugitive;
    let detectiveBot = i % 4 === 2 ? BOTS.ambush : i % 4 === 3
      ? (profile === 'pursuit' ? opponents[i % opponents.length] ?? models.detectives : BOTS.chase)
      : models.detectives;
    if (profile === 'league') {
      fugitiveBot = i % 2 === 0 ? BOTS.search : league.fugitive;
      detectiveBot = i % 4 < 2 ? league.detectives : BOTS.ambush;
    }
    const result = playGame({
      map, seed: rng.int(0x100000000),
      fugitiveBot, detectiveBot,
      onState: (state) => { if (state.phase !== 'over') boards.push(valueFeatures(state)); },
    });
    const target = Number(result.winner === 'fugitive');
    wins += target;
    for (const features of boards) examples.push({ features, target });
  }
  const weights = examples[0].features.map(() => 0);
  for (let epoch = 0; epoch < 16; epoch++) {
    for (const { features, target } of rng.shuffle(examples)) {
      const error = target - probability(weights, features);
      for (let i = 0; i < weights.length; i++) weights[i] += .03 * (error * features[i] - .001 * weights[i]);
    }
  }
  return { profile, games, wins, samples: examples.length, weights };
}
