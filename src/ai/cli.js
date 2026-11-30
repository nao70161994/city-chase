// Node entry point: writes training files into ./data (not committed).
//   node src/ai/cli.js [maps] [gamesPerMap] [nodeCount] [seed]
// Defaults: 20 maps, 10 games per map, 199 stations, seed 1.
import { mkdirSync, writeFileSync } from 'node:fs';
import { makeMaps, imitationData, parityData, toJsonLines } from './dataset.js';

const [count = '20', gamesPerMap = '10', nodeCount = '199', seed = '1'] = process.argv.slice(2);
const started = Date.now();

const maps = makeMaps({ seed: Number(seed), count: Number(count), nodeCount: Number(nodeCount) });
mkdirSync('data', { recursive: true });
writeFileSync('data/maps.json', JSON.stringify(maps));
console.log(`maps.json: ${maps.length} maps`);

const parity = parityData({ maps: maps.slice(0, 3), seed: Number(seed) });
writeFileSync('data/parity.json', JSON.stringify(parity));
console.log(`parity.json: ${parity.games.length} games, ${parity.features.length} feature samples`);

const records = imitationData({
  maps,
  gamesPerMap: Number(gamesPerMap),
  seed: Number(seed),
  onProgress: ({ map, game, records: n }) => {
    if (game === Number(gamesPerMap) - 1) console.log(`map ${map + 1}/${maps.length}: ${n} records`);
  },
});
writeFileSync('data/imitation.jsonl', toJsonLines(records));
console.log(`imitation.jsonl: ${records.length} records, ${Math.round((Date.now() - started) / 1000)} s`);
