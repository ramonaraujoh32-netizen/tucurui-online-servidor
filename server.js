'use strict';
/*
 * Servidor online do game do Ramon — Node puro, ZERO dependencias.
 * Sobe em qualquer painel Node (OptikLink e afins): npm start.
 *
 * O que ele faz:
 *  - WebSocket em /ws (implementacao propria, sem pacote ws)
 *  - Sala do mundo (padrao "tucurui"; ?sala=codigo cria sala privada)
 *  - Sincroniza jogadores: posicao, rumo, animacao, veiculo/bicicleta,
 *    aparencia (roupa/cabelo/pele) e nome
 *  - Chat de texto entre os jogadores da sala
 *  - Sinalizacao WebRTC pro VOIP (a voz vai direto entre os celulares)
 *  - Admin pelo servidor: ADMIN_CODE no ambiente libera expulsar,
 *    dar dinheiro e dar veiculo — o codigo nunca vai no cliente
 *  - Se houver um jogo em public/ (index.html + assets/), serve ele
 *    tambem, e o cliente conecta sozinho no mesmo endereco.
 *  - /health e / respondem o estado (jogadores online) pro painel.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '3000', 10);
const ADMIN_CODE = process.env.ADMIN_CODE || '';
const MAX_PLAYERS = Math.max(2, parseInt(process.env.MAX_PLAYERS || '16', 10));
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_PAYLOAD = 64 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg',
  '.wav': 'audio/wav', '.ico': 'image/x-icon', '.txt': 'text/plain'
};

/* ---------------- salas e jogadores ---------------- */
const rooms = new Map(); // nome -> Map(id -> player)
const roomWorld = new Map(); // nome -> { kind: data } estado do mundo
let nextId = 1;

function roomOf(name) {
  if (!rooms.has(name)) rooms.set(name, new Map());
  return rooms.get(name);
}
function cleanName(v) {
  const s = String(v == null ? '' : v).replace(/[<>&"']/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, 24);
  return s || 'Jogador';
}
function cleanRoom(v) {
  const s = String(v == null ? '' : v).toLowerCase()
    .replace(/[^a-z0-9-]/g, '').slice(0, 32);
  return s || 'tucurui';
}
function num(v, min, max, dflt) {
  const n = Number(v);
  if (!isFinite(n)) return dflt;
  return Math.max(min, Math.min(max, n));
}
function cleanState(st) {
  if (!st || typeof st !== 'object') return null;
  const veh = st.veh && typeof st.veh === 'object' ? {
    type: String(st.veh.type || '').slice(0, 16),
    x: num(st.veh.x, -2200, 2200, 0), y: num(st.veh.y, -20, 400, 0),
    z: num(st.veh.z, -4200, 400, 0),
    h: num(st.veh.h, -20, 20, 0), speed: num(st.veh.speed, -15, 60, 0),
    color: String(st.veh.color || '').slice(0, 16)
  } : null;
  return {
    x: num(st.x, -2200, 2200, 0), y: num(st.y, -20, 400, 0),
    z: num(st.z, -4200, 400, 0), h: num(st.h, -20, 20, 0),
    speed: num(st.speed, 0, 60, 0),
    anim: ['Idle', 'Walk', 'Run', 'Swim'].includes(st.anim) ? st.anim : 'Idle',
    mode: ['walk', 'drive', 'bike', 'heli'].includes(st.mode) ? st.mode : 'walk',
    veh
  };
}
function cleanLook(look) {
  if (!look || typeof look !== 'object') return null;
  const out = {};
  for (const k of ['top', 'bottom', 'hair', 'beard', 'acc', 'skin',
                   'hairTint', 'shoe']) {
    if (look[k] != null) out[k] = String(look[k]).slice(0, 32);
  }
  return out;
}
function publicPlayer(p) {
  return { id: p.id, name: p.name, look: p.look, state: p.state };
}
function broadcast(room, msg, exceptId) {
  const data = JSON.stringify(msg);
  for (const p of room.values()) {
    if (p.id !== exceptId) sendFrame(p.socket, data);
  }
}
function sendTo(p, msg) { sendFrame(p.socket, JSON.stringify(msg)); }

/* ---------------- WebSocket (RFC 6455, so o necessario) ---------------- */
function acceptKey(key) {
  return crypto.createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');
}
function sendFrame(socket, text) {
  if (socket.destroyed) return;
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81; header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81; header[1] = 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(len, 6);
  }
  try { socket.write(Buffer.concat([header, payload])); } catch (e) {}
}
function sendPong(socket, payload) {
  if (socket.destroyed) return;
  const header = Buffer.from([0x8a, Math.min(payload.length, 125)]);
  try {
    socket.write(Buffer.concat([header, payload.subarray(0, 125)]));
  } catch (e) {}
}

/* ---------------- HTTP ---------------- */
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (url.pathname === '/health' || url.pathname === '/status') {
    let players = 0;
    for (const room of rooms.values()) players += room.size;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, game: 'Tucurui Online',
      players, rooms: rooms.size, maxPlayers: MAX_PLAYERS,
      admin: !!ADMIN_CODE }));
    return;
  }
  /* jogo servido daqui (opcional): public/index.html + public/assets/ */
  let filePath = path.join(PUBLIC_DIR,
    url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403); res.end('403'); return;
  }
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) {
      if (url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><meta charset="utf-8">' +
          '<title>Tucurui Online</title>' +
          '<body style="font-family:sans-serif;background:#0b1220;' +
          'color:#e8eef7;padding:32px"><h1>Servidor online no ar</h1>' +
          '<p>WebSocket em <code>/ws</code>. Abra o jogo e toque em ' +
          '<b>ONLINE</b>, colando o endereco deste servidor.</p></body>');
      } else { res.writeHead(404); res.end('404'); }
      return;
    }
    const type = MIME[path.extname(filePath).toLowerCase()] ||
      'application/octet-stream';
    if (path.basename(filePath) === 'index.html') {
      /* servido daqui, o cliente ja sabe onde conectar */
      fs.readFile(filePath, 'utf8', (e2, html) => {
        if (e2) { res.writeHead(500); res.end('500'); return; }
        const inject = '<script>window.__GAME_ONLINE_SERVER__=' +
          'location.origin;</script>';
        html = html.includes('</head>')
          ? html.replace('</head>', inject + '</head>')
          : inject + html;
        res.writeHead(200, { 'Content-Type': type,
          'Cache-Control': 'no-cache' });
        res.end(html);
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': type,
      'Content-Length': st.size,
      'Cache-Control': 'public, max-age=86400' });
    fs.createReadStream(filePath).pipe(res);
  });
});

