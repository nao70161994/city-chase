// Node entry point: node src/sim/cli.js [maps] [gamesPerMap] [fugitiveBot] [detectiveBot] [nodeCount]
import { runSeries } from './sim.js';

const [maps = '5', gamesPerMap = '40', fugitive = 'evade', detective = 'chase', nodeCount = '199'] =
  process.argv.slice(2);

const started = Date.now();
const result = runSeries({
  maps: Number(maps),
  gamesPerMap: Number(gamesPerMap),
  fugitive,
  detective,
  mapParams: { nodeCount: Number(nodeCount) },
});
console.log(JSON.stringify(result, null, 2));
console.log(`elapsed: ${Date.now() - started} ms`);
