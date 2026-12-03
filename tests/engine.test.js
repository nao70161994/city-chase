import { test, assert, equal, throws } from './harness.js';
import { createState, newGame, legalActions, apply, observe, DEFAULT_CONFIG } from '../src/engine/game.js';

// A line of five stations: taxi 0-1-2-3-4, bus 0-2-4, metro 0-4.
const LINE = {
  seed: 0,
  nodes: [0, 1, 2, 3, 4].map((id) => ({ id, x: id, y: 0 })),
  edges: [
    { a: 0, b: 1, mode: 'taxi' },
    { a: 1, b: 2, mode: 'taxi' },
    { a: 2, b: 3, mode: 'taxi' },
    { a: 3, b: 4, mode: 'taxi' },
    { a: 0, b: 2, mode: 'bus' },
    { a: 2, b: 4, mode: 'bus' },
    { a: 0, b: 4, mode: 'metro' },
  ],
};

const has = (actions, want) =>
  actions.some((a) => Object.keys(want).every((k) => a[k] === want[k]) && !!a.double === !!want.double);

test('engine: initial tickets follow the rulebook defaults', () => {
  const s = createState(LINE, {}, { fugitive: 0, detectives: [4] });
  equal(s.fugitive.tickets, { taxi: 4, bus: 3, metro: 3, black: 5, double: 2 });
  equal(s.detectives[0].tickets, { taxi: 10, bus: 8, metro: 4 });
  equal(DEFAULT_CONFIG.revealMoves, [3, 8, 13, 18, 24]);
  equal(s.phase, 'fugitive');
});

test('engine: a new game ends when the fugitive has no opening move', () => {
  const s = newGame({ ...LINE, starts: [0, 1, 2, 3, 4] }, {
    detectives: 1,
    fugitiveTickets: { taxi: 0, bus: 0, metro: 0 },
    blackTickets: 0,
  });
  equal([s.round, s.phase, s.winner, s.endReason], [1, 'over', 'detectives', 'fugitiveStuck']);
  equal(legalActions(s), []);
});

test('engine: fugitive moves first and spends a ticket', () => {
  const s0 = createState(LINE, {}, { fugitive: 1, detectives: [4] });
  const s1 = apply(s0, { by: 'fugitive', to: 0, ticket: 'taxi' });
  equal(s1.fugitive.pos, 0);
  equal(s1.fugitive.tickets.taxi, 3);
  equal(s1.phase, 'detectives');
  equal(s0.fugitive.pos, 1, 'original state must not change');
});

test('engine: a spent detective ticket goes to the fugitive', () => {
  let s = createState(LINE, {}, { fugitive: 1, detectives: [4] });
  s = apply(s, { by: 'fugitive', to: 0, ticket: 'taxi' });
  s = apply(s, { by: 'detective', index: 0, to: 2, ticket: 'bus' });
  equal(s.detectives[0].tickets.bus, 7);
  equal(s.fugitive.tickets.bus, 4);
  equal(s.round, 2);
  equal(s.phase, 'fugitive');
});

test('engine: illegal actions are rejected', () => {
  const s = createState(LINE, {}, { fugitive: 1, detectives: [4] });
  throws(() => apply(s, { by: 'fugitive', to: 3, ticket: 'taxi' }), 'not adjacent');
  throws(() => apply(s, { by: 'fugitive', to: 0, ticket: 'bus' }), 'no bus line there');
  throws(() => apply(s, { by: 'detective', index: 0, to: 3, ticket: 'taxi' }), 'not the detectives turn');
});

test('engine: a detective cannot enter a station held by another detective', () => {
  let s = createState(LINE, {}, { fugitive: 4, detectives: [0, 1] });
  s = apply(s, { by: 'fugitive', to: 3, ticket: 'taxi' });
  const actions = legalActions(s);
  assert(!has(actions, { index: 0, to: 1 }), 'detective 0 must not enter station 1');
  assert(has(actions, { index: 0, to: 2, ticket: 'bus' }), 'bus may pass over the occupied station');
});

