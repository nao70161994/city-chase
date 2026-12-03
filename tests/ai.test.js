import { test, assert, equal } from './harness.js';
import { createState, observe, legalActions } from '../src/engine/game.js';
import { createRng } from '../src/engine/rng.js';
import { actionFeatures, INITIAL_WEIGHTS, linearPolicy } from '../src/ai/policy.js';
import { rolloutPolicies } from '../src/ai/rollout.js';
import { locationWeights, roundCoverage, trackPublicLocations } from '../src/ai/coverage.js';
import { playGame } from '../src/sim/sim.js';
import { GAMES_PER_MAP, evaluationMapCount, mapSpec, pairedInterval, evaluateModels } from '../src/ai/evaluate.js';
import { initialCheckpoint, trainGeneration } from '../src/ai/selfplay.js';
import { trainValue, valueEstimate } from '../src/ai/value.js';
import { BOTS } from '../src/bots/bots.js';
import { generateMap } from '../src/mapgen/generate.js';
import { features, rawRecord, encodeActions, digest, edgeList, NODE_FEATURES, GLOBAL_FEATURES } from '../src/ai/encode.js';
import { makeMaps, imitationData, parityData, toJsonLines } from '../src/ai/dataset.js';

test('ai: detective policy cannot distinguish two hidden positions or routes', () => {
  const map = generateMap(77, { nodeCount: 60 });
  function hiddenState(pos, oldPos) {
    const state = createState(map, {}, { fugitive: pos, detectives: [10, 11], belief: [1, 2] });
    state.phase = 'detectives';
    state.fugitive.log = [{ ticket: 'taxi', revealed: false, to: oldPos }, { ticket: 'bus', revealed: false, to: pos }];
    return state;
  }
  const first = hiddenState(1, 3);
  const second = hiddenState(2, 4);
  const actions = legalActions(first);
  equal(actions, legalActions(second));
  const firstView = observe(first, 'detectives');
  const secondView = observe(second, 'detectives');
  equal(firstView.fugitive.pos, null);
  equal(firstView.fugitive.log.map((entry) => entry.to), [null, null]);
  equal(actionFeatures('detectives', firstView, actions), actionFeatures('detectives', secondView, actions));
  const policy = linearPolicy('detectives', INITIAL_WEIGHTS.detectives);
  equal(policy(firstView, actions, createRng(1)), policy(secondView, actions, createRng(1)));
  const search = rolloutPolicies(INITIAL_WEIGHTS, { samples: 2, horizon: 1, width: 3 }).detectives;
  equal(search(firstView, actions, createRng(1)), search(secondView, actions, createRng(1)));
  equal(locationWeights(firstView), locationWeights(secondView));
  const posterior = rolloutPolicies(INITIAL_WEIGHTS, { samples: 2, horizon: 1, width: 3, posterior: true }).detectives;
  equal(posterior(firstView, actions, createRng(1)), posterior(secondView, actions, createRng(1)));
  const critic = rolloutPolicies(INITIAL_WEIGHTS, {
    samples: 2, horizon: 2, width: 3, valueWeights: Array(11).fill(.2),
    isolateTrials: true, anticipateSearch: true,
  }).detectives;
  equal(critic(firstView, actions, createRng(1)), critic(secondView, actions, createRng(1)));
});

test('ai: value training uses completed games and yields a reproducible probability', () => {
  const checkpoint = initialCheckpoint(6);
  const critic = trainValue(checkpoint, 1);
  equal(critic, trainValue(checkpoint, 1));
  equal(critic.games, 1);
  assert(critic.samples > 0 && critic.weights.some((weight) => weight !== 0));
  const state = createState(generateMap(9, { nodeCount: 60 }), {}, { fugitive: 3, detectives: [1, 4] });
  const prediction = valueEstimate(state, critic.weights);
  assert(prediction > 0 && prediction < 1);
});

test('ai: round coverage assigns distinct reachable stations to detectives', () => {
  const map = {
    nodes: Array.from({ length: 6 }, (_, id) => ({ id })),
    edges: [[0, 3], [3, 4], [1, 4], [1, 5], [2, 4]].map(([a, b]) => ({ a, b, mode: 'taxi' })),
  };
  const state = createState(map, {}, { fugitive: 4, detectives: [0, 1, 2], belief: [4, 5] });
  state.phase = 'detectives';
  const view = observe(state, 'detectives');
  const actions = legalActions(view);
  equal(actions.map((a) => [a.index, a.to]), [[0, 3], [1, 4], [1, 5], [2, 4]]);
  equal(roundCoverage(view, actions), [1, .5, 1, 1]);
  state.detectives[2].movedThisRound = true;
  equal(roundCoverage(observe(state, 'detectives'), legalActions(state)), [.5, .5, .5]);
});

