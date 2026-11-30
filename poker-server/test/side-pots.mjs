// side-pots.mjs — unit check of side-pot construction (no sockets).
import assert from 'node:assert';
import { Table } from '../src/table.js';

const t = new Table({ id: 'test', name: 'Test', smallBlind: 25, bigBlind: 50, minBuyIn: 100, maxBuyIn: 5000 });
t.sit({ playerId: 'a', nickname: 'A' }, 0, 5000);
t.sit({ playerId: 'b', nickname: 'B' }, 1, 5000);
t.sit({ playerId: 'c', nickname: 'C' }, 2, 5000);
clearTimeout(t.startTimer);
t.startHand();
const h = t.hand;
// Simulate: A all-in for 100, B bets 500, C bets 500 then folds.
h.players[0].betTotal = 100; h.players[0].allIn = true;
h.players[1].betTotal = 500;
h.players[2].betTotal = 500; h.players[2].folded = true;
h.pot = 1100;
const pots = t.computeSidePots();
assert.strictEqual(pots.length, 2, 'two pots');
assert.strictEqual(pots[0].amount, 300, 'main pot = 100 x 3 players');
assert.deepStrictEqual(pots[0].eligible.sort(), [0, 1], 'main pot eligible: A and B (C folded)');
assert.strictEqual(pots[1].amount, 800, 'side pot = 400 x 2 players');
assert.deepStrictEqual(pots[1].eligible, [1], 'side pot eligible: B only');
console.log('side pots: OK — main 300 (A,B), side 800 (B)');
console.log('ALL SIDE-POT TESTS PASSED');
process.exit(0);