test('engine: the fugitive may enter a detective station and is captured', () => {
  const s0 = createState(LINE, {}, { fugitive: 1, detectives: [2] });
  assert(has(legalActions(s0), { to: 2, ticket: 'taxi' }), 'move onto a detective is allowed');
  const s1 = apply(s0, { by: 'fugitive', to: 2, ticket: 'taxi' });
  equal([s1.phase, s1.winner, s1.endReason], ['over', 'detectives', 'captured']);
});

test('engine: a surrounded fugitive can only move into capture', () => {
  const s = createState(LINE, {}, { fugitive: 1, detectives: [0, 2] });
  const targets = [...new Set(legalActions(s).map((a) => a.to))].sort();
  equal(targets, [0, 2]);
});

test('engine: a detective entering the fugitive station wins', () => {
  let s = createState(LINE, {}, { fugitive: 1, detectives: [4] });
  s = apply(s, { by: 'fugitive', to: 2, ticket: 'taxi' });
  s = apply(s, { by: 'detective', index: 0, to: 2, ticket: 'bus' });
  equal([s.winner, s.endReason], ['detectives', 'captured']);
});

test('engine: black ticket works on any line and hides the mode', () => {
  let s = createState(LINE, {}, { fugitive: 0, detectives: [3] });
  s = apply(s, { by: 'fugitive', to: 4, ticket: 'black' });
  equal(s.fugitive.tickets.black, 4);
  equal(s.fugitive.tickets.metro, 3);
  equal(s.fugitive.log[0].ticket, 'black');
});

test('engine: position is revealed on the configured move', () => {
  let s = createState(LINE, { revealMoves: [2] }, { fugitive: 0, detectives: [4] });
  s = apply(s, { by: 'fugitive', to: 1, ticket: 'taxi' });
  equal(observe(s, 'detectives').fugitive.pos, null);
  equal(observe(s, 'detectives').fugitive.log[0].to, null);
  s = apply(s, { by: 'detective', index: 0, to: 3, ticket: 'taxi' });
  s = apply(s, { by: 'fugitive', to: 0, ticket: 'taxi' });
  const view = observe(s, 'detectives');
  equal(view.fugitive.pos, 0);
  equal(view.fugitive.log[1], { ticket: 'taxi', to: 0, revealed: true });
  equal(view.belief, [0]);
  equal(observe(s, 'fugitive').fugitive.log[0].to, 1, 'the fugitive sees the whole log');
});

test('engine: double move takes two moves and two tickets', () => {
  let s = createState(LINE, {}, { fugitive: 0, detectives: [4] });
  s = apply(s, { by: 'fugitive', to: 1, ticket: 'taxi', double: true });
  equal(s.phase, 'fugitiveSecond');
  equal(s.fugitive.tickets.double, 1);
  assert(!legalActions(s).some((a) => a.double), 'no nested double move');
  s = apply(s, { by: 'fugitive', to: 2, ticket: 'taxi' });
  equal(s.phase, 'detectives');
  equal(s.fugitive.log.length, 2);
  equal(s.fugitive.tickets.taxi, 2);
});

test('engine: a double move reveals the part that falls on the reveal number', () => {
  // Second part is move 2 -> revealed; first part stays hidden.
  let s = createState(LINE, { revealMoves: [2] }, { fugitive: 0, detectives: [4] });
  s = apply(s, { by: 'fugitive', to: 1, ticket: 'taxi', double: true });
  equal(observe(s, 'detectives').fugitive.pos, null);
  s = apply(s, { by: 'fugitive', to: 2, ticket: 'taxi' });
  let view = observe(s, 'detectives');
  equal(view.fugitive.pos, 2);
  equal(view.fugitive.log.map((e) => e.to), [null, 2]);

  // First part is move 1 -> revealed, then the fugitive hides again.
  s = createState(LINE, { revealMoves: [1] }, { fugitive: 0, detectives: [4] });
  s = apply(s, { by: 'fugitive', to: 1, ticket: 'taxi', double: true });
  equal(observe(s, 'detectives').fugitive.pos, 1);
  s = apply(s, { by: 'fugitive', to: 2, ticket: 'taxi' });
  view = observe(s, 'detectives');
  equal(view.fugitive.pos, null);
  equal(view.fugitive.log.map((e) => e.to), [1, null]);
});

