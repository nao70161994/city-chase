import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { evaluationMapCount, evaluateModels } from './evaluate.js';
import { evaluationModels } from './evaluation-models.js';

if (!isMainThread) {
  const models = evaluationModels(workerData.weights, workerData.chosen, workerData.valueWeights);
  parentPort.on('message', (mapOffset) => {
    evaluateModels(models, {
      ...workerData.options, mapCount: 1, mapOffset,
      onCheckpoint: ([result]) => parentPort.postMessage(result),
    });
  });
}

export async function evaluateInParallel(weights, chosen, options, jobs, valueWeights) {
  const { split, mapCount = evaluationMapCount(split), gamesPerMap, completed, onMap, onCheckpoint } = options;
  // Store each map at its schedule index, including maps finished out of order.
  const results = completed.slice();
  const remaining = Array.from({ length: mapCount }, (_, index) => index).filter((index) => !completed[index]);
  let next = 0;
  const workers = [];
  try {
    await Promise.all(Array.from({ length: Math.min(jobs, remaining.length) }, () => new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: { weights, chosen, valueWeights, options: { split, gamesPerMap } } });
      workers.push(worker);
      worker.on('error', reject);
      worker.on('exit', (code) => reject(new Error(`evaluation worker stopped (${code})`)));
      let assigned;
      function dispatch() {
        if (next >= remaining.length) {
          resolve();
          return;
        }
        assigned = remaining[next++];
        worker.postMessage(assigned);
      }
      worker.on('message', (result) => {
        try {
          results[assigned] = result;
          onCheckpoint?.(results);
          onMap?.(result.row);
          dispatch();
        } catch (error) {
          reject(error);
        }
      });
      dispatch();
    })));
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
  return evaluateModels(evaluationModels(weights, chosen, valueWeights), { ...options, completed: results });
}
