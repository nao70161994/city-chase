// One online room: lobby, seats and an authoritative game. See docs/online.md.
// Transport-agnostic: the caller passes messages in and receives messages to
// send through the `send(connId, message)` callback. No sockets, no storage.

import { newGame, legalActions, apply, observe, sideToMove, DEFAULT_CONFIG } from '../engine/game.js';
import { generateMap } from '../mapgen/generate.js';

export const PROTOCOL = 1;
export const MAX_PLAYERS = 8;
const NODE_CHOICES = [60, 120, 199];
const SIDES = ['fugitive', 'detectives'];

const cleanName = (name) => String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 16) || 'ゲスト';

export class Room {
  /**
   * @param {{code:string, send:(connId:string, message:object)=>void,
   *          makeToken:()=>string, makeSeed:()=>number}} deps
   */
  constructor({ code, send, makeToken, makeSeed }) {
    this.code = code;
    this.send = send;
    this.makeToken = makeToken;
    this.makeSeed = makeSeed;
    this.players = []; // { id, token, name, side, conn }
    this.hostId = null;
    this.nextId = 1;
    this.settings = { nodes: 120 };
    this.game = null; // { seed, nodes, state }
  }

  // ------------------------------------------------------------ entry points

  /** Handle one message from a connection. Never throws on bad input. */
  handle(connId, message) {
    if (!message || typeof message !== 'object') return this.error(connId, 'メッセージの形式が違います');
    if (message.type === 'join') return this.join(connId, message);
    const player = this.players.find((p) => p.conn === connId);
    if (!player) return this.error(connId, '先に参加してください');
    switch (message.type) {
      case 'side':
        return this.chooseSide(player, message.side);
      case 'settings':
        return this.changeSettings(player, message);
      case 'start':
        return this.start(player);
      case 'action':
        return this.act(player, message.action);
      case 'reset':
        return this.reset(player);
      default:
        return this.error(connId, '知らない種類のメッセージです');
    }
  }

  /** The connection closed. */
  disconnect(connId) {
    const player = this.players.find((p) => p.conn === connId);
    if (!player) return;
    player.conn = null;
    if (!this.playing()) {
      this.removeDisconnectedPlayers();
    }
    this.broadcastLobby();
  }

  removeDisconnectedPlayers() {
    this.players = this.players.filter((p) => p.conn !== null);
    if (!this.players.some((p) => p.id === this.hostId)) {
      this.hostId = this.players[0]?.id ?? null;
    }
  }

  // ------------------------------------------------------------ handlers

  join(connId, message) {
    if (!this.playing()) this.removeDisconnectedPlayers();
    let player = message.token ? this.players.find((p) => p.token === message.token) : null;
    if (player) {
      player.conn = connId; // reconnect: the newest connection wins
    } else {
      if (this.playing()) return this.error(connId, '対局中の部屋には参加できません');
      if (this.players.length >= MAX_PLAYERS) return this.error(connId, '部屋が満員です');
      player = { id: this.nextId++, token: this.makeToken(), name: cleanName(message.name), side: null, conn: connId };
      this.players.push(player);
      if (this.hostId === null) this.hostId = player.id;
    }
    this.send(connId, { type: 'welcome', playerId: player.id, token: player.token, code: this.code, protocol: PROTOCOL });
    this.broadcastLobby();
    if (this.game) {
      this.sendStart(player);
      this.sendState(player);
    }
  }

  chooseSide(player, side) {
    if (this.playing()) return this.error(player.conn, '対局中は変更できません');
    if (side !== null && !SIDES.includes(side)) return this.error(player.conn, '側の指定が違います');
    if (side === 'fugitive' && this.players.some((p) => p !== player && p.side === 'fugitive')) {
      return this.error(player.conn, '逃走者はすでに決まっています');
    }
    player.side = side;
    this.broadcastLobby();
  }

  changeSettings(player, message) {
    if (player.id !== this.hostId) return this.error(player.conn, 'ホストだけが変更できます');
    if (this.playing()) return this.error(player.conn, '対局中は変更できません');
    if (!NODE_CHOICES.includes(message.nodes)) return this.error(player.conn, 'マップの大きさが違います');
    this.settings = { nodes: message.nodes };
    this.broadcastLobby();
  }

