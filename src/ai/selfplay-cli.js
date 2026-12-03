import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { EVALUATION_VERSION, EVALUATION_MAPS, evaluateModels } from './evaluate.js';
import { evaluationModels } from './evaluation-models.js';
import { refineDetectives } from './gradient.js';
import { trainValue } from './value.js';
import { evaluateInParallel } from './evaluate-parallel.js';
import { initialCheckpoint, trainGeneration, TRAINING_VERSION } from './selfplay.js';

const [command, file, ...args] = process.argv.slice(2);
const { values } = parseArgs({
  args,
  options: {
    generations: { type: 'string', default: '1' },
    population: { type: 'string', default: '12' },
    games: { type: 'string' },
    seed: { type: 'string', default: '1' },
    split: { type: 'string', default: 'validation' },
    maps: { type: 'string' },
    strategy: { type: 'string', default: 'linear' },
    'fugitive-strategy': { type: 'string' },
    'detectives-strategy': { type: 'string' },
    jobs: { type: 'string', default: '1' },
    profile: { type: 'string', default: 'mixed' },
    'min-nodes': { type: 'string', default: '60' },
    'learning-rate': { type: 'string', default: '.3' },
    progress: { type: 'boolean' },
    'evaluation-checkpoint': { type: 'string' },
  },
});
if (!file || !['train', 'evaluate', 'train-value', 'refine'].includes(command)) {
  throw new Error('Usage: npm run selfplay -- train|train-value|refine|evaluate CHECKPOINT [--generations N] [--population N] [--games N] [--split validation|selection|test|confirmation|finalist|replication] [--maps N]');
}
let checkpoint;
try {
  checkpoint = JSON.parse(readFileSync(file, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT' || command !== 'train') throw error;
  const seed = Number(values.seed);
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError('seed must be an unsigned 32-bit integer');
  checkpoint = initialCheckpoint(seed);
}
if (checkpoint.version !== TRAINING_VERSION) throw new Error('unsupported checkpoint version');
function saveJson(path, data) {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(data));
  renameSync(temporary, path);
}

if (command === 'train') {
  const generations = Number(values.generations);
  if (!Number.isInteger(generations) || generations < 1) throw new RangeError('generations must be positive');
  for (let i = 0; i < generations; i++) {
    checkpoint = trainGeneration(checkpoint, {
      population: Number(values.population),
      games: Number(values.games ?? 24),
    });
    saveJson(file, checkpoint);
    console.log(JSON.stringify({ generation: checkpoint.generation, ...checkpoint.lastRound }));
  }
} else if (command === 'refine') {
  const result = refineDetectives(checkpoint, {
    batches: Number(values.generations), games: Number(values.games ?? 20),
    minNodes: Number(values['min-nodes']), learningRate: Number(values['learning-rate']),
  });
  saveJson(file, result);
  console.log(JSON.stringify(result.refinement));
} else if (command === 'train-value') {
  const league = values.profile === 'league' ? evaluationModels(checkpoint.weights, {
    fugitive: 'hybrid', detectives: 'countersearch',
  }, checkpoint.value?.weights) : undefined;
  const value = trainValue(checkpoint, Number(values.games ?? 120), values.profile, league);
  saveJson(file, { ...checkpoint, value });
  console.log(JSON.stringify({ generation: checkpoint.generation, ...value }));
} else {
  const chosen = {
    fugitive: values['fugitive-strategy'] ?? values.strategy,
    detectives: values['detectives-strategy'] ?? values.strategy,
  };
  const models = evaluationModels(checkpoint.weights, chosen, checkpoint.value?.weights);
  const options = {
    split: values.split,
    mapCount: values.maps === undefined ? undefined : Number(values.maps),
    gamesPerMap: values.games === undefined ? undefined : Number(values.games),
  };
  const evaluationFile = values['evaluation-checkpoint'];
  const signature = createHash('sha256').update(JSON.stringify({
    protocol: EVALUATION_VERSION, options, chosen, weights: checkpoint.weights, valueWeights: checkpoint.value?.weights,
  })).digest('hex');
  let completed = [];
  if (evaluationFile) {
    if (resolve(evaluationFile) === resolve(file)) throw new Error('evaluation checkpoint needs a separate file');
    try {
      const saved = JSON.parse(readFileSync(evaluationFile, 'utf8'));
      if (saved.signature !== signature) throw new Error('evaluation checkpoint does not match this run');
      completed = saved.completed;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const jobs = Number(values.jobs);
  if (!Number.isInteger(jobs) || jobs < 1 || jobs > EVALUATION_MAPS) throw new RangeError('invalid jobs count');
  const evaluateOptions = {
    ...options, completed,
    onCheckpoint: evaluationFile ? (rows) => saveJson(evaluationFile, { signature, completed: rows }) : undefined,
    onMap: values.progress ? (row) => console.error(JSON.stringify(row)) : undefined,
  };
  const report = jobs === 1 ? evaluateModels(models, evaluateOptions) :
    await evaluateInParallel(checkpoint.weights, chosen, evaluateOptions, jobs, checkpoint.value?.weights);
  console.log(JSON.stringify({ generation: checkpoint.generation, strategies: chosen, ...report }, null, 2));
}
