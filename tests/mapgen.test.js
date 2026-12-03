import { test, assert, equal } from './harness.js';
import { createRng, deriveSeed } from '../src/engine/rng.js';
import { generateMap, validateMap, DEFAULT_MAP_PARAMS } from '../src/mapgen/generate.js';
import { getGraph, distances } from '../src/engine/graph.js';

test('rng: same seed gives the same sequence', () => {
  const a = createRng(42);
  const b = createRng(42);
  const c = createRng(43);
  const seqA = [a.next(), a.next(), a.next()];
  equal(seqA, [b.next(), b.next(), b.next()]);
  assert(seqA[0] !== c.next(), 'different seeds differ');
  assert(seqA.every((v) => v >= 0 && v < 1), 'values are in [0, 1)');
  assert(deriveSeed(1, 0) !== deriveSeed(1, 1), 'derived seeds differ');
});

test('rng: a copied stream starts at the same point and advances independently', () => {
  const sequence = createRng(27);
  sequence.next();
  const trial = sequence.copy();
  const expected = sequence.copy().next();
  equal(trial.next(), expected);
  trial.next();
  equal(sequence.next(), expected);
});

test('mapgen: same seed gives the same map', () => {
  equal(generateMap(7, { nodeCount: 80 }), generateMap(7, { nodeCount: 80 }));
  const other = generateMap(8, { nodeCount: 80 });
  assert(JSON.stringify(other) !== JSON.stringify(generateMap(7, { nodeCount: 80 })), 'seeds differ');
});

function segmentsCross(p1, p2, p3, p4) {
  const orient = (a, b, c) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  return orient(p1, p2, p3) * orient(p1, p2, p4) < 0 && orient(p3, p4, p1) * orient(p3, p4, p2) < 0;
}

test('mapgen: default-size maps meet the structural requirements', () => {
  for (const seed of [1, 2, 3]) {
    const map = generateMap(seed);
    equal(map.nodes.length, DEFAULT_MAP_PARAMS.nodeCount);
    equal(validateMap(map), []);

    const taxi = map.edges.filter((e) => e.mode === 'taxi');
    for (let i = 0; i < taxi.length; i++) {
      for (let j = i + 1; j < taxi.length; j++) {
        const e = taxi[i];
        const f = taxi[j];
        if (e.a === f.a || e.a === f.b || e.b === f.a || e.b === f.b) continue;
        assert(
          !segmentsCross(map.nodes[e.a], map.nodes[e.b], map.nodes[f.a], map.nodes[f.b]),
          `taxi edges cross on seed ${seed}`,
        );
      }
    }

    const degree = (2 * taxi.length) / map.nodes.length;
    assert(degree > 2.5 && degree < 4, `taxi degree out of range: ${degree}`);
    const busTarget = DEFAULT_MAP_PARAMS.nodeCount * DEFAULT_MAP_PARAMS.busRatio;
    assert(Math.abs(map.busStops.length - busTarget) <= busTarget * 0.2, 'bus stop count');
    equal(map.starts.length, DEFAULT_MAP_PARAMS.startCandidates);
    assert(map.edges.every((e) => e.a < e.b), 'edges are stored with a < b');

    const dist = distances(map);
    assert(dist[0].every((d) => d >= 0), 'every station is reachable');
    const { adj } = getGraph(map);
    const busSet = new Set(map.busStops);
    assert(adj.bus.every((list, id) => list.length === 0 || busSet.has(id)), 'bus edges only at bus stops');
  }
});

test('mapgen: small and large maps can be generated', () => {
  for (const nodeCount of [40, 120, 300]) {
    const map = generateMap(11, { nodeCount });
    equal(map.nodes.length, nodeCount);
    equal(validateMap(map, { nodeCount }), []);
  }
});
