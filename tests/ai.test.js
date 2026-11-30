import { test, assert, equal } from './harness.js';
import { createState, observe, legalActions } from '../src/engine/game.js';
import { generateMap } from '../src/mapgen/generate.js';
import { features, rawRecord, encodeActions, digest, edgeList, NODE_FEATURES, GLOBAL_FEATURES } from '../src/ai/encode.js';
import { makeMaps, imitationData, parityData, toJsonLines } from '../src/ai/dataset.js';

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
  assert(typeof digest(state) === 'string' && digest(state).split('|').length === 8, 'digest fields');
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
  assert(data.features.length > 0, 'feature samples exist');
  for (const game of data.games) {
    equal(game.digests.length, game.actions.length + 1);
    assert(game.winner === 'fugitive' || game.winner === 'detectives', 'finished');
    assert(game.digests[game.digests.length - 1].includes(game.endReason), 'last digest shows the end');
  }
});
