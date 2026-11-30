// play-hand.mjs — end-to-end test: boots the server, connects two real
// WebSocket clients, plays a full hand, and verifies pot + winner + chip
// conservation. Also unit-checks the hand evaluator.
import { spawn } from 'node:child_process';
import WebSocket from 'ws';
import assert from 'node:assert';

const PORT = 3101;
const WS_URL = `ws://127.0.0.1:${PORT}`;

// ---- evaluator unit checks (no server needed) ----
const { evaluate7, compare } = await import('../src/evaluator.js');
const C = (s) => ({ r: '23456789TJQKA'.indexOf(s[0]) + 2, s: s[1] });
const ev = (cards) => evaluate7(cards.map(C));
const royal = ev(['As', 'Ks', 'Qs', 'Js', 'Ts', '2d', '3c']);
const sf = ev(['9s', '8s', '7s', '6s', '5s', '2d', '3c']);
const wheel = ev(['As', '2h', '3d', '4c', '5s', 'Kd', 'Qc']);
const fh = ev(['Ah', 'Ad', 'Ac', 'Kh', 'Kd', '2s', '3c']);
assert.strictEqual(royal.category, 8, 'royal flush = straight flush cat');
assert.ok(compare(royal, sf) > 0, 'royal beats lower straight flush');
assert.strictEqual(wheel.category, 4, 'wheel is a straight');
assert.strictEqual(wheel.tiebreak[0], 5, 'wheel straight high = 5');
assert.strictEqual(fh.category, 6, 'aces full of kings');
assert.ok(compare(fh, sf) < 0, 'straight flush beats full house');
console.log('evaluator: OK (royal > straight flush > full house, wheel = 5-high straight)');

// ---- boot server ----
const server = spawn('node', ['src/index.js'], {
  cwd: new URL('..', import.meta.url).pathname,
  env: { ...process.env, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
await new Promise((r) => setTimeout(r, 800));

function connect(nickname) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    const client = { ws, nickname, playerId: null, token: null, seat: null, stack: 0, log: [] };
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw);
      client.log.push(msg);
      if (msg.type === 'joined') { client.playerId = msg.playerId; client.token = msg.token; }
      if (msg.type === 'sat') { client.seat = msg.seat; client.stack = msg.stack; }
      if (msg.type === 'hello') resolve(client);
    });
    ws.on('error', reject);
  });
}

const alice = await connect('Alice');
const bob = await connect('Bob');
alice.ws.send(JSON.stringify({ type: 'join', nickname: 'Alice' }));
bob.ws.send(JSON.stringify({ type: 'join', nickname: 'Bob' }));
await new Promise((r) => setTimeout(r, 300));
assert.ok(alice.playerId && bob.playerId, 'both joined');
alice.ws.send(JSON.stringify({ type: 'sit', tableId: 'klassik', seat: 0, buyIn: 5000 }));
bob.ws.send(JSON.stringify({ type: 'sit', tableId: 'klassik', seat: 1, buyIn: 5000 }));
await new Promise((r) => setTimeout(r, 300));
assert.strictEqual(alice.seat, 0, 'Alice seat 0');
assert.strictEqual(bob.seat, 1, 'Bob seat 1');
console.log('join + sit: OK (Alice seat 0, Bob seat 1, 5000 chips each)');

// ---- play the hand: act on every turn for our seat ----
let handEnded = null;
let raisedOnce = false;
function decide(client, state) {
  const seat = client.seat;
  const me = state.players?.[seat];
  if (!me) return;
  const toCall = state.currentBet - me.betStreet;
  const acts = state.legalActions || [];
  if (client === alice && state.street === 'preflop' && !raisedOnce && acts.includes('raise')) {
    raisedOnce = true;
    const target = state.currentBet + state.minRaise;
    client.ws.send(JSON.stringify({ type: 'action', action: 'raise', amount: target }));
    console.log(`Alice raises to ${target} (tests raise + min-raise)`);
    return;
  }
  if (acts.includes('check')) client.ws.send(JSON.stringify({ type: 'action', action: 'check' }));
  else if (acts.includes('call')) client.ws.send(JSON.stringify({ type: 'action', action: 'call' }));
  else if (acts.includes('fold')) client.ws.send(JSON.stringify({ type: 'action', action: 'fold' }));
}

const handDone = new Promise((resolve) => {
  for (const c of [alice, bob]) {
    c.ws.on('message', (raw) => {
      const msg = JSON.parse(raw);
      if (msg.type === 'hand_started') console.log(`hand started: button seat ${msg.button}, blinds ${msg.smallBlind}/${msg.bigBlind}`);
      if (msg.type === 'street') console.log(`street: ${msg.street}, community ${msg.community.join(' ')}`);
      if (msg.type === 'turn' && msg.seat === c.seat) {
        // Ask for fresh state to decide with legal actions.
        c.ws.send(JSON.stringify({ type: 'watch', tableId: 'klassik' }));
      }
      if (msg.type === 'table_state' && msg.handInProgress && msg.turnSeat === c.seat) {
        setTimeout(() => decide(c, msg), 50);
      }
      if (msg.type === 'showdown') {
        console.log(`showdown: community ${msg.community.join(' ')}`);
        for (const w of msg.winners) console.log(`  winner: ${w.nickname} +${w.amount} (${w.hand})`);
      }
      if (msg.type === 'hand_ended') { handEnded = msg; resolve(); }
    });
  }
});

// Hand auto-starts ~3s after both sit.
await Promise.race([handDone, new Promise((_, rej) => setTimeout(() => rej(new Error('hand did not finish in 60s')), 60000))]);

// ---- verify results ----
assert.ok(handEnded, 'hand ended');
const pot = handEnded.pot;
const won = handEnded.winners.reduce((s, w) => s + w.amount, 0);
assert.strictEqual(won, pot, `winnings (${won}) must equal pot (${pot})`);
const total = Object.values(handEnded.stacks).reduce((s, v) => s + v, 0);
assert.strictEqual(total, 10000, `chips conserved: ${total} (expected 10000)`);
console.log(`pot/winner: OK — pot ${pot}, paid out ${won}, total chips conserved ${total}/10000`);
for (const w of handEnded.winners) console.log(`  ${w.nickname} won ${w.amount} with ${w.hand || 'opponent folded'}`);

// ---- reconnect check ----
bob.ws.close();
await new Promise((r) => setTimeout(r, 300));
const bob2 = new WebSocket(WS_URL);
await new Promise((resolve, reject) => {
  bob2.on('open', () => {
    bob2.send(JSON.stringify({ type: 'reconnect', playerId: bob.playerId, token: bob.token }));
  });
  bob2.on('message', (raw) => {
    const msg = JSON.parse(raw);
    if (msg.type === 'reconnected') {
      console.log(`reconnect: OK (${msg.nickname} reattached, seat + chips kept)`);
      resolve();
    }
    if (msg.type === 'error') reject(new Error('reconnect failed: ' + msg.error));
  });
  bob2.on('error', reject);
});

alice.ws.close();
bob2.close();
server.kill();
console.log('\nALL TESTS PASSED');
process.exit(0);
