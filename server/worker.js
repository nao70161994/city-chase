// Cloudflare Workers entry point for online play. See docs/online.md.
//
// DRAFT: written against the Workers / Durable Objects WebSocket hibernation
// API but not yet deployed or run. The game logic it wraps (src/online/room.js)
// is tested; this file only moves messages and saves the room.
//
// One Durable Object per room code. Clients connect to wss://<host>/room/<CODE>.

import { Room } from '../src/online/room.js';

const ROOM_PATH = /^\/room\/([A-Z0-9]{4,8})$/;

export default {
  async fetch(request, env) {
    const match = new URL(request.url).pathname.match(ROOM_PATH);
    if (!match) return new Response('City Chase server', { status: 200 });
    const id = env.ROOMS.idFromName(match[1]);
    return env.ROOMS.get(id).fetch(request);
  },
};

export class RoomObject {
  constructor(ctx) {
    this.ctx = ctx;
    this.room = null;
  }

  deps() {
    return {
      send: (connId, message) => {
        for (const socket of this.ctx.getWebSockets(connId)) socket.send(JSON.stringify(message));
      },
      makeToken: () => crypto.randomUUID(),
      makeSeed: () => crypto.getRandomValues(new Uint32Array(1))[0],
    };
  }

  /** Load the room from storage after the object was evicted or hibernated. */
  async load(code) {
    if (this.room) return this.room;
    const saved = await this.ctx.storage.get('room');
    if (saved) {
      this.room = Room.restore(saved, this.deps());
      // Sockets survive hibernation; re-attach each one to its seat.
      for (const socket of this.ctx.getWebSockets()) {
        const info = socket.deserializeAttachment();
        const player = info && this.room.players.find((p) => p.id === info.playerId);
        if (player) player.conn = info.connId;
      }
    } else {
      this.room = new Room({ code, ...this.deps() });
    }
    return this.room;
  }

  async save() {
    await this.ctx.storage.put('room', this.room.toJSON());
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    const code = new URL(request.url).pathname.match(ROOM_PATH)[1];
    await this.load(code);
    const pair = new WebSocketPair();
    const connId = crypto.randomUUID();
    this.ctx.acceptWebSocket(pair[1], [connId]);
    pair[1].serializeAttachment({ connId, code, playerId: null });
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(socket, text) {
    const info = socket.deserializeAttachment();
    const room = await this.load(info.code);
    let message = null;
    try {
      message = JSON.parse(text);
    } catch {
      // handled below as a malformed message
    }
    room.handle(info.connId, message);
    const player = room.players.find((p) => p.conn === info.connId);
    socket.serializeAttachment({ ...info, playerId: player ? player.id : null });
    await this.save();
  }

  async webSocketClose(socket) {
    const info = socket.deserializeAttachment();
    const room = await this.load(info.code);
    room.disconnect(info.connId);
    await this.save();
  }

  async webSocketError(socket) {
    await this.webSocketClose(socket);
  }
}
