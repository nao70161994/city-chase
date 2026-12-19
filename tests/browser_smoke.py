"""Headless browser regression checks using ChromeDriver and the standard library."""

import contextlib
import http.server
import json
import os
import shutil
import socket
import subprocess
import threading
import time
import urllib.request

class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), QuietHandler)
threading.Thread(target=server.serve_forever, daemon=True).start()
base = 'http://127.0.0.1:' + str(server.server_port)
with socket.socket() as listener:
    listener.bind(('127.0.0.1', 0))
    driver_port = listener.getsockname()[1]
driver = f'http://127.0.0.1:{driver_port}'
driver_path = shutil.which('chromedriver')
if not driver_path and os.environ.get('CHROMEWEBDRIVER'):
    driver_path = os.path.join(os.environ['CHROMEWEBDRIVER'], 'chromedriver')
if not driver_path:
    raise RuntimeError('ChromeDriver is required')
browser = os.environ.get('CHROME_BIN') or next(
    (path for name in ('google-chrome', 'chromium-browser', 'chromium')
     if (path := shutil.which(name))), None,
)
if not browser:
    raise RuntimeError('Chrome or Chromium is required')
driver_process = subprocess.Popen(
    [driver_path, f'--port={driver_port}', '--allowed-ips=127.0.0.1'],
    stdout=subprocess.DEVNULL,
    stderr=subprocess.DEVNULL,
)

def request(path, data=None, method=None):
    body = None if data is None else json.dumps(data).encode()
    req = urllib.request.Request(driver + path, data=body, method=method, headers={'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=30) as response:
            return json.load(response)['value']
    except urllib.error.HTTPError as err:
        raise RuntimeError(err.read().decode())
def start_session():
    for _ in range(80):
        if driver_process.poll() is not None:
            raise RuntimeError('ChromeDriver exited before accepting connections')
        with contextlib.suppress(urllib.error.URLError):
            if request('/status')['ready']:
                break
        time.sleep(.1)
    else:
        raise RuntimeError('ChromeDriver did not become ready')
    session = request('/session', {'capabilities': {'alwaysMatch': {'browserName': 'chrome', 'goog:chromeOptions': {
        'binary': browser,
        'args': ['--headless', '--no-sandbox', '--disable-dev-shm-usage', '--no-first-run'],
    }}}})['sessionId']
    return '/session/' + session

def run(script):
    return request(prefix + '/execute/sync', {'script': script, 'args': []})
def goto(query):
    request(prefix + '/url', {'url': base + '/' + query})
def wait(script):
    for _ in range(80):
        result = run(script)
        if result:
            return result
        time.sleep(.1)
    raise AssertionError(script)

prefix = None
try:
    prefix = start_session()
    for size, count in [('1', 120), ('5', 120), ('60.5', 120), ('199', 199)]:
        goto('?seed=42&nodes=' + size)
        wait(f"return document.querySelector('#setup').hidden && document.querySelector('#stations').children.length === {count}")
    print('PASS CPU URL station validation and successful launch')
    goto('?server=loopback')
    run("document.querySelector('[data-tab=online]').click(); document.querySelector('#online-form').requestSubmit()")
    wait("return !!document.querySelector('[data-side=fugitive]')")
    run("document.querySelector('[data-side=fugitive]').click()")
    wait("return document.querySelector('[data-start]')?.disabled === false")
    run("document.querySelector('[data-start]').click()")
    wait("return document.querySelector('#setup').hidden && !!document.querySelector('#map .target')")
    print('PASS online loopback lobby and game start')
    request(prefix + '/goog/cdp/execute', {'cmd': 'Page.addScriptToEvaluateOnNewDocument', 'params': {'source': '''
        window.sockets = [];
        let room;
        let botJoined = false;
        const sockets = window.sockets;
        window.WebSocket = class {
          constructor() {
            this.id = 'human-' + sockets.length;
            sockets.push(this);
            import('/src/online/room.js').then(({ Room }) => {
              room ??= new Room({
                code: 'TEST',
                send: (id, message) => {
                  const socket = sockets.find((other) => other.id === id);
                  if (socket) queueMicrotask(() => socket.onmessage({ data: JSON.stringify(message) }));
                },
                makeToken: () => crypto.randomUUID(),
                makeSeed: () => crypto.getRandomValues(new Uint32Array(1))[0],
              });
              window.testRoom = room;
              this.onopen();
              if (!botJoined) {
                botJoined = true;
                room.handle('bot', {type:'join', name:'CPU'});
                room.handle('bot', {type:'side', side:'detectives'});
              }
            });
          }
          send(data) { room.handle(this.id, JSON.parse(data)); }
          close() { room?.disconnect(this.id); }
          cut() { this.close(); this.onclose(); }
        };
    '''}})
    goto('?server=https://test.invalid')
    run("document.querySelector('[data-tab=online]').click(); document.querySelector('#online-form').requestSubmit()")
    wait("return !!document.querySelector('[data-side=fugitive]')")
    run("document.querySelector('[data-side=fugitive]').click()")
    wait("return document.querySelector('[data-start]')?.disabled === false")
    run("document.querySelector('[data-start]').click()")
    wait("return document.querySelector('#setup').hidden && !!document.querySelector('#map .target')")
    run("document.querySelector('#menu').click()")
    wait("return !document.querySelector('#setup').hidden && !!document.querySelector('[data-back]')")
    run("""
        sockets[0].onmessage = ((receive) => (event) => {
            receive(event);
            if (JSON.parse(event.data).type === 'state') window.receivedLobbyState = true;
        })(sockets[0].onmessage);
        testRoom.sendState(testRoom.players[0]);
    """)
    wait("return window.receivedLobbyState === true")
    assert run("return !document.querySelector('#setup').hidden"), 'state update dismissed the lobby'
    run("document.querySelector('[data-back]').click()")
    wait("return document.querySelector('#setup').hidden")
    print('PASS routine online state updates preserve an open lobby')
    run("sockets[0].cut()")
    wait("""return !document.querySelector('#setup').hidden &&
      document.querySelector('#online-form').elements.code.value.length === 5 &&
      !document.querySelector('#map .target') &&
      document.querySelector('#panel').textContent.includes('接続が切れています')""")
    run("document.querySelector('#online-form').requestSubmit()")
    wait("""return document.querySelector('#setup').hidden &&
      !!document.querySelector('#map .target') &&
      testRoom.players.length === 2 && testRoom.players[0].conn === 'human-1'""")
    print('PASS socket disconnect locks the board and rejoin resumes the same seat')
finally:
    try:
        if prefix:
            request(prefix, method='DELETE')
    finally:
        driver_process.terminate()
        driver_process.wait(timeout=10)
        server.shutdown()
        server.server_close()
