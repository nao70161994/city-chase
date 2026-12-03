import { BOTS } from '../bots/bots.js';
import { createRng, deriveSeed } from '../engine/rng.js';
import { generateMap } from '../mapgen/generate.js';
import { playGame } from '../sim/sim.js';
import { mapSpec } from './evaluate.js';
import { actionFeatures, linearPolicy } from './policy.js';

function exploratoryDetective(weights, decisions) {
  return (view, actions, rng) => {
    if (actions.length === 1) return actions[0];
    const rows = actionFeatures('detectives', view, actions);
    const logits = rows.map((row) => row.reduce((sum, value, i) => sum + weights[i] * value, 0));
    const max = Math.max(...logits);
    const probabilities = logits.map((value) => Math.exp((value - max) / .35));
    const total = probabilities.reduce((sum, value) => sum + value, 0);
    let draw = rng.next() * total;
    let selected = rows.length - 1;
    for (let i = 0; i < rows.length; i++) {
      draw -= probabilities[i];
      if (draw < 0) {
        selected = i;
        break;
      }
    }
    const expected = weights.map(() => 0);
    for (let i = 0; i < rows.length; i++) {
      const probability = probabilities[i] / total;
      for (let j = 0; j < weights.length; j++) expected[j] += probability * rows[i][j];
    }
    decisions.push(rows[selected].map((value, i) => (value - expected[i]) / .35));
    return actions[selected];
  };
}

export function refineDetectives(checkpoint, { batches, games, minNodes = 60, learningRate = .3 }) {
  if (!Number.isInteger(batches) || batches < 1 || !Number.isInteger(games) || games < 4) {
    throw new RangeError('policy refinement needs positive batches and at least four games per batch');
  }
  if (![60, 120, 199].includes(minNodes) || !Number.isFinite(learningRate) || learningRate <= 0) {
    throw new RangeError('invalid refinement map size or learning rate');
  }
  const weights = checkpoint.weights.detectives.slice();
  const history = checkpoint.history;
  const rng = createRng(deriveSeed(checkpoint.seed, 0x22000000 + (checkpoint.refinement?.batches ?? 0)));
  const stats = [];
  for (let batch = 0; batch < batches; batch++) {
    const played = [];
    for (let i = 0; i < games; i++) {
      let spec;
      do {
        spec = mapSpec('train', rng.int(0x40000000));
      } while (spec.nodeCount < minNodes);
      const { seed, nodeCount } = spec;
      const map = generateMap(seed, { nodeCount });
      const opponent = i % 2 === 0 ? BOTS.search : linearPolicy(
        'fugitive', history.length ? rng.pick(history).weights.fugitive : checkpoint.weights.fugitive, .45,
      );
      const decisions = [];
      const result = playGame({
        map, seed: rng.int(0x100000000), fugitiveBot: opponent,
        detectiveBot: exploratoryDetective(weights, decisions),
      });
      played.push({ reward: Number(result.winner === 'detectives'), decisions });
    }
    const gradient = weights.map(() => 0);
    const rate = played.reduce((sum, game) => sum + game.reward, 0) / games;
    for (const { reward, decisions } of played) {
      for (const decision of decisions) {
        const advantage = (reward - rate) / Math.max(1, decisions.length);
        for (let i = 0; i < gradient.length; i++) gradient[i] += decision[i] * advantage / games;
      }
    }
    for (let i = 0; i < weights.length; i++) weights[i] += learningRate * gradient[i];
    stats.push({ wins: Math.round(rate * games), games });
  }
  return {
    ...checkpoint, weights: { ...checkpoint.weights, detectives: weights },
    refinement: { batches: (checkpoint.refinement?.batches ?? 0) + batches, minNodes, learningRate, stats },
  };
}
