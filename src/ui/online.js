// Online play: connection, lobby screen, and turning server messages into
// engine states for the game screen. See docs/online.md.

import { clientState, PROTOCOL } from '../online/room.js';
import { generateMap } from '../mapgen/generate.js';
import { SERVER_URL } from '../online/config.js';
import { openLoopback } from '../online/loopback.js';

const $ = (id) => document.getElementById(id);
const SIDE_NAMES = { fugitive: '逃走者', detectives: '刑事' };
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function openSocket(server, code) {
  const url = `${server.replace(/^http/, 'ws').replace(/\/$/, '')}/room/${code}`;
  const socket = new WebSocket(url);
  const transport = {
    onopen: null,
    onmessage: null,
    onclose: null,
    send: (message) => socket.send(JSON.stringify(message)),
    close: () => socket.close(),
  };
  socket.onopen = () => transport.onopen && transport.onopen();
  socket.onmessage = (event) => transport.onmessage && transport.onmessage(JSON.parse(event.data));
  socket.onclose = () => transport.onclose && transport.onclose();
  return transport;
}

function randomCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(5));
  return [...bytes].map((b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
}

const tokenKey = (code) => `city-chase-token-${code}`;
function loadToken(code) {
  try {
    return localStorage.getItem(tokenKey(code)) || undefined;
  } catch {
    return undefined;
  }
}
function saveToken(code, token) {
  try {
    localStorage.setItem(tokenKey(code), token);
  } catch {
    // Private mode: reconnecting after a reload will not work.
  }
}

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Wire up the online forms.
 * @param {{onGame:(state:object, side:string|null, fresh:boolean)=>void,
 *          onNotice:(text:string)=>void, onLeave:()=>void}} handlers
 */
export function setupOnline({ onGame, onNotice, onLeave }) {
  const server = new URLSearchParams(location.search).get('server') || SERVER_URL;
  const overlay = $('setup');
  const cpuForm = $('setup-form');
  const area = $('online-area');
  const form = $('online-form');
  const lobbyEl = $('lobby');
  const note = $('online-note');
  const tabs = [...document.querySelectorAll('#setup [data-tab]')];

  let conn = null;
  let code = '';
  let me = null;
  let lobby = null;
  let start = null;
  let map = null;
  let fresh = false;

  function showTab(name) {
    for (const tab of tabs) tab.classList.toggle('on', tab.dataset.tab === name);
    cpuForm.hidden = name !== 'cpu';
    area.hidden = name !== 'online';
  }
  for (const tab of tabs) tab.addEventListener('click', () => showTab(tab.dataset.tab));

  if (!server) {
    note.textContent = 'オンライン対戦のサーバーは準備中です。';
    for (const el of form.elements) el.disabled = true;
  }

  function leave(message = '') {
    const old = conn;
    conn = null;
    if (old) old.close();
    lobby = null;
    start = null;
    lobbyEl.hidden = true;
    form.hidden = false;
    note.textContent = message;
    onLeave();
  }

  function connect(roomCode, name) {
    if (conn) return;
    code = roomCode;
    form.elements.code.value = code;
    note.textContent = '接続しています…';
    let transport;
    try {
      transport = server === 'loopback' ? openLoopback(code) : openSocket(server, code);
    } catch {
      leave('接続できませんでした。同じ部屋コードで入り直せます。');
      return;
    }
    conn = transport;
    me = null;
    transport.onopen = () => transport.send({ type: 'join', name, token: loadToken(roomCode) });
    transport.onmessage = (message) => {
      if (conn === transport) receive(message);
    };
    transport.onclose = () => {
      if (conn === transport) leave('接続が切れました。同じ部屋コードで入り直せます。');
    };
  }

  function receive(message) {
    switch (message.type) {
      case 'welcome':
        if (message.protocol !== PROTOCOL) return leave('アプリの版が古いようです。ページを再読み込みしてください。');
        me = message.playerId;
        saveToken(code, message.token);
        note.textContent = '';
        break;
      case 'lobby':
        lobby = message;
        renderLobby();
        break;
      case 'reset':
        start = null;
        map = null;
        fresh = false;
        showTab('online');
        overlay.hidden = false;
        break;
      case 'start':
        start = message;
        map = generateMap(message.seed, { nodeCount: message.nodes });
        fresh = true;
        break;
      case 'state':
        if (!start) break;
        // Enter the game once per start/rejoin; routine updates must not dismiss the lobby.
        if (fresh) overlay.hidden = true;
        onGame(clientState(start, message, map), message.side, fresh);
        fresh = false;
        break;
      case 'error':
        if (me === null) return leave(message.message);
        note.textContent = message.message;
        onNotice(message.message);
        break;
      default:
        break;
    }
  }

  function renderLobby() {
    form.hidden = true;
    lobbyEl.hidden = false;
    const mine = lobby.players.find((p) => p.id === me);
    const host = !!mine && mine.host;
    const connected = lobby.players.filter((p) => p.connected);
    const fugitives = connected.filter((p) => p.side === 'fugitive').length;
    const detectives = connected.filter((p) => p.side === 'detectives').length;
    const ready = fugitives === 1 && detectives >= 1;

    const players = lobby.players
      .map((p) => {
        const tags = [p.side ? SIDE_NAMES[p.side] : '観戦', p.host ? 'ホスト' : '', p.connected ? '' : '切断中']
          .filter(Boolean)
          .join('・');
        return `<li${p.id === me ? ' class="me"' : ''}>${escapeHtml(p.name)} <span>${tags}</span></li>`;
      })
      .join('');
    const sideButton = (side, label) =>
      `<button type="button" data-side="${side}" class="${mine && String(mine.side) === side ? 'on' : ''}">${label}</button>`;
    const sizes = [60, 120, 199]
      .map((n) => `<option value="${n}"${lobby.settings.nodes === n ? ' selected' : ''}>${n} 駅</option>`)
      .join('');

    const hostOffline = !lobby.players.some((p) => p.host && p.connected);
    let controls;
    if (lobby.playing) {
      controls = '<p class="hint">対局中です。</p><button type="button" class="primary" data-back="1">ゲームに戻る</button>';
      if (hostOffline && mine && mine.side !== null) {
        controls += '<p class="hint">ホストが切断中です。再接続を待つか、対局を中止できます。</p>' +
          '<button type="button" data-abandon="1">対局を中止</button>';
      }
    } else {
      controls =
        `<div class="row"><span>あなたの側</span><span class="buttons">${sideButton('fugitive', '逃走者')}` +
        `${sideButton('detectives', '刑事')}${sideButton('null', '観戦')}</span></div>` +
        (host
          ? `<label class="row">マップの大きさ<select data-nodes="1">${sizes}</select></label>` +
            `<button type="button" class="primary" data-start="1"${ready ? '' : ' disabled'}>対局を始める</button>` +
            (ready ? '' : '<p class="hint">逃走者1人と刑事1人以上が必要です。</p>')
          : `<p class="hint">マップ: ${lobby.settings.nodes} 駅。ホストが開始するのを待っています。</p>`);
    }

    lobbyEl.innerHTML =
      `<p class="code">部屋コード <strong>${escapeHtml(code)}</strong></p>` +
      `<ul class="players">${players}</ul>${controls}` +
      '<button type="button" data-leave="1">部屋を出る</button>';
  }

  lobbyEl.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || !conn) return;
    if (button.dataset.side) conn.send({ type: 'side', side: button.dataset.side === 'null' ? null : button.dataset.side });
    else if (button.dataset.start) conn.send({ type: 'start' });
    else if (button.dataset.back) overlay.hidden = true;
    else if (button.dataset.abandon && window.confirm('今の対局を中止しますか？')) conn.send({ type: 'reset' });
    else if (button.dataset.leave) leave();
  });
  lobbyEl.addEventListener('change', (event) => {
    if (event.target.dataset.nodes && conn) conn.send({ type: 'settings', nodes: Number(event.target.value) });
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const typed = String(data.get('code') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (typed && (typed.length < 4 || typed.length > 8)) {
      note.textContent = '部屋コードは 4〜8 文字です。';
      return;
    }
    connect(typed || randomCode(), String(data.get('name') || ''));
  });

  return {
    active: () => conn !== null,
    leave: () => leave(),
    sendAction: (action) => conn && conn.send({ type: 'action', action }),
    showLobby() {
      showTab('online');
      overlay.hidden = false;
    },
    showTab,
  };
}
