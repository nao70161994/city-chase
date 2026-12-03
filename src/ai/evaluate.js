// Evaluation and training maps use different seed ranges. Evaluation is versioned
// so runs remain paired even when model architectures and training seeds change.
import { BOTS } from '../bots/bots.js';
import { createRng, deriveSeed } from '../engine/rng.js';
import { generateMap } from '../mapgen/generate.js';
import { playGame } from '../sim/sim.js';

export const EVALUATION_VERSION = 1;
export const EVALUATION_MAPS = 24;
export const CONFIRMATION_MAPS = 48;
const REPLICATION_MAPS = 144;
export const GAMES_PER_MAP = 6;
const SIDES = ['fugitive', 'detectives'];
const SIZES = [60, 120, 199];
const SEED_LIMIT = 0x40000000;
const BASELINE = { fugitive: BOTS.search, detectives: BOTS.ambush };
const EVALUATION_SIZES = {
  validation: EVALUATION_MAPS, selection: EVALUATION_MAPS, test: EVALUATION_MAPS,
  confirmation: CONFIRMATION_MAPS, finalist: CONFIRMATION_MAPS,
  replication: REPLICATION_MAPS,
};

export function evaluationMapCount(split) {
  if (!Object.hasOwn(EVALUATION_SIZES, split)) throw new RangeError('invalid evaluation split');
  return EVALUATION_SIZES[split];
}

export function mapSpec(split, index) {
  const namespaces = {
    train: 0, validation: SEED_LIMIT, selection: SEED_LIMIT + SEED_LIMIT / 2, test: 2 * SEED_LIMIT,
    confirmation: 3 * SEED_LIMIT, finalist: 3 * SEED_LIMIT + SEED_LIMIT / 2,
    replication: 3 * SEED_LIMIT + 3 * SEED_LIMIT / 4,
  };
  const partitioned = ['validation', 'selection', 'confirmation', 'finalist'].includes(split);
  const limit = split === 'finalist' || split === 'replication' ? SEED_LIMIT / 4
    : partitioned ? SEED_LIMIT / 2 : SEED_LIMIT;
  if (!Object.hasOwn(namespaces, split) || !Number.isInteger(index) || index < 0 || index >= limit) {
    throw new RangeError('invalid map split or index');
  }
  return { seed: namespaces[split] + index, nodeCount: SIZES[index % SIZES.length] };
}

export function pairedInterval(maps, side, draws = 5000) {
  const rng = createRng(deriveSeed(EVALUATION_VERSION, 31));
  const strata = SIZES.map((size) => maps.filter((map) => map.nodeCount === size)).filter((rows) => rows.length);
  const shifts = [];
  for (let i = 0; i < draws; i++) {
    let sum = 0;
    let games = 0;
    for (const rows of strata) {
      for (let j = 0; j < rows.length; j++) {
        const row = rng.pick(rows);
        sum += row[side].modelWins - row[side].baselineWins;
        games += row.games;
      }
    }
    shifts.push(sum / games);
  }
  shifts.sort((a, b) => a - b);
  return [shifts[Math.floor(draws * .025)], shifts[Math.floor(draws * .975)]];
}

function measure(bot, times) {
  const measured = (view, actions, rng, history) => {
    const start = performance.now();
    const action = bot(view, actions, rng, history);
    times.push(performance.now() - start);
    return action;
  };
  measured.needsPublicHistory = bot.needsPublicHistory;
  return measured;
}

function latency(times) {
  const sorted = times.slice().sort((a, b) => a - b);
  const percentile = (q) => sorted[Math.ceil(q * sorted.length) - 1] ?? null;
  return { decisions: sorted.length, median: percentile(.5), p95: percentile(.95) };
}

export function evaluateModels(models, {
  split = 'test', mapCount = evaluationMapCount(split), gamesPerMap = GAMES_PER_MAP,
  baseline = BASELINE, onMap, completed = [], onCheckpoint, mapOffset = 0,
} = {}) {
  const splitMaps = evaluationMapCount(split);
  if (!Number.isInteger(mapCount) || mapCount < 1 || mapCount > splitMaps ||
      !Number.isInteger(gamesPerMap) || gamesPerMap < 1 || gamesPerMap > GAMES_PER_MAP ||
      !Number.isInteger(mapOffset) || mapOffset < 0 || mapOffset + mapCount > splitMaps) {
    throw new RangeError('invalid evaluation split or size');
  }
  if (!Array.isArray(completed) || completed.length > mapCount) throw new RangeError('invalid evaluation checkpoint');
  const results = completed.slice();
  const maps = [];
  for (let index = 0; index < mapCount; index++) {
    const { seed: mapSeed, nodeCount } = mapSpec(split, index + mapOffset);
    if (completed[index]) {
      const { row } = completed[index];
      if (row.mapSeed !== mapSeed || row.nodeCount !== nodeCount || row.games !== gamesPerMap) {
        throw new RangeError('evaluation checkpoint does not match map schedule');
      }
      maps.push(row);
      continue;
    }
    const baselineTime = { fugitive: [], detectives: [] };
    const modelTime = { fugitive: [], detectives: [] };
    const map = generateMap(mapSeed, { nodeCount });
    const row = {
      mapSeed, nodeCount, games: gamesPerMap,
      fugitive: { modelWins: 0, baselineWins: 0 },
      detectives: { modelWins: 0, baselineWins: 0 },
    };
    for (let game = 0; game < gamesPerMap; game++) {
      const seed = deriveSeed(mapSeed, game);
      const match = (fugitiveBot, detectiveBot) => playGame({ map, seed, fugitiveBot, detectiveBot }).winner;
      const control = match(measure(baseline.fugitive, baselineTime.fugitive),
        measure(baseline.detectives, baselineTime.detectives));
      for (const side of SIDES) {
        const tested = measure(models[side], modelTime[side]);
        const winner = side === 'fugitive' ? match(tested, baseline.detectives) : match(baseline.fugitive, tested);
        row[side].baselineWins += Number(control === side);
        row[side].modelWins += Number(winner === side);
      }
    }
    maps.push(row);
    results[index] = { row, baselineTime, modelTime };
    onCheckpoint?.(results);
    onMap?.(row);
  }

  const summaries = {};
  for (const side of SIDES) {
    const games = mapCount * gamesPerMap;
    const baselineWins = maps.reduce((sum, m) => sum + m[side].baselineWins, 0);
    const modelWins = maps.reduce((sum, m) => sum + m[side].modelWins, 0);
    summaries[side] = {
      games, baselineWins, modelWins,
      baselineWinRate: baselineWins / games, modelWinRate: modelWins / games,
      difference: (modelWins - baselineWins) / games,
      differenceCI95: pairedInterval(maps, side),
      baselineMilliseconds: latency(results.flatMap(({ baselineTime }) => baselineTime[side])),
      modelMilliseconds: latency(results.flatMap(({ modelTime }) => modelTime[side])),
    };
  }
  const heldOut = ['test', 'confirmation', 'finalist', 'replication'].includes(split);
  const full = heldOut && mapCount === splitMaps && gamesPerMap === GAMES_PER_MAP && baseline === BASELINE;
  return {
    protocol: EVALUATION_VERSION, split, full, maps, sides: summaries,
    passed: full && SIDES.every((side) => summaries[side].differenceCI95[0] > 0),
  };
}
