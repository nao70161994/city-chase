// Node runner: npm test
import { runAll } from './all.js';

const results = await runAll();
for (const r of results) {
  console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name} (${r.ms} ms)`);
  if (!r.ok) console.log(`     ${r.error.split('\n').join('\n     ')}`);
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
