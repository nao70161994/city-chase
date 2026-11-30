// Random city map generation. See docs/map-generation.md.

import { createRng, deriveSeed } from '../engine/rng.js';
import { isConnected } from '../engine/graph.js';

export const DEFAULT_MAP_PARAMS = {
  nodeCount: 199,
  taxiDegree: 3.2,
  busRatio: 0.3,
  busDegree: 2.6,
  metroRatio: 0.08,
  metroDegree: 2.2,
  startCandidates: 18,
  maxDeadEndRatio: 0.05,
};

const WIDTH = 4 / 3;
const HEIGHT = 1;
const MAX_ATTEMPTS = 50;

/**
 * Generate a map. Same seed and params always give the same map.
 * @param {number} seed
 * @param {Partial<typeof DEFAULT_MAP_PARAMS>} [overrides]
 */
export function generateMap(seed, overrides = {}) {
  const params = { ...DEFAULT_MAP_PARAMS, ...overrides };
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const map = tryGenerate(seed, attempt, params);
    if (validateMap(map, params).length === 0) return map;
  }
  throw new Error(`map generation failed for seed ${seed}`);
}

function tryGenerate(seed, attempt, params) {
  const rng = createRng(deriveSeed(seed, attempt));
  const n = params.nodeCount;
  const pts = placePoints(rng, n);
  const all = pts.map((_, i) => i);

  // Taxi: Gabriel graph over all nodes, thinned, keeping the spanning tree.
  const taxiFull = gabrielEdges(pts, all);
  const taxi = thin(taxiFull, spanningTree(all, taxiFull), n, params.taxiDegree, rng);

  // Bus: well-spaced subset of nodes, same construction.
  const busStops = selectSpaced(rng, pts, all, Math.max(2, Math.round(n * params.busRatio)));
  const busFull = gabrielEdges(pts, busStops);
  const bus = thin(busFull, spanningTree(busStops, busFull), busStops.length, params.busDegree, rng);

  // Metro: well-spaced subset of bus stops, spanning tree plus a few short edges.
  const metroCount = Math.min(busStops.length, Math.max(2, Math.round(n * params.metroRatio)));
  const metroStops = selectSpaced(rng, pts, busStops, metroCount);
  const metroFull = gabrielEdges(pts, metroStops);
  const metroTree = spanningTree(metroStops, metroFull);
  const metro = grow(metroFull, metroTree, metroStops.length, params.metroDegree);

  const starts = selectSpaced(rng, pts, all, Math.min(n, params.startCandidates));

  const edges = [
    ...taxi.map((e) => ({ a: e.a, b: e.b, mode: 'taxi' })),
    ...bus.map((e) => ({ a: e.a, b: e.b, mode: 'bus' })),
    ...metro.map((e) => ({ a: e.a, b: e.b, mode: 'metro' })),
  ];
  return {
    seed,
    nodes: pts.map((p, id) => ({ id, x: round4(p.x), y: round4(p.y) })),
    edges,
    busStops: busStops.slice().sort((a, b) => a - b),
    metroStops: metroStops.slice().sort((a, b) => a - b),
    starts: starts.slice().sort((a, b) => a - b),
  };
}

function round4(v) {
  return Math.round(v * 10000) / 10000;
}

/** Scatter n points with a minimum spacing that relaxes when placement stalls. */
function placePoints(rng, n) {
  let minDist = 0.8 * Math.sqrt((WIDTH * HEIGHT) / n);
  const pts = [];
  let fails = 0;
  while (pts.length < n) {
    const p = { x: rng.next() * WIDTH, y: rng.next() * HEIGHT };
    const min2 = minDist * minDist;
    let ok = true;
    for (const q of pts) {
      if (dist2(p, q) < min2) {
        ok = false;
        break;
      }
    }
    if (ok) {
      pts.push(p);
      fails = 0;
    } else if (++fails > 200) {
      minDist *= 0.95;
      fails = 0;
    }
  }
  return pts;
}

function dist2(p, q) {
  const dx = p.x - q.x;
  const dy = p.y - q.y;
  return dx * dx + dy * dy;
}

/**
 * Gabriel graph over the given node ids: an edge joins A and B when no other
 * point lies inside the circle with diameter AB. Planar and connected.
 */
function gabrielEdges(pts, ids) {
  const edges = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = pts[ids[i]];
      const b = pts[ids[j]];
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const r2 = dist2(a, b) / 4;
      let empty = true;
      for (let k = 0; k < ids.length; k++) {
        if (k === i || k === j) continue;
        if (dist2(pts[ids[k]], mid) < r2) {
          empty = false;
          break;
        }
      }
      if (empty) {
        const lo = Math.min(ids[i], ids[j]);
        const hi = Math.max(ids[i], ids[j]);
        edges.push({ a: lo, b: hi, len: Math.sqrt(dist2(a, b)) });
      }
    }
  }
  return edges;
}