test('engine: capture on the first part of a double move ends the game', () => {
  let s = createState(LINE, {}, { fugitive: 1, detectives: [2] });
  s = apply(s, { by: 'fugitive', to: 2, ticket: 'taxi', double: true });
  equal([s.phase, s.winner], ['over', 'detectives']);
});

test('engine: the fugitive wins by surviving the last round', () => {
  // One ticket per detective -> the round limit is 1.
  const config = { detectiveTickets: { taxi: 1, bus: 0, metro: 0 } };
  let s = createState(LINE, config, { fugitive: 0, detectives: [4] });
  s = apply(s, { by: 'fugitive', to: 1, ticket: 'taxi' });
  s = apply(s, { by: 'detective', index: 0, to: 3, ticket: 'taxi' });
  equal([s.phase, s.winner, s.endReason, s.round], ['over', 'fugitive', 'survived', 1]);
});

test('engine: the fugitive wins when no detective can move', () => {
  const config = { detectiveTickets: { taxi: 1, bus: 0, metro: 0 }, maxRounds: 5 };
  let s = createState(LINE, config, { fugitive: 0, detectives: [4] });
  s = apply(s, { by: 'fugitive', to: 1, ticket: 'taxi' });
  s = apply(s, { by: 'detective', index: 0, to: 3, ticket: 'taxi' });
  s = apply(s, { by: 'fugitive', to: 0, ticket: 'taxi' });
  equal([s.phase, s.winner, s.endReason], ['over', 'fugitive', 'detectivesStuck']);
});

test('engine: a blocked detective stays put and the round goes on', () => {
  // Detective 1 at station 4 has only taxi tickets and station 3 is occupied.
  const config = { detectiveTickets: { taxi: 2, bus: 0, metro: 0 } };
  let s = createState(LINE, config, { fugitive: 0, detectives: [3, 4] });
  s = apply(s, { by: 'fugitive', to: 1, ticket: 'taxi' });
  const actions = legalActions(s);
  assert(actions.every((a) => a.index === 0), 'only detective 0 can move');
  s = apply(s, { by: 'detective', index: 0, to: 2, ticket: 'taxi' });
  assert(has(legalActions(s), { index: 1, to: 3 }), 'detective 1 moves after the way is clear');
});

test('engine: the fugitive without usable tickets loses', () => {
  const config = { fugitiveTickets: { taxi: 1, bus: 0, metro: 0 }, blackTickets: 0, doubleMoves: 0 };
  let s = createState(LINE, config, { fugitive: 1, detectives: [4] });
  s = apply(s, { by: 'fugitive', to: 0, ticket: 'taxi' });
  // The detective's taxi ticket passes to the fugitive, who can move again.
  s = apply(s, { by: 'detective', index: 0, to: 3, ticket: 'taxi' });
  equal([s.phase, s.fugitive.tickets.taxi], ['fugitive', 1]);

  let t = createState(LINE, config, { fugitive: 1, detectives: [4] });
  t = apply(t, { by: 'fugitive', to: 2, ticket: 'taxi' });
  t = apply(t, { by: 'detective', index: 0, to: 0, ticket: 'metro' });
  // Fugitive at 2 holds one metro ticket only; station 2 has no metro line.
  equal([t.phase, t.winner, t.endReason], ['over', 'detectives', 'fugitiveStuck']);
});

test('engine: belief follows the visible ticket kinds', () => {
  let s = createState(LINE, {}, { fugitive: 0, detectives: [3], belief: [0] });
  s = apply(s, { by: 'fugitive', to: 2, ticket: 'bus' });
  equal(s.belief, [2]);
  s = apply(s, { by: 'detective', index: 0, to: 4, ticket: 'taxi' });
  s = apply(s, { by: 'fugitive', to: 1, ticket: 'black' });
  equal(s.belief, [0, 1, 3], 'black spreads over every line, minus detective stations');
});
