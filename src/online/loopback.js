// Development transport: a Room that lives inside the page, with a bot as the
// other player. Lets the online screens be exercised without a server.
// Select it with ?server=loopback.

import { Room, clientState } from './room.js';
import { legalActions, sideToMove } from '../engine/game.js';
import { createRng } from '../engine/rng.js';
import { BOTS } from '../bots/bots.js';

const BOT_DELAY_MS = 350;

export function openLoopback(code) {
  const transport = { onopen: null, onmessage: null, onclose: null };
  const rng = createRng(Date.now() >>> 0);
  let botStart = null;
  let botMap = null;

  const room = new Room({
    code,
    send: (connId, message) => {
      const copy = JSON.parse(JSON.stringify(message)); // as a real connection would
      setTimeout(() => {
        if (connId === 'me') {
          if (transport.onmessage) transport.onmessage(copy);
        } else {
          botReceive(copy);
        }
      }, 0);
    },
    makeToken: () => Math.random().toString(36).slice(2),
    makeSeed: () => Math.floor(Math.random() * 2 ** 32),
  });

  function botReceive(message) {
    if (message.type === 'start') {
      botStart = message;
      botMap = null;
    }
    if (message.type !== 'state' || !message.side) return;
    const state = clientState(botStart, message, botMap);
    botMap = state.map;
    if (state.phase === 'over' || sideToMove(state) !== message.side) return;
    const bot = message.side === 'fugitive' ? BOTS.hide : BOTS.hunt;
    const action = bot(state, legalActions(state), rng);
    setTimeout(() => room.handle('bot', { type: 'action', action }), BOT_DELAY_MS);
  }

  transport.send = (message) => {
    if (message.type === 'side') {
      // The bot always takes whichever side the human leaves free.
      room.handle('bot', { type: 'side', side: null });
      room.handle('me', message);
      room.handle('bot', { type: 'side', side: message.side === 'fugitive' ? 'detectives' : 'fugitive' });
    } else {
      room.handle('me', message);
    }
  };
  transport.close = () => {};

  setTimeout(() => {
    if (transport.onopen) transport.onopen();
    room.handle('bot', { type: 'join', name: 'CPU' });
  }, 0);
  return transport;
}
