import { linearPolicy } from './policy.js';
import { rolloutPolicies } from './rollout.js';

export function evaluationModels(weights, chosen, valueWeights) {
  const strategies = {
    rollout: {},
    hybrid: { samples: 8, horizon: 4, hybrid: true },
    paired: { samples: 8, horizon: 4, hybrid: true, paired: true },
    posterior: { samples: 8, horizon: 4, hybrid: true, coverage: true, posterior: true },
    coverage: { samples: 8, horizon: 4, hybrid: true, paired: true, coverage: true },
    tracked: { samples: 8, horizon: 4, hybrid: true, posterior: true, historyPosterior: true, isolateTrials: true },
    tactical: { samples: 8, horizon: 4, hybrid: true, tactical: true },
  };
  strategies.predicted = { ...strategies.tracked, learnedPosterior: true };
  strategies.team = { ...strategies.hybrid, teamSearch: true };
  if (valueWeights) strategies.critic = { samples: 8, horizon: 4, hybrid: true, valueWeights };
  if (valueWeights) strategies.stable = { ...strategies.critic, isolateTrials: true };
  if (valueWeights) strategies.countersearch = { ...strategies.stable, anticipateSearch: true };
  return Object.fromEntries(Object.entries(chosen).map(([side, name]) => {
    if (name === 'linear') return [side, linearPolicy(side, weights[side])];
    if (Object.hasOwn(strategies, name)) return [side, rolloutPolicies(weights, strategies[name])[side]];
    throw new RangeError(`unknown evaluation strategy for ${side}: ${name}`);
  }));
}