/** Minimum spanning tree (Kruskal). Returns the set of chosen edge objects. */
function spanningTree(ids, edges) {
  const parent = new Map(ids.map((id) => [id, id]));
  const find = (x) => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  const tree = new Set();
  const sorted = edges.slice().sort((p, q) => p.len - q.len || p.a - q.a || p.b - q.b);
  for (const e of sorted) {
    const ra = find(e.a);
    const rb = find(e.b);
    if (ra !== rb) {
      parent.set(ra, rb);
      tree.add(e);
    }
  }
  return tree;
}

/**
 * Remove non-tree edges, longer ones first (with jitter), until the average
 * degree reaches the target. Never creates a new dead end.
 */
function thin(edges, tree, nodeCount, targetDegree, rng) {
  const degree = new Map();
  for (const e of edges) {
    degree.set(e.a, (degree.get(e.a) || 0) + 1);
    degree.set(e.b, (degree.get(e.b) || 0) + 1);
  }
  const removable = edges
    .filter((e) => !tree.has(e))
    .map((e) => ({ e, weight: e.len * (0.7 + 0.6 * rng.next()) }))
    .sort((p, q) => q.weight - p.weight);
  const removed = new Set();
  let count = edges.length;
  for (const { e } of removable) {
    if ((2 * count) / nodeCount <= targetDegree) break;
    if (degree.get(e.a) <= 2 || degree.get(e.b) <= 2) continue;
    removed.add(e);
    degree.set(e.a, degree.get(e.a) - 1);
    degree.set(e.b, degree.get(e.b) - 1);
    count--;
  }
  return edges.filter((e) => !removed.has(e));
}

/** Start from the tree and add the shortest remaining edges up to the target degree. */
function grow(edges, tree, nodeCount, targetDegree) {
  const out = edges.filter((e) => tree.has(e));
  const rest = edges.filter((e) => !tree.has(e)).sort((p, q) => p.len - q.len || p.a - q.a || p.b - q.b);
  for (const e of rest) {
    if ((2 * out.length) / nodeCount >= targetDegree) break;
    out.push(e);
  }
  return out;
}

/** Pick `count` ids that are far apart: best of a few random candidates each step. */
function selectSpaced(rng, pts, ids, count) {
  const first = rng.pick(ids);
  const chosen = [first];
  const taken = new Set(chosen);
  const minD = new Map(ids.map((id) => [id, dist2(pts[id], pts[first])]));
  while (chosen.length < count) {
    const pool = ids.filter((id) => !taken.has(id));
    let best = -1;
    for (let s = 0; s < 6; s++) {
      const cand = rng.pick(pool);
      if (best < 0 || minD.get(cand) > minD.get(best)) best = cand;
    }
    chosen.push(best);
    taken.add(best);
    for (const id of ids) {
      const d = dist2(pts[id], pts[best]);
      if (d < minD.get(id)) minD.set(id, d);
    }
  }
  return chosen;
}

/**
 * Check a map against the structural requirements.
 * @returns {string[]} list of problems (empty when valid)
 */
export function validateMap(map, overrides = {}) {
  const params = { ...DEFAULT_MAP_PARAMS, ...overrides };
  const problems = [];
  const all = map.nodes.map((nd) => nd.id);
  const byMode = (mode) => map.edges.filter((e) => e.mode === mode);

  const taxi = byMode('taxi');
  if (!isConnected(all, taxi)) problems.push('taxi network is not connected');
  const degree = new Array(all.length).fill(0);
  for (const e of taxi) {
    degree[e.a]++;
    degree[e.b]++;
  }
  if (degree.some((d) => d === 0)) problems.push('isolated node');
  const deadEnds = degree.filter((d) => d === 1).length;
  if (deadEnds > params.maxDeadEndRatio * all.length) problems.push(`too many dead ends: ${deadEnds}`);

  if (!isConnected(map.busStops, byMode('bus'))) problems.push('bus network is not connected');
  if (!isConnected(map.metroStops, byMode('metro'))) problems.push('metro network is not connected');
  const busSet = new Set(map.busStops);
  if (!map.metroStops.every((id) => busSet.has(id))) problems.push('metro stop without bus stop');
  if (map.starts.length < Math.min(all.length, params.startCandidates)) problems.push('not enough start candidates');
  return problems;
}
