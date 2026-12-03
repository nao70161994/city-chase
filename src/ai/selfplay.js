import { BOTS, makeAmbushBot, makeSearchBot } from '../bots/bots.js';
import { createRng, deriveSeed } from '../engine/rng.js';
import { generateMap } from '../mapgen/generate.js';
import { playGame } from '../sim/sim.js';
import { mapSpec } from './evaluate.js';
import { INITIAL_WEIGHTS, linearPolicy } from './policy.js';

export const TRAINING_VERSION = 1;
const SIDES = ['fugitive', 'detectives'];
const TEACHERS = { fugitive: BOTS.search, detectives: BOTS.ambush };
const SEARCH_SPARRING = {
  fugitive: makeSearchBot({ playouts: 2, horizon: 3, width: 4 }),
  detectives: makeAmbushBot({ samples: 2, horizon: 2, width: 3 }),
};

export function initialCheckpoint(seed = 1) {
  return { version: TRAINING_VERSION, seed, generation: 0, weights: INITIAL_WEIGHTS, history: [], lastRound: null };
}

function gaussian(rng) {
  return Math.sqrt(-2 * Math.log(1 - rng.next())) * Math.cos(2 * Math.PI * rng.next());
}

function trainingGames(rng, checkpoint, count) {
  return Array.from({ length: count }, (_, i) => {
    const { seed, nodeCount } = mapSpec('train', rng.int(0x40000000));
    const previous = checkpoint.history.length && i % 3 === 1
      ? rng.pick(checkpoint.history).weights : checkpoint.weights;
    const coaches = i === 0 && checkpoint.generation % 4 === 0;
    const sparring = i % 6 === 2 ? { fugitive: BOTS.hide, detectives: BOTS.chase }
      : i % 6 === 4 ? SEARCH_SPARRING : null;
    return {
      map: generateMap(seed, { nodeCount }),
      seed: rng.int(0x100000000),
      opponents: coaches ? TEACHERS : sparring ?? Object.fromEntries(
        SIDES.map((side) => [side, linearPolicy(side, previous[side])]),
      ),
    };
  });
}

export function trainGeneration(checkpoint, { population = 12, games = 24 } = {}) {
  if (checkpoint.version !== TRAINING_VERSION || !Number.isInteger(population) || population < 2 ||
      !Number.isInteger(games) || games < 3) throw new RangeError('invalid training parameters or checkpoint version');
  const rng = createRng(deriveSeed(checkpoint.seed, checkpoint.generation));
  const scenarios = trainingGames(rng, checkpoint, games);
  const sigma = Math.max(.10, .45 / Math.sqrt(1 + checkpoint.generation / 5));
  const weights = {};
  const lastRound = {};
  for (const side of SIDES) {
    const champion = checkpoint.weights[side];
    const candidates = [champion];
    while (candidates.length < population) {
      candidates.push(champion.map((value) => value + gaussian(rng) * sigma));
    }
    let bestScore = -Infinity;
    let bestCapturePreference = -Infinity;
    candidates.forEach((candidate, index) => {
      const policy = linearPolicy(side, candidate);
      let wins = 0;
      let capturePreference = 0;
      for (const { map, seed, opponents } of scenarios) {
        const fugitiveBot = side === 'fugitive' ? policy : opponents.fugitive;
        const detectiveBot = side === 'detectives' ? policy : opponents.detectives;
        const result = playGame({ map, seed, fugitiveBot, detectiveBot });
        wins += Number(result.winner === side);
        if (result.winner === 'detectives') {
          capturePreference += side === 'fugitive' ? result.fugitiveMoves : -result.fugitiveMoves;
        }
      }
      if (index === 0) lastRound[side] = { games, previousWins: wins };
      if (wins > bestScore || (wins === bestScore && capturePreference > bestCapturePreference)) {
        bestScore = wins;
        bestCapturePreference = capturePreference;
        weights[side] = candidate;
        lastRound[side].selectedWins = wins;
      }
    });
  }
  const history = [...checkpoint.history, { generation: checkpoint.generation, weights: checkpoint.weights }].slice(-16);
  return { ...checkpoint, generation: checkpoint.generation + 1, weights, history, lastRound };
}
