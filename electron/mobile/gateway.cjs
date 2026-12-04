"use strict";
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { randomBytes, randomUUID, createHash, timingSafeEqual } = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');
const nacl = require('tweetnacl');
const { bytes, channel } = require('./protocol.cjs');
const MAX_FRAME = 512 * 1024;
const MAX_RESPONSE = 2 * 1024 * 1024;
const TTL = 10 * 60 * 1000;
const hash = (value) => createHash('sha256').update(value).digest('hex');
const matches = (value, digest) => typeof value === 'string' && value.length <= 256 && typeof digest === 'string' && digest.length === 64 && timingSafeEqual(Buffer.from(hash(value)), Buffer.from(digest));
function privateIPv4(address) {
  const a = address.split('.').map(Number);
  if (a.length !== 4 || a.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  return a[0] === 10 || a[0] === 127 || (a[0] === 192 && a[1] === 168) || (a[0] === 172 && a[1] >= 16 && a[1] <= 31) || (a[0] === 100 && a[1] >= 64 && a[1] <= 127);
}
function addresses() {
  return Object.entries(os.networkInterfaces()).flatMap(([name, entries]) => (entries || []).filter(i => i.family === 'IPv4' && !i.internal && privateIPv4(i.address)).map(i => ({ name, address: i.address, kind: i.address.startsWith('100.') ? 'tailscale' : 'lan' }))).sort((a,b) => Number(b.kind === 'tailscale') - Number(a.kind === 'tailscale'));
}
function allowedRequest(method, route) {
  return ['GET', 'POST'].includes(method) && typeof route === 'string' && /^\/api\/mobile\/chats(?:\/[A-Za-z0-9_-]{1,128})?$/.test(route);
}
function secureWrite(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try { fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' }); fs.renameSync(temporary, file); fs.chmodSync(file, 0o600); }
  finally { try { fs.unlinkSync(temporary); } catch {} }
}
function createMobileGateway({ directory, backendOrigin, desktopSecret, onChange = () => {}, networkAddresses = addresses, now = Date.now }) {
  const origin = new URL(backendOrigin);
  if (origin.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(origin.hostname) || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash || !/^[a-f0-9]{64}$/.test(desktopSecret)) throw new Error('Mobile requires an owned loopback backend');
  const file = path.join(directory, 'mobile-devices.json');
  let state;
  if (fs.existsSync(file)) {
    if (fs.statSync(file).size > 128 * 1024) throw new Error('Invalid mobile credential store');
    fs.chmodSync(file, 0o600);
    state = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (state.v !== 1 || !Array.isArray(state.devices) || state.devices.length > 32 || !Number.isInteger(state.port) || state.port < 0 || state.port > 65535) throw new Error('Invalid mobile credential store');
    bytes(state.secretKey, 32);
    for (const d of state.devices) if (typeof d.id !== 'string' || typeof d.name !== 'string' || !/^[a-f0-9]{64}$/.test(d.tokenHash)) throw new Error('Invalid device credential');
  } else {
    state = { v: 1, secretKey: Buffer.from(nacl.box.keyPair().secretKey).toString('base64'), devices: [], port: 0, enabled: false, address: null };
  }
  const key = nacl.box.keyPair.fromSecretKey(bytes(state.secretKey, 32));
  const publicKey = Buffer.from(key.publicKey).toString('base64');
  let server = null, wss = null, heartbeat = null, ticket = null, starting = null;
  const sockets = new Map();
  function save() { secureWrite(file, state); }
  function status() { return { available: true, enabled: !!server?.listening, port: server?.listening ? server.address().port : null, address: state.address, addresses: networkAddresses(), devices: state.devices.map(({ tokenHash, ...device }) => device) }; }
  function chooseAddress(requested) {
    const options = networkAddresses();
    const chosen = requested ?? (options.some(i => i.address === state.address) ? state.address : options[0]?.address);
    if (!options.some(i => i.address === chosen)) throw new Error('Select a local Wi-Fi or Tailscale address');
    return chosen;
  }
  const notify = () => { onChange(status()); };
  function send(ws, crypto, value) {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > MAX_RESPONSE) { ws.terminate(); return; }
    ws.send(crypto.seal(value));
  }
  async function proxy(ws, connection, message) {
    const { id, method, path: route, body } = message;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id) || !allowedRequest(method, route) || (method === 'GET' && body !== undefined)) { send(ws, connection.crypto, { type: 'response', id: typeof id === 'string' ? id.slice(0,80) : '', status: 403, body: { error: 'Request unavailable on mobile' } }); return; }
    if (connection.requests.has(id) || connection.requests.size >= 8) { send(ws, connection.crypto, { type:'response',id,status:429,body:{error:'Too many requests'} }); return; }
    const controller = new AbortController();
    connection.requests.set(id, controller);
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const response = await fetch(new URL(route, origin), { method, redirect: 'error', signal: controller.signal, headers: { 'x-learnharness-desktop': desktopSecret, 'content-type':'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Unexpected backend response');
      const chunks = []; let size = 0;
      for await (const chunk of response.body) { size += chunk.byteLength; if (size > MAX_RESPONSE) { controller.abort(); throw new Error('Session is too large'); } chunks.push(chunk); }
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      send(ws, connection.crypto, { type: 'response', id, status: response.status, body: value });
    } catch { if (ws.readyState === WebSocket.OPEN) send(ws, connection.crypto, { type:'response',id,status:502,body:{error:'Computer could not complete the request'} }); }
    finally { clearTimeout(timer); connection.requests.delete(id); }
  }
  function accept(ws) {
    const connection = { crypto: null, deviceId: null, requests: new Map(), alive: true, count: 0, period: now() };
    sockets.set(ws, connection);
    const timeout = setTimeout(() => ws.terminate(), 10_000);
    ws.on('pong', () => { connection.alive = true; });
    ws.on('close', () => { clearTimeout(timeout); for (const c of connection.requests.values()) c.abort(); sockets.delete(ws); });
    ws.on('error', () => ws.terminate());
    ws.on('message', (raw, binary) => {
      try {
        if (binary) throw new Error('Text frames only');
        if (now() - connection.period > 60_000) { connection.count = 0; connection.period = now(); }
        if (++connection.count > 600) throw new Error('Rate limit');
        const frame = JSON.parse(raw.toString('utf8'));
        if (!connection.crypto) {
          if (frame.type !== 'hello') throw new Error('Expected hello');
          const clientKey = bytes(frame.publicKey, 32), clientNonce = bytes(frame.nonce, 32), serverNonce = randomBytes(32);
          connection.crypto = channel(key.secretKey, clientKey, clientNonce, serverNonce);
          ws.send(JSON.stringify({ type:'ready', nonce:serverNonce.toString('base64') }));
          return;
        }
        const message = connection.crypto.open(frame);
        if (!connection.deviceId) {
          let device;
          if (message.type === 'pair') {
            if (!ticket || ticket.expiresAt <= now() || !matches(message.ticket, ticket.hash) || state.devices.length >= 32) throw new Error('Pairing code expired or already used');
            const token = randomBytes(32).toString('hex');
            device = { id:randomUUID(),name:typeof message.name === 'string' ? message.name.trim().slice(0,80) || 'Phone' : 'Phone', pairedAt:now(),lastSeenAt:now(),tokenHash:hash(token) };
            const previous = state.devices;
            state.devices = [...state.devices, device];
            try { save(); } catch (e) { state.devices = previous; throw e; }
            ticket = null; connection.deviceId = device.id;
            send(ws, connection.crypto, { type:'paired',token,deviceId:device.id });
          } else if (message.type === 'auth') {
            device = state.devices.find(d => matches(message.token, d.tokenHash));
            if (!device) throw new Error('Device no longer paired');
            device.lastSeenAt = now(); save(); connection.deviceId = device.id;
            send(ws, connection.crypto, { type:'authenticated',deviceId:device.id });
          } else throw new Error('Authentication required');
          clearTimeout(timeout); notify(); return;
        }
        if (!state.devices.some(d => d.id === connection.deviceId)) throw new Error('Device revoked');
        if (message.type === 'request') void proxy(ws, connection, message);
        else if (message.type === 'cancel' && typeof message.id === 'string') connection.requests.get(message.id)?.abort();
        else throw new Error('Unknown request');
      } catch {
        // No raw errors or submitted credentials in transport errors/logging.
        try { if (connection.crypto) send(ws, connection.crypto, {type:'error',message:'Connection rejected. Check pairing and reconnect.'}); } catch {}
        ws.close(1008, 'Connection rejected');
        setTimeout(() => ws.terminate(), 100).unref();
      }
    });
  }
  async function start(options = {}) {
    if (starting) return starting;
    if (server?.listening) { if (options.address) { state.address = chooseAddress(options.address); save(); notify(); } return status(); }
    const address = chooseAddress(options.address);
    starting = (async () => {
      const listener = http.createServer((_req,res) => { res.writeHead(404); res.end(); });
      listener.maxConnections = 64;
      listener.headersTimeout = 10_000;
      listener.requestTimeout = 10_000;
      const socketServer = new WebSocketServer({ noServer:true,maxPayload:MAX_FRAME,perMessageDeflate:false });
      listener.on('upgrade', (req,socket,head) => {
        const remote = (socket.remoteAddress || '').replace(/^::ffff:/,'');
        if (req.url !== '/' || (req.headers.origin && req.headers.origin !== 'learnharness://mobile') || sockets.size >= 16 || !privateIPv4(remote)) { socket.destroy(); return; }
        socketServer.handleUpgrade(req,socket,head,ws => accept(ws));
      });
      await new Promise((resolve,reject) => { listener.once('error',reject); listener.listen(state.port, '0.0.0.0', () => { listener.removeListener('error',reject); resolve(); }); });
      listener.on('error', () => {});
      server = listener; wss = socketServer;
      state.port = listener.address().port; state.address = address; state.enabled = true;
      try { save(); } catch(e) { await close(); throw e; }
      heartbeat = setInterval(() => { for (const [ws,c] of sockets) { if (!c.alive) ws.terminate(); else { c.alive = false; ws.ping(); } } }, 20_000); heartbeat.unref();
      notify(); return status();
    })();
    try { return await starting; } finally { starting = null; }
  }
  async function close() {
    ticket = null; clearInterval(heartbeat); heartbeat = null;
    for (const ws of sockets.keys()) ws.terminate();
    const old = server; server = null; wss?.close(); wss = null;
    if (old) await new Promise(resolve => old.close(resolve));
  }
  return {
    status, start,
    async restore() { if (state.enabled) return start(); return status(); },
    async stop() { if (starting) await starting.catch(() => {}); state.enabled = false; await close(); save(); notify(); return status(); },
    close,
    async createPairing(options = {}) {
      await start(options);
      const value = randomBytes(32).toString('hex'), expiresAt = now() + TTL;
      ticket = { hash:hash(value),expiresAt };
      const offer = { v:1,endpoint:`ws://${state.address}:${server.address().port}`,publicKey,name:os.hostname(),ticket:value,expiresAt };
      return { url:`learnharness://pair?code=${Buffer.from(JSON.stringify(offer)).toString('base64url')}`,expiresAt };
    },
    revoke(id) {
      if (typeof id !== 'string') throw new Error('Invalid device');
      const previous = state.devices; state.devices = state.devices.filter(d => d.id !== id);
      try { save(); } catch(e) { state.devices = previous; throw e; }
      for (const [ws,c] of sockets) if (c.deviceId === id) ws.terminate();
      notify(); return status();
    },
  };
}
module.exports = { createMobileGateway, allowedRequest, privateIPv4 };