  start(player) {
    if (player.id !== this.hostId) return this.error(player.conn, 'ホストだけが開始できます');
    if (this.playing()) return this.error(player.conn, 'すでに対局中です');
    const connected = this.players.filter((p) => p.conn !== null);
    const fugitives = connected.filter((p) => p.side === 'fugitive').length;
    const detectives = connected.filter((p) => p.side === 'detectives').length;
    if (fugitives !== 1 || detectives < 1) return this.error(player.conn, '逃走者1人と刑事1人以上が必要です');

    this.removeDisconnectedPlayers();
    const seed = this.makeSeed() >>> 0;
    const placementSeed = this.makeSeed() >>> 0;
    const nodes = this.settings.nodes;
    const map = generateMap(seed, { nodeCount: nodes });
    this.game = { seed, nodes, state: newGame(map, {}, placementSeed) };
    this.broadcastLobby();
    for (const p of this.players) {
      this.sendStart(p);
      this.sendState(p);
    }
  }

  act(player, action) {
    if (!this.playing()) return this.error(player.conn, '対局中ではありません');
    const state = this.game.state;
    const side = sideToMove(state);
    if (player.side !== side) return this.error(player.conn, 'あなたの番ではありません');
    const by = side === 'fugitive' ? 'fugitive' : 'detective';
    if (!action || action.by !== by) return this.error(player.conn, '行動の種類が違います');
    try {
      // apply() checks the action against legalActions and throws otherwise.
      this.game.state = apply(state, {
        by,
        to: action.to,
        ticket: action.ticket,
        ...(by === 'fugitive' ? (action.double ? { double: true } : {}) : { index: action.index }),
      });
    } catch {
      return this.error(player.conn, 'その手は指せません');
    }
    for (const p of this.players) this.sendState(p);
    if (!this.playing()) {
      this.removeDisconnectedPlayers();
      this.broadcastLobby();
    }
  }

  reset(player) {
    const canAbandon = this.playing() && player.side !== null &&
      !this.players.some((p) => p.id === this.hostId && p.conn !== null);
    if (player.id !== this.hostId && !canAbandon) return this.error(player.conn, 'ホストだけが戻せます');
    this.game = null;
    if (canAbandon) this.hostId = player.id;
    this.removeDisconnectedPlayers();
    for (const p of this.players) this.send(p.conn, { type: 'reset' });
    this.broadcastLobby();
  }

  // ------------------------------------------------------------ outgoing

  playing() {
    return this.game !== null && this.game.state.phase !== 'over';
  }

  error(connId, message) {
    this.send(connId, { type: 'error', message });
  }

  broadcastLobby() {
    const message = {
      type: 'lobby',
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        side: p.side,
        host: p.id === this.hostId,
        connected: p.conn !== null,
      })),
      settings: this.settings,
      playing: this.playing(),
    };
    for (const p of this.players) if (p.conn !== null) this.send(p.conn, message);
  }

  sendStart(player) {
    if (player.conn === null) return;
    const { seed, nodes, state } = this.game;
    this.send(player.conn, { type: 'start', seed, nodes, config: state.config });
  }

  /** Send the part of the state this player may see. Everyone but the fugitive gets the public view. */
  sendState(player) {
    if (player.conn === null) return;
    const role = player.side === 'fugitive' ? 'fugitive' : 'detectives';
    const { map, config, ...visible } = observe(this.game.state, role);
    this.send(player.conn, { type: 'state', state: visible, side: player.side });
  }

  // ------------------------------------------------------------ persistence

  toJSON() {
    let game = null;
    if (this.game) {
      const { map, ...state } = this.game.state;
      game = { seed: this.game.seed, nodes: this.game.nodes, state };
    }
    return {
      code: this.code,
      hostId: this.hostId,
      nextId: this.nextId,
      settings: this.settings,
      players: this.players.map(({ id, token, name, side }) => ({ id, token, name, side })),
      game,
    };
  }

  /** Rebuild a room from toJSON() output. Nobody is connected afterwards. */
  static restore(json, deps) {
    const room = new Room({ ...deps, code: json.code });
    room.hostId = json.hostId;
    room.nextId = json.nextId;
    room.settings = json.settings;
    room.players = json.players.map((p) => ({ ...p, conn: null }));
    if (json.game) {
      const map = generateMap(json.game.seed, { nodeCount: json.game.nodes });
      room.game = { seed: json.game.seed, nodes: json.game.nodes, state: { ...json.game.state, map } };
    }
    return room;
  }
}

/**
 * Client side: turn a `start` message and a `state` message back into an
 * engine state (the map is regenerated from the seed, never sent).
 */
export function clientState(startMessage, stateMessage, cachedMap = null) {
  const map = cachedMap || generateMap(startMessage.seed, { nodeCount: startMessage.nodes });
  return { ...stateMessage.state, map, config: startMessage.config || DEFAULT_CONFIG };
}

export { legalActions };
