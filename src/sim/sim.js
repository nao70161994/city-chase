// Bot-versus-bot games and aggregate statistics.

import { createRng, deriveSeed } from '../engine/rng.js';
import { newGame, legalActions, apply, observe, sideToMove } from '../engine/game.js';
import { generateMap } from '../mapgen/generate.js';
import { BOTS } from '../bots/bots.js';

const MAX_STEPS = 10000;

/**
 * Play one game to the end.
 * @returns {{winner:string, endReason:string, rounds:number, fugitiveMoves:number, state:object}}
 */
export function playGame({ map, config = {}, seed = 0, fugitiveBot, detectiveBot, onState }) {
  let state = newGame(map, config, deriveSeed(seed, 0));
  const fugitiveRng = createRng(deriveSeed(seed, 1));
  const detectiveRng = createRng(deriveSeed(seed, 2));
  const publicHistory = detectiveBot.needsPublicHistory ? [] : null;
  if (onState) onState(state);
  for (let step = 0; state.phase !== 'over'; step++) {
    if (step > MAX_STEPS) throw new Error('game did not terminate');
    const side = sideToMove(state);
    const actions = legalActions(state);
    const view = observe(state, side);
    if (publicHistory) publicHistory.push(side === 'detectives' ? view : observe(state, 'detectives'));
    const action =
      side === 'fugitive' ? fugitiveBot(view, actions, fugitiveRng) : detectiveBot(view, actions, detectiveRng, publicHistory);
    state = apply(state, action);
    if (onState) onState(state);
  }
  return {
    winner: state.winner,
    endReason: state.endReason,
    rounds: state.round,
    fugitiveMoves: state.fugitive.log.length,
    state,
  };
}

/**
 * Play many games over several generated maps.
 * @param {{maps?:number, gamesPerMap?:number, seed?:number, fugitive?:string, detective?:string,
 *          mapParams?:object, config?:object}} options
 */
export function runSeries(options = {}) {
  const {
    maps = 5,
    gamesPerMap = 40,
    seed = 1,
    fugitive = 'hide',
    detective = 'hunt',
    mapParams = {},
    config = {},
  } = options;
  const perMap = [];
  const reasons = {};
  let fugitiveWins = 0;
  let total = 0;
  let roundSum = 0;
  let captureRoundSum = 0;
  let captures = 0;
  for (let m = 0; m < maps; m++) {
    const mapSeed = deriveSeed(seed, 1000 + m);
    const map = generateMap(mapSeed, mapParams);
    let wins = 0;
    for (let g = 0; g < gamesPerMap; g++) {
      const result = playGame({
        map,
        config,
        seed: deriveSeed(mapSeed, g),
        fugitiveBot: BOTS[fugitive],
        detectiveBot: BOTS[detective],
      });
      total++;
      roundSum += result.rounds;
      reasons[result.endReason] = (reasons[result.endReason] || 0) + 1;
      if (result.winner === 'fugitive') {
        wins++;
        fugitiveWins++;
      } else if (result.endReason === 'captured') {
        captures++;
        captureRoundSum += result.rounds;
      }
    }
    perMap.push({ mapSeed, fugitiveWinRate: wins / gamesPerMap });
  }
  return {
    fugitive,
    detective,
    games: total,
    fugitiveWinRate: fugitiveWins / total,
    averageRounds: roundSum / total,
    averageCaptureRound: captures ? captureRoundSum / captures : null,
    reasons,
    perMap,
  };
}
