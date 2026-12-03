// The trained policies supply the shortlist and make all decisions in playouts.
// A detective playout starts from a location sampled only from the public belief.
import { apply, legalActions, observe, sideToMove } from '../engine/game.js';
import { createRng } from '../engine/rng.js';
import { distances } from '../engine/graph.js';
import { actionScores, linearPolicy } from './policy.js';
import { BOTS, makeSearchBot } from '../bots/bots.js';
import { valueEstimate } from './value.js';
import { locationWeights, roundCoverage, trackPublicLocations } from './coverage.js';

function survival(state, originRound, horizon) {
  if (state.winner === 'fugitive') return 1;
  if (state.winner === 'detectives') return .15 * (state.round - originRound) / horizon;
  const dist = distances(state.map);
  const gap = Math.min(...state.detectives.map((d) => dist[d.pos][state.fugitive.pos]));
  const cover = Math.log2(Math.max(1, state.belief.length)) / Math.log2(state.map.nodes.length);
  return .52 + .035 * Math.min(5, gap) + .15 * cover;
}

const shortSearch = makeSearchBot({ playouts: 1, horizon: 2, width: 3 });

export function rolloutPolicies(weights, {
  samples = 4, horizon = 3, width = 6, hybrid = false, paired = false,
  coverage = false, posterior = false, tactical = false, isolateTrials = false, anticipateSearch = false,
  historyPosterior = false, learnedPosterior = false, teamSearch = false, valueWeights,
} = {}) {
  const historyCache = new WeakMap();
  const bots = {
    fugitive: linearPolicy('fugitive', weights.fugitive, .45),
    detectives: linearPolicy('detectives', weights.detectives, .45),
  };
  const pursuit = bots.detectives;
  if (teamSearch) {
    bots.detectives = (view, actions, rng) => {
      const chances = roundCoverage(view, actions);
      const best = Math.max(...chances);
      const coordinated = best > 0 ? actions.filter((_, i) => chances[i] === best) : actions;
      return pursuit(view, coordinated, rng);
    };
  }
  function choose(side, view, actions, rng, publicHistory) {
    if (actions.length === 1) return actions[0];
    if (side === 'detectives' && view.belief.length === 1) {
      const capture = actions.find((action) => action.to === view.belief[0]);
      if (capture) return capture;
    }
    const scores = actionScores(side, weights[side], view, actions);
    const coverageScores = (coverage || tactical || teamSearch) && side === 'detectives'
      ? roundCoverage(view, actions) : null;
    if (coverageScores) {
      for (let i = 0; i < scores.length; i++) {
        if (coverageScores[i] === 1) return actions[i];
        if (coverage) scores[i] += 4 * coverageScores[i];
      }
    }
    const candidates = actions.map((action, i) => ({ action, score: scores[i], i }))
      .sort((a, b) => b.score - a.score || a.i - b.i).slice(0, width);
    if (hybrid) {
      const recommended = (side === 'fugitive' ? BOTS.search : BOTS.ambush)(view, actions, rng);
      const recommendedIndex = actions.indexOf(recommended);
      if (tactical && coverageScores) {
        // Preserve the baseline pursuit plan unless we can cover many more
        // locations with moves that are already available this round.
        let alternative = recommendedIndex;
        for (let i = 0; i < actions.length; i++) {
          if (coverageScores[i] > coverageScores[alternative] ||
              (coverageScores[i] === coverageScores[alternative] && scores[i] > scores[alternative])) {
            alternative = i;
          }
        }
        if (coverageScores[alternative] - coverageScores[recommendedIndex] >= .20) return actions[alternative];
      }
      const rank = candidates.findIndex(({ action }) => action === recommended);
      if (rank !== -1) candidates.splice(rank, 1);
      candidates.unshift({ action: recommended, i: recommendedIndex });
    }
    // Leave the incumbent's RNG stream untouched by speculative trials.
    const trialRng = isolateTrials ? rng.copy() : rng;
    const positions = side === 'detectives' ? trialRng.shuffle(view.belief) : [view.fugitive.pos];
    const locationProbabilities = posterior && side === 'detectives'
      ? historyPosterior && publicHistory?.length
        ? trackPublicLocations(publicHistory, learnedPosterior ? weights.fugitive : undefined, historyCache)
        : locationWeights(view)
      : null;
    const weightsByPosition = locationProbabilities
      ? new Map(view.belief.map((pos, i) => [pos, locationProbabilities[i]])) : null;
    let positionIndex = 0;
    let cumulative = weightsByPosition?.get(positions[0]) ?? 0;
    const offset = weightsByPosition ? trialRng.next() : 0;
    const trials = Array.from({ length: samples }, (_, i) => {
      // Stratified draws share positions and RNG starts across candidate actions.
      if (weightsByPosition) {
        const point = (i + offset) / samples;
        while (positionIndex + 1 < positions.length && cumulative < point) {
          cumulative += weightsByPosition.get(positions[++positionIndex]);
        }
      }
      return {
        pos: positions[weightsByPosition ? positionIndex : i % positions.length],
        seed: trialRng.int(0x100000000),
      };
    });
    let best = candidates[0].action;
    let bestValue = -Infinity;
    let reference = [];
    for (const [rank, { action, i: actionIndex }] of candidates.entries()) {
      const outcomes = [];
      for (const [i, trial] of trials.entries()) {
        const random = createRng(trial.seed);
        const imagined = side === 'fugitive' ? view : { ...view, fugitive: { ...view.fugitive, pos: trial.pos } };
        let state = apply(imagined, action);
        while (state.phase !== 'over' && state.round < view.round + horizon) {
          const next = sideToMove(state);
          const firstEscape = next === 'fugitive' && state.round === view.round + 1 && state.phase === 'fugitive';
          const policy = anticipateSearch && side === 'detectives' && i % 2 === 1 && firstEscape
            ? shortSearch : hybrid && i % 2 === 1
              ? (next === 'fugitive' ? BOTS.hide : BOTS.hunt) : bots[next];
          const picked = policy(observe(state, next), legalActions(state), random);
          state = apply(state, picked);
        }
        const probability = valueWeights && state.phase !== 'over'
          ? valueEstimate(state, valueWeights) : survival(state, view.round, horizon);
        outcomes.push(side === 'fugitive' ? probability : 1 - probability);
      }
      if (rank === 0) reference = outcomes;
      let value = outcomes.reduce((total, outcome) => total + outcome, 0) / samples;
      if (paired) {
        const differences = outcomes.map((outcome, i) => outcome - reference[i]);
        const mean = differences.reduce((total, difference) => total + difference, 0) / samples;
        const variation = differences.reduce((total, difference) => total + (difference - mean) ** 2, 0);
        // Require the gain to survive variation across paired simulated games.
        const uncertainty = Math.sqrt(variation / (samples * Math.max(1, samples - 1)));
        value = mean - uncertainty - (rank ? .025 : 0);
      } else {
        value -= (hybrid && rank ? .04 : 0) + rank * .008;
      }
      if (coverage && coverageScores) {
        value += .20 * (coverageScores[actionIndex] - coverageScores[candidates[0].i]);
      }
      if (value > bestValue) {
        best = action;
        bestValue = value;
      }
    }
    return best;
  }
  const detectives = (view, actions, rng, history) => choose('detectives', view, actions, rng, history);
  detectives.needsPublicHistory = historyPosterior;
  return {
    fugitive: (view, actions, rng) => choose('fugitive', view, actions, rng),
    detectives,
  };
}
