// Builds the files used for training outside this repository. See docs/ai.md 6.

import { createRng, deriveSeed } from '../engine/rng.js';
import { newGame, legalActions, apply, observe, sideToMove } from '../engine/game.js';
import { generateMap } from '../mapgen/generate.js';
import { BOTS } from '../bots/bots.js';
import { rawRecord, encodeActions, digest, features, edgeList } from './encode.js';

/** A reproducible list of maps. */
export function makeMaps({ seed = 1, count = 10, nodeCount = 199 } = {}) {
  return Array.from({ length: count }, (_, i) => generateMap(deriveSeed(seed, 5000 + i), { nodeCount }));
}

const sameAction = (a, b) =>
  a.by === b.by && a.to === b.to && a.ticket === b.ticket && !!a.double === !!b.double && a.index === b.index;

/**
 * Imitation data: one record per decision, labelled with the teacher's choice.
 * The game itself sometimes follows a random move instead, so that the
 * records cover positions the teachers would not reach on their own.
 * @returns {object[]} records (docs/ai.md 6.2)
 */
export function imitationData(options = {}) {
  const { maps, gamesPerMap = 5, seed = 1, fugitive = 'search', detective = 'ambush', epsilon = 0.1, onProgress } = options;
  const records = [];
  maps.forEach((map, m) => {
    for (let g = 0; g < gamesPerMap; g++) {
      const gameSeed = deriveSeed(deriveSeed(seed, m), g);
      const rng = createRng(deriveSeed(gameSeed, 1));
      const noise = createRng(deriveSeed(gameSeed, 2));
      let state = newGame(map, {}, gameSeed);
      const first = records.length;
      while (state.phase !== 'over') {
        const side = sideToMove(state);
        const view = observe(state, side);
        const actions = legalActions(state);
        const choice = BOTS[side === 'fugitive' ? fugitive : detective](view, actions, rng);
        records.push({
          m,
          ...rawRecord(view, side),
          la: encodeActions(actions),
          a: actions.findIndex((x) => sameAction(x, choice)),
          z: 0,
        });
        state = apply(state, noise.next() < epsilon ? noise.pick(actions) : choice);
      }
      const z = state.winner === 'fugitive' ? 1 : 0;
      for (let i = first; i < records.length; i++) records[i].z = z;
      if (onProgress) onProgress({ map: m, game: g, records: records.length });
    }
  });
  return records;
}

/**
 * Data for checking another implementation of the rules and of the features
 * against this one (docs/ai.md 6.3). Uses random play to reach every rule.
 */
export function parityData({ maps, gamesPerMap = 3, seed = 1, featureSamples = 6 } = {}) {
  const games = [];
  const samples = [];
  const sampled = { fugitive: 0, detectives: 0 };
  const decisions = { fugitive: 0, detectives: 0 };
  maps.forEach((map, m) => {
    for (let g = 0; g < gamesPerMap; g++) {
      const gameSeed = deriveSeed(deriveSeed(seed, 100 + m), g);
      const rng = createRng(deriveSeed(gameSeed, 1));
      let state = newGame(map, {}, gameSeed);
      const actions = [];
      const digests = [digest(state)];
      let step = 0;
      while (state.phase !== 'over') {
        const side = sideToMove(state);
        const actionsForStep = legalActions(state);
        const quota = side === 'fugitive' ? Math.ceil(featureSamples / 2) : Math.floor(featureSamples / 2);
        const decision = decisions[side]++;
        if (sampled[side] < quota && decision % 3 === 0) {
          const view = observe(state, side);
          samples.push({
            m, game: games.length, step, side, record: rawRecord(view, side),
            la: encodeActions(actionsForStep), ...features(view, side),
          });
          sampled[side]++;
        }
        const action = rng.pick(actionsForStep);
        actions.push(action);
        state = apply(state, action);
        digests.push(digest(state));
        step++;
      }
      games.push({ m, seed: gameSeed, actions, digests, winner: state.winner, endReason: state.endReason, rounds: state.round });
    }
  });
  return { edges: maps.map(edgeList), games, features: samples };
}

/** Text for a .jsonl file: one JSON document per line. */
export function toJsonLines(records) {
  return records.map((r) => JSON.stringify(r)).join('\n') + '\n';
}