test('ai: public tracking propagates the remaining candidates along the announced route', () => {
  const map = {
    nodes: Array.from({ length: 6 }, (_, id) => ({ id })),
    edges: [[0, 2], [0, 3], [1, 2]].map(([a, b]) => ({ a, b, mode: 'taxi' })),
  };
  const before = createState(map, {}, { fugitive: 0, detectives: [4], belief: [0, 1] });
  const after = {
    ...before,
    belief: [2, 3],
    fugitive: { ...before.fugitive, pos: 2, log: [{ ticket: 'taxi', to: 2, revealed: false }] },
  };
  const probabilities = trackPublicLocations([before, after].map((state) => observe(state, 'detectives')));
  assert(Math.abs(probabilities[0] - .725) < 1e-10);
  assert(Math.abs(probabilities[1] - .275) < 1e-10);
});

test('ai: detective history exposes only public locations at every past step', () => {
  const map = generateMap(7, { nodeCount: 60 });
  let checks = 0;
  const cache = new WeakMap();
  function detective(view, actions, rng, history) {
    equal(history.at(-1), view);
    for (const previous of history) {
      assert(previous.fugitive.log.every((entry) => entry.revealed || entry.to === null));
      if (!previous.fugitive.log.at(-1)?.revealed) equal(previous.fugitive.pos, null);
    }
    const probabilities = trackPublicLocations(history);
    equal(probabilities.length, view.belief.length);
    assert(Math.abs(probabilities.reduce((sum, p) => sum + p, 0) - 1) < 1e-10);
    const learned = trackPublicLocations(history, INITIAL_WEIGHTS.fugitive, cache);
    equal(learned, trackPublicLocations(history, INITIAL_WEIGHTS.fugitive));
    assert(Math.abs(learned.reduce((sum, p) => sum + p, 0) - 1) < 1e-10);
    checks++;
    return BOTS.random(view, actions, rng);
  }
  detective.needsPublicHistory = true;
  playGame({ map, seed: 8, fugitiveBot: BOTS.hide, detectiveBot: detective });
  assert(checks > 0);
});

test('ai: evaluation pairs seeds, resumes saved maps and excludes reduced suites from the passing gate', () => {
  const baseline = { fugitive: BOTS.random, detectives: BOTS.random };
  const options = { mapCount: 2, gamesPerMap: 2, baseline };
  let saved;
  const result = evaluateModels(baseline, {
    ...options, onCheckpoint: (rows) => { saved = JSON.parse(JSON.stringify(rows)); },
  });
  const absent = () => { throw new Error('would replay a completed map'); };
  equal(evaluateModels({ fugitive: absent, detectives: absent }, { ...options, completed: saved }), result);
  const incomplete = [null, saved[1]];
  let filled;
  const repaired = evaluateModels(baseline, {
    ...options, completed: incomplete, onCheckpoint: (rows) => { filled = rows.slice(); },
  });
  equal(repaired.maps, result.maps);
  equal(filled[1], saved[1]);
  for (const side of ['fugitive', 'detectives']) {
    equal(result.sides[side].games, 4);
    equal(result.sides[side].difference, 0);
    equal(result.sides[side].differenceCI95, [0, 0]);
  }
  equal(result.full, false);
  equal(result.passed, false);
  const validationAndTests = ['validation', 'selection', 'test', 'confirmation', 'finalist', 'replication'];
  const holdoutSeeds = validationAndTests.flatMap((split) => Array.from(
    { length: evaluationMapCount(split) }, (_, i) => mapSpec(split, i).seed,
  ));
  equal(new Set(holdoutSeeds).size, holdoutSeeds.length);
  assert(holdoutSeeds.every((seed) => seed > mapSpec('train', 0x3fffffff).seed));
  equal(evaluateModels(baseline, { ...options, split: 'confirmation' }).full, false);
  equal(pairedInterval([{ nodeCount: 60, games: 2, detectives: { modelWins: 2, baselineWins: 0 } }], 'detectives'), [1, 1]);
});

test('ai: the confirmation gate requires positive paired intervals on both sides', () => {
  const split = 'confirmation';
  const timings = { fugitive: [], detectives: [] };
  const completed = Array.from({ length: evaluationMapCount(split) }, (_, i) => {
    const { seed, nodeCount } = mapSpec(split, i);
    return {
      row: {
        mapSeed: seed, nodeCount, games: GAMES_PER_MAP,
        fugitive: { baselineWins: 1, modelWins: 2 },
        detectives: { baselineWins: GAMES_PER_MAP - 1, modelWins: GAMES_PER_MAP },
      },
      baselineTime: timings, modelTime: timings,
    };
  });
  equal(evaluateModels({}, { split, completed }).passed, true);
  for (const { row } of completed) row.detectives.modelWins = row.detectives.baselineWins;
  const tied = evaluateModels({}, { split, completed });
  equal(tied.full, true);
  equal(tied.passed, false);
});

test('ai: self-play resumes deterministically from a serialized checkpoint', () => {
  const seedModel = initialCheckpoint(91);
  const previous = {
    ...seedModel, generation: 1,
    history: [{ generation: 0, weights: seedModel.weights }],
  };
  const options = { population: 2, games: 3 };
  const expected = trainGeneration(previous, options);
  const resumed = trainGeneration(JSON.parse(JSON.stringify(previous)), options);
  equal(resumed, expected);
  equal(resumed.generation, 2);
  equal(resumed.history.map((entry) => entry.generation), [0, 1]);
  for (const scores of Object.values(resumed.lastRound)) {
    equal(scores.games, 3);
    assert(scores.selectedWins >= scores.previousWins);
  }
});