server.on('upgrade', (req, socket) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/ws' || !req.headers['sec-websocket-key']) {
    socket.destroy();
    return;
  }
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + acceptKey(req.headers['sec-websocket-key']) +
    '\r\n\r\n');
  socket.setNoDelay(true);

  const player = {
    id: nextId++, name: 'Jogador', look: null, state: null,
    room: cleanRoom(url.searchParams.get('sala')), joined: false,
    socket, admin: false, alive: true,
    msgWindow: Date.now(), msgCount: 0, chatWindow: Date.now(),
    chatCount: 0
  };
  const room = roomOf(player.room);
  if (room.size >= MAX_PLAYERS) {
    sendFrame(socket, JSON.stringify({ t: 'full',
      text: 'Sala cheia (' + MAX_PLAYERS + ' jogadores).' }));
    socket.end();
    return;
  }
  room.set(player.id, player);
  console.log('[online] entrou #' + player.id + ' sala ' + player.room +
    ' (' + room.size + ' na sala)');

  let buffer = Buffer.alloc(0);
  let fragments = [];
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 2) return;
      const fin = (buffer[0] & 0x80) !== 0;
      const opcode = buffer[0] & 0x0f;
      const masked = (buffer[1] & 0x80) !== 0;
      let len = buffer[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buffer.length < off + 2) return;
        len = buffer.readUInt16BE(off); off += 2;
      } else if (len === 127) {
        if (buffer.length < off + 8) return;
        len = buffer.readUInt32BE(off + 4); off += 8;
      }
      if (len > MAX_PAYLOAD) { socket.destroy(); return; }
      const maskLen = masked ? 4 : 0;
      if (buffer.length < off + maskLen + len) return;
      let payload = buffer.subarray(off + maskLen, off + maskLen + len);
      if (masked) {
        const mask = buffer.subarray(off, off + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= mask[i % 4];
        }
      }
      buffer = buffer.subarray(off + maskLen + len);
      if (opcode === 0x8) { socket.end(); return; }
      if (opcode === 0x9) { sendPong(socket, payload); continue; }
      if (opcode === 0xa) { player.alive = true; continue; }
      if (opcode === 0x1 || opcode === 0x0) {
        fragments.push(payload);
        if (!fin) continue;
        const text = Buffer.concat(fragments).toString('utf8');
        fragments = [];
        handleMessage(player, room, text);
      }
    }
  });
  const leave = () => {
    if (room.delete(player.id)) {
      broadcast(room, { t: 'leave', id: player.id, name: player.name });
      console.log('[online] saiu #' + player.id + ' ' + player.name +
        ' (' + room.size + ' na sala)');
      if (room.size === 0) {
        rooms.delete(player.room);
        roomWorld.delete(player.room);
      }
    }
  };
  socket.on('close', leave);
  socket.on('error', leave);
});

