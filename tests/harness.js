// Tiny test harness with no dependencies. Runs in Node and in the browser.

const tests = [];

export function test(name, fn) {
  tests.push({ name, fn });
}

export function assert(condition, message = 'assertion failed') {
  if (!condition) throw new Error(message);
}

export function equal(actual, expected, message = 'values differ') {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${message}: got ${a}, expected ${e}`);
}

export function throws(fn, message = 'expected an error') {
  try {
    fn();
  } catch {
    return;
  }
  throw new Error(message);
}

export async function runAll() {
  const results = [];
  for (const t of tests) {
    const started = Date.now();
    try {
      await t.fn();
      results.push({ name: t.name, ok: true, ms: Date.now() - started });
    } catch (err) {
      results.push({ name: t.name, ok: false, ms: Date.now() - started, error: String((err && err.stack) || err) });
    }
  }
  return results;
}
