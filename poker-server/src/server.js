// server.js — authoritative multiplayer poker server (virtual chips only).
// No real money, no crypto, no payments of any kind.
const http = require('node:http');
const crypto = require('node:crypto');
const WebSocket = require('ws');
const { Table } = require('./table');

const PORT = Number(process.env.PORT || 3000);
const DISCONNECT_GRACE_MS = 120_000; // disconnected player keeps seat for 2 min

// 8 tables, matching the 3D casino game.
const TABLE_CONFIGS = [
  { id: 'baslangic', name: 'Başlanğıc', smallBlind: 10, bigBlind: 20, minBuyIn: 400, maxBuyIn: 2000 },
  { id: 'klassik', name: 'Klassik', smallBlind: 25, bigBlind: 50, minBuyIn: 1000, maxBuyIn: 5000 },
  { id: 'pro', name: 'Pro', smallBlind: 50, bigBlind: 100, minBuyIn: 2000, maxBuyIn: 10000 },
  { id: 'vip', name: 'VIP', smallBlind: 100, bigBlind: 200, minBuyIn: 4000, maxBuyIn: 20000 },
  { id: 'aciq', name: 'Açıq', smallBlind: 25, bigBlind: 50, minBuyIn: 1000, maxBuyIn: 5000 },
  { id: 'serq', name: 'Şərq', smallBlind: 50, bigBlind: 100, minBuyIn: 2000, maxBuyIn: 10000 },
  { id: 'cenub', name: 'Cənub', smallBlind: 10, bigBlind: 20, minBuyIn: 400, maxBuyIn: 2000 },
  { id: 'qizil', name: 'Qızıl', smallBlind: 100, bigBlind: 200, minBuyIn: 4000, maxBuyIn: 20000 },
];

const tables = new Map(TABLE_CONFIGS.map((c) => [c.id, new Table(c)]));

// playerId -> { playerId, nickname, token, socket, tableId, disconnectTimer }
const players = new Map();
// tableId -> Set<socket> (spectators + seated players)
const tableSockets = new Map(TABLE_CONFIGS.map((c) => [c.id, new Set()]));

function send(ws, msg) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}
function sendError(ws, error, ref) {
  send(ws, { type: 'error', error, ref: ref || null });
}

function tableStateFor(table, playerId) {
  return table.publicHandState(playerId, true);
}

function broadcastToTable(tableId, msg, personalize) {
  for (const ws of tableSockets.get(tableId) || []) {
    if (personalize && ws.playerId) {
      send(ws, personalize(ws.playerId));
    } else {
      send(ws, msg);
    }
  }
}

function attachTable(table) {
  const events = ['player_sat', 'player_left', 'player_connection', 'hand_scheduled',
    'action', 'turn', 'street', 'showdown', 'hand_ended'];
  for (const ev of events) {
    table.on(ev, (data) => broadcastToTable(table.id, { type: ev, ...data }));
  }
  table.on('hand_started', () => {
    broadcastToTable(table.id, null, (playerId) => ({ type: 'hand_started', ...tableStateFor(table, playerId) }));
  });
  table.on('table_state', () => {
    broadcastToTable(table.id, null, (playerId) => ({ type: 'table_state', ...tableStateFor(table, playerId) }));
  });
}
for (const t of tables.values()) attachTable(t);

function removePlayerFromTable(player, reason) {
  const table = player.tableId ? tables.get(player.tableId) : null;
  if (table) {
    const seat = table.findSeatByPlayer(player.playerId);
    if (seat >= 0) table.stand(player.playerId);
    tableSockets.get(player.tableId)?.delete(player.socket);
  }
  player.tableId = null;
}