function handleMessage(player, room, text) {
  /* limite simples anti-spam: 60 mensagens/s por jogador */
  const now = Date.now();
  if (now - player.msgWindow > 1000) {
    player.msgWindow = now; player.msgCount = 0;
  }
  if (++player.msgCount > 60) return;
  let msg;
  try { msg = JSON.parse(text); } catch (e) { return; }
  if (!msg || typeof msg.t !== 'string') return;
  if (!player.joined && msg.t !== 'join') return;

  switch (msg.t) {
    case 'join': {
      player.name = cleanName(msg.name);
      player.look = cleanLook(msg.look);
      player.state = cleanState(msg.state);
      player.joined = true;
      sendTo(player, { t: 'welcome', id: player.id, room: player.room,
        world: roomWorld.get(player.room) || {},
        players: [...room.values()]
          .filter(p => p.id !== player.id && p.joined)
          .map(publicPlayer) });
      broadcast(room, { t: 'join', player: publicPlayer(player) },
        player.id);
      console.log('[online] #' + player.id + ' e ' + player.name);
      break;
    }
    case 'state': {
      const st = cleanState(msg.state);
      if (!st) return;
      player.state = st;
      if (msg.look) player.look = cleanLook(msg.look);
      broadcast(room, { t: 'state', id: player.id, state: st,
        look: msg.look ? player.look : undefined }, player.id);
      break;
    }
    case 'chat': {
      if (now - player.chatWindow > 5000) {
        player.chatWindow = now; player.chatCount = 0;
      }
      if (++player.chatCount > 8) return;
      const text2 = String(msg.text || '').replace(/\s+/g, ' ')
        .trim().slice(0, 240);
      if (!text2) return;
      broadcast(room, { t: 'chat', id: player.id,
        name: player.name, text: text2 });
      break;
    }
    case 'signal': {
      /* WebRTC: oferta/resposta/candidato direto pro outro jogador */
      const target = room.get(Number(msg.to));
      if (target && msg.data && typeof msg.data === 'object') {
        sendTo(target, { t: 'signal', from: player.id, data: msg.data });
      }
      break;
    }
    case 'admin': {
      if (!ADMIN_CODE) {
        sendTo(player, { t: 'admin-result', ok: false,
          text: 'Admin desligado no servidor (defina ADMIN_CODE).' });
        return;
      }
      if (!player.admin) {
        const given = String(msg.code || '');
        const a = Buffer.from(given), b = Buffer.from(ADMIN_CODE);
        player.admin = a.length === b.length &&
          crypto.timingSafeEqual(a, b);
        sendTo(player, { t: 'admin-result', ok: player.admin,
          text: player.admin ? 'Admin liberado no servidor.'
            : 'Codigo de admin errado.' });
        if (!player.admin || !msg.action) return;
      }
      const target = room.get(Number(msg.target));
      if (msg.action === 'kick' && target && target.id !== player.id) {
        sendTo(target, { t: 'kicked',
          text: 'Voce foi expulso pelo admin.' });
        setTimeout(() => target.socket.destroy(), 60);
        sendTo(player, { t: 'admin-result', ok: true,
          text: target.name + ' expulso.' });
      } else if (msg.action === 'money' && target) {
        const amount = Math.round(num(msg.amount, -100000, 100000, 0));
        sendTo(target, { t: 'money', amount, from: player.name });
        sendTo(player, { t: 'admin-result', ok: true,
          text: 'R$ ' + amount + ' pra ' + target.name + '.' });
      } else if (msg.action === 'vehicle' && target) {
        const kind = ['L', 'U', 'Eli', 'bike'].includes(msg.kind)
          ? msg.kind : 'L';
        sendTo(target, { t: 'vehicle', kind,
          color: String(msg.color || '').slice(0, 24),
          from: player.name });
        sendTo(player, { t: 'admin-result', ok: true,
          text: 'Veiculo ' + kind + ' pra ' + target.name + '.' });
      }
      break;
    }
    case 'world': {
      /* sistemas compartilhados do mundo: porta/tranca da mansao,
         TV da parede etc. O servidor guarda o ultimo estado de
         cada um e entrega pra quem entrar depois. */
      const kinds = ['mansion', 'tv'];
      if (!kinds.includes(msg.kind) || !msg.data ||
          typeof msg.data !== 'object') return;
      if (JSON.stringify(msg.data).length > 4096) return;
      if (!roomWorld.has(player.room)) roomWorld.set(player.room, {});
      roomWorld.get(player.room)[msg.kind] = msg.data;
      broadcast(room, { t: 'world', kind: msg.kind, data: msg.data,
        from: player.id, name: player.name }, player.id);
      break;
    }
    case 'ping':
      sendTo(player, { t: 'pong' });
      break;
  }
}

/* heartbeat: derruba conexao morta (celular que sumiu da rede) */
setInterval(() => {
  for (const room of rooms.values()) {
    for (const p of room.values()) {
      if (!p.alive) { p.socket.destroy(); continue; }
      p.alive = false;
      /* ping frame */
      if (!p.socket.destroyed) {
        try { p.socket.write(Buffer.from([0x89, 0])); } catch (e) {}
      }
    }
  }
}, 30000);

server.listen(PORT, () => {
  console.log('Tucurui Online no ar na porta ' + PORT +
    ' (WebSocket em /ws, max ' + MAX_PLAYERS + ' por sala, admin ' +
    (ADMIN_CODE ? 'ligado' : 'desligado') + ')');
});
