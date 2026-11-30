// Adjacency lists and shortest-path distances for a GameMap.

export const MODES = ['taxi', 'bus', 'metro'];

const cache = new WeakMap();

/**
 * @param {{nodes: {id:number}[], edges: {a:number,b:number,mode:string}[]}} map
 * @returns {{n:number, adj:Record<string, number[][]>, any:number[][], dist:(Int16Array[]|null)}}
 */
export function getGraph(map) {
  let g = cache.get(map);
  if (!g) {
    g = build(map);
    cache.set(map, g);
  }
  return g;
}

function build(map) {
  const n = map.nodes.length;
  const adj = {};
  for (const m of MODES) adj[m] = Array.from({ length: n }, () => []);
  for (const e of map.edges) {
    adj[e.mode][e.a].push(e.b);
    adj[e.mode][e.b].push(e.a);
  }
  const any = Array.from({ length: n }, (_, i) => {
    const s = new Set();
    for (const m of MODES) for (const v of adj[m][i]) s.add(v);
    return [...s].sort((x, y) => x - y);
  });
  for (const m of MODES) for (const list of adj[m]) list.sort((x, y) => x - y);
  return { n, adj, any, dist: null };
}

/** BFS distances from one node over the given adjacency. Unreachable = -1. */
export function bfs(adjacency, start) {
  const dist = new Int16Array(adjacency.length).fill(-1);
  dist[start] = 0;
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    const u = queue[head];
    for (const v of adjacency[u]) {
      if (dist[v] < 0) {
        dist[v] = dist[u] + 1;
        queue.push(v);
      }
    }
  }
  return dist;
}

/** All-pairs distances over all transport modes combined (number of moves). */
export function distances(map) {
  const g = getGraph(map);
  if (!g.dist) g.dist = g.any.map((_, i) => bfs(g.any, i));
  return g.dist;
}

/** True if every listed node is reachable from the first through the edges. */
export function isConnected(nodeIds, edges) {
  if (nodeIds.length === 0) return true;
  const adjacency = new Map(nodeIds.map((id) => [id, []]));
  for (const e of edges) {
    adjacency.get(e.a).push(e.b);
    adjacency.get(e.b).push(e.a);
  }
  const seen = new Set([nodeIds[0]]);
  const stack = [nodeIds[0]];
  while (stack.length) {
    const u = stack.pop();
    for (const v of adjacency.get(u)) {
      if (!seen.has(v)) {
        seen.add(v);
        stack.push(v);
      }
    }
  }
  return seen.size === nodeIds.length;
}
