// Registers every test file. Used by both the Node and the browser runner.
import './engine.test.js';
import './mapgen.test.js';
import './playout.test.js';
import './online.test.js';
import './ai.test.js';

export { runAll } from './harness.js';