function handleMessage(ws, raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { return sendError(ws, 'bad json'); }
  const type = msg.type;

  if (type === 'ping') return send(ws, { type: 'pong' });

  if (type === 'join') {
    const nickname = String(msg.nickname || '').trim().slice(0, 20);
    if (!nickname) return sendError(ws, 'nickname required', 'join');
    const playerId = crypto.randomUUID();
    const token = crypto.randomBytes(16).toString('hex');
    const player = { playerId, nickname, token, socket: ws, tableId: null, disconnectTimer: null };
    players.set(playerId, player);
    ws.playerId = playerId;
    return send(ws, { type: 'joined', playerId, token, nickname });
  }

  if (type === 'reconnect') {
    const p = players.get(msg.playerId);
    if (!p || p.token !== msg.token) return sendError(ws, 'invalid session', 'reconnect');
    if (p.socket && p.socket !== ws && p.socket.readyState === WebSocket.OPEN) p.socket.close();
    if (p.disconnectTimer) { clearTimeout(p.disconnectTimer); p.disconnectTimer = null; }
    p.socket = ws;
    ws.playerId = p.playerId;
    send(ws, { type: 'reconnected', playerId: p.playerId, nickname: p.nickname });
    if (p.tableId) {
      const table = tables.get(p.tableId);
      table.setConnected(p.playerId, true);
      send(ws, { type: 'table_state', ...tableStateFor(table, p.playerId) });
    }
    return;
  }

  if (type === 'list_tables') {
    return send(ws, {
      type: 'tables',
      tables: TABLE_CONFIGS.map((c) => {
        const t = tables.get(c.id);
        return { ...c, players: t.occupiedSeats().length, handInProgress: !!t.hand };
      }),
    });
  }

  const player = ws.playerId ? players.get(ws.playerId) : null;
  if (!player && type !== 'watch') return sendError(ws, 'join first', type);

  if (type === 'watch') {
    const table = tables.get(msg.tableId);
    if (!table) return sendError(ws, 'no such table', 'watch');
    tableSockets.get(msg.tableId).add(ws);
    ws.watching = msg.tableId;
    return send(ws, { type: 'table_state', ...tableStateFor(table, player ? player.playerId : null) });
  }

  if (type === 'sit') {
    const table = tables.get(msg.tableId);
    if (!table) return sendError(ws, 'no such table', 'sit');
    if (player.tableId && player.tableId !== msg.tableId) removePlayerFromTable(player, 'moved');
    const buyIn = Number(msg.buyIn);
    const res = table.sit({ playerId: player.playerId, nickname: player.nickname }, Number(msg.seat), buyIn);
    if (!res.ok) return sendError(ws, res.error, 'sit');
    player.tableId = msg.tableId;
    tableSockets.get(msg.tableId).add(ws);
    return send(ws, { type: 'sat', tableId: msg.tableId, seat: Number(msg.seat), stack: buyIn });
  }

  if (type === 'stand' || type === 'leave_table') {
    if (!player.tableId) return sendError(ws, 'not at a table', type);
    const table = tables.get(player.tableId);
    const res = table.stand(player.playerId);
    if (!res.ok) return sendError(ws, res.error, type);
    tableSockets.get(player.tableId).delete(ws);
    player.tableId = null;
    return send(ws, { type: 'left_table', stackReturned: res.stackReturned });
  }

  if (type === 'action') {
    if (!player.tableId) return sendError(ws, 'not at a table', 'action');
    const table = tables.get(player.tableId);
    const res = table.doAction(player.playerId, msg.action, Number(msg.amount || 0));
    if (!res.ok) return sendError(ws, res.error, 'action');
    return send(ws, { type: 'action_ok', action: res.action });
  }

  if (type === 'chat') {
    if (!player.tableId) return sendError(ws, 'not at a table', 'chat');
    const text = String(msg.text || '').trim().slice(0, 200);
    if (!text) return;
    return broadcastToTable(player.tableId, {
      type: 'chat', playerId: player.playerId, nickname: player.nickname, text,
    });
  }

  return sendError(ws, 'unknown message type', type);
}

function onClose(ws) {
  const player = ws.playerId ? players.get(ws.playerId) : null;
  if (ws.watching && !player) tableSockets.get(ws.watching)?.delete(ws);
  if (!player) return;
  if (player.socket !== ws) return; // already replaced by a reconnect
  const table = player.tableId ? tables.get(player.tableId) : null;
  if (table) table.setConnected(player.playerId, false);
  // Grace period: keep the seat + chips, auto-stand afterwards.
  player.disconnectTimer = setTimeout(() => {
    const t = player.tableId ? tables.get(player.tableId) : null;
    if (t && t.findSeatByPlayer(player.playerId) >= 0) t.stand(player.playerId);
    if (player.tableId) tableSockets.get(player.tableId)?.delete(ws);
    player.tableId = null;
    player.disconnectTimer = null;
  }, DISCONNECT_GRACE_MS);
}

// ---- HTTP + WebSocket bootstrap ----
const httpServer = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, tables: [...tables.values()].map((t) => ({ id: t.id, players: t.occupiedSeats().length, hand: !!t.hand })) }));
    return;
  }
  res.writeHead(404);
  res.end('poker server (websocket only)');
});

const wss = new WebSocket.Server({ server: httpServer });
wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (raw) => handleMessage(ws, raw));
  ws.on('close', () => onClose(ws));
  ws.on('error', () => {});
  send(ws, { type: 'hello', tables: TABLE_CONFIGS.map((c) => c.id), turnTimeoutMs: 20000 });
});

// Heartbeat: drop dead sockets.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);

httpServer.listen(PORT, () => {
  console.log(`Poker server listening on port ${PORT} (virtual chips only)`);
  console.log(`Tables: ${TABLE_CONFIGS.map((c) => `${c.name} ${c.smallBlind}/${c.bigBlind}`).join(', ')}`);
});

module.exports = { httpServer, tables, players };