test('ai: the parity digest distinguishes each field of the movement log', () => {
  const map = generateMap(3, { nodeCount: 60 });
  const state = createState(map, {}, { fugitive: 0, detectives: [10] });
  const entry = { ticket: 'taxi', to: 0, revealed: false };
  const withEntry = (move) => ({ ...state, fugitive: { ...state.fugitive, log: [move] } });
  for (const change of [{ ticket: 'black' }, { to: 1 }, { revealed: true }]) {
    assert(digest(withEntry(entry)) !== digest(withEntry({ ...entry, ...change })), 'log change must alter digest');
  }
});

test('ai: features have the documented shape and range', () => {
  const map = generateMap(3, { nodeCount: 60 });
  const state = createState(map, {}, { fugitive: 0, detectives: [10, 20, 30, 40, 50] });
  for (const side of ['fugitive', 'detectives']) {
    const { x, g } = features(observe(state, side), side);
    equal(x.length, 60);
    assert(x.every((row) => row.length === NODE_FEATURES), 'node feature count');
    equal(g.length, GLOBAL_FEATURES);
    assert([...x.flat(), ...g].every((v) => v >= 0 && v <= 1), 'all features are within 0..1');
  }
  const fugitiveSide = features(observe(state, 'fugitive'), 'fugitive');
  equal(fugitiveSide.x[0][8], 1, 'the fugitive sees its own station');
  equal(fugitiveSide.x[10][5], 1, 'detective marker');
  equal(fugitiveSide.g[2], 1);
});

test('ai: the detective input never contains the hidden position', () => {
  const map = generateMap(3, { nodeCount: 60 });
  const state = createState(map, {}, { fugitive: 7, detectives: [10, 20, 30, 40, 50] });
  const view = observe(state, 'detectives');
  const { x, g } = features(view, 'detectives');
  assert(x.every((row) => row[8] === 0), 'feature 8 is always 0 for detectives');
  equal(g[2], 0);
  equal(rawRecord(view, 'detectives').fp, -1);
});

test('ai: actions and edges are encoded as small arrays', () => {
  const map = generateMap(3, { nodeCount: 60 });
  const state = createState(map, {}, { fugitive: 0, detectives: [10, 20, 30, 40, 50] });
  const actions = legalActions(state);
  const encoded = encodeActions(actions);
  equal(encoded.length, actions.length);
  assert(encoded.every((a) => a.length === 3 && a[1] >= 0 && a[1] <= 3 && (a[2] === 0 || a[2] === 1)), 'fugitive action');
  assert(edgeList(map).every((e) => e.length === 3 && e[2] >= 0 && e[2] <= 2), 'edge kinds');
  assert(typeof digest(state) === 'string' && digest(state).split('|').length === 9, 'digest fields');
});

test('ai: imitation data is reproducible and well formed', () => {
  const maps = makeMaps({ seed: 2, count: 2, nodeCount: 40 });
  const options = { maps, gamesPerMap: 2, seed: 4, fugitive: 'hide', detective: 'hunt' };
  const records = imitationData(options);
  equal(records, imitationData(options));
  assert(records.length > 20, 'several decisions per game');
  for (const r of records) {
    assert(r.a >= 0 && r.a < r.la.length, 'the label points at a legal action');
    assert(r.z === 0 || r.z === 1, 'outcome');
    assert(r.s === 'f' || r.s === 'd', 'side');
    equal(r.s === 'f', r.p !== 2, 'side matches the phase');
    if (r.s === 'd' && r.lr !== r.fp) equal(r.fp, -1, 'hidden position in a detective record');
    equal(r.dp.length, 5);
  }
  assert(records.some((r) => r.s === 'f') && records.some((r) => r.s === 'd'), 'both sides are recorded');
  equal(toJsonLines(records).trim().split('\n').length, records.length);
});

test('ai: parity data replays to the same digests', () => {
  const maps = makeMaps({ seed: 2, count: 2, nodeCount: 40 });
  const data = parityData({ maps, gamesPerMap: 2, seed: 9 });
  equal(data, parityData({ maps, gamesPerMap: 2, seed: 9 }));
  equal(data.games.length, 4);
  equal(data.edges.length, 2);
  equal(data.features.length, 6);
  equal(data.features.filter((sample) => sample.side === 'fugitive').length, 3);
  equal(data.features.filter((sample) => sample.side === 'detectives').length, 3);
  for (const sample of data.features) {
    const game = data.games[sample.game];
    equal(sample.m, game.m);
    assert(sample.la.length > 0 && sample.step < game.actions.length, 'sample points to a live decision');
  }
  for (const game of data.games) {
    equal(game.digests.length, game.actions.length + 1);
    assert(game.winner === 'fugitive' || game.winner === 'detectives', 'finished');
    assert(game.digests[game.digests.length - 1].includes(game.endReason), 'last digest shows the end');
  }
});
