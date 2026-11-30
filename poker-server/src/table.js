// table.js — authoritative No-Limit Texas Hold'em table engine.
// Virtual chips only. 6 seats, 20s turn timer, standard rules:
// button rotates clockwise, SB left of button, BB next (2x SB); heads-up the
// button posts SB and acts first pre-flop, last post-flop; minimum raise =
// size of previous bet/raise; a short all-in (< full raise) does NOT reopen
// betting; side pots settle from the smallest bet level up.

const { newDeck, shuffle, toStrings } = require('./cards');
const { evaluate7, compare } = require('./evaluator');

const TURN_TIMEOUT_MS = 20_000;
const SEATS = 6;

class Table {
  constructor({ id, name, smallBlind, bigBlind, minBuyIn, maxBuyIn }) {
    this.id = id;
    this.name = name;
    this.smallBlind = smallBlind;
    this.bigBlind = bigBlind;
    this.minBuyIn = minBuyIn;
    this.maxBuyIn = maxBuyIn;
    this.seats = Array(SEATS).fill(null); // {playerId,nickname,stack,token,connected}
    this.button = -1; // seat index, -1 = no hand yet
    this.hand = null;
    this.listeners = new Map(); // event -> [fn]
    this.startTimer = null;
  }

  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    this.listeners.get(event).push(fn);
  }
  emit(event, data) {
    for (const fn of this.listeners.get(event) || []) fn(data);
  }

  occupiedSeats() {
    return this.seats.map((s, i) => (s ? i : -1)).filter((i) => i >= 0);
  }
  seatedPlayers() {
    return this.occupiedSeats().map((i) => ({ seat: i, ...this.seats[i] }));
  }
  playersWithChips() {
    return this.occupiedSeats().filter((i) => this.seats[i].stack > 0);
  }
  findSeatByPlayer(playerId) {
    return this.seats.findIndex((s) => s && s.playerId === playerId);
  }
  nextSeat(from, predicate) {
    for (let step = 1; step <= SEATS; step++) {
      const i = (from + step) % SEATS;
      if (predicate(i)) return i;
    }
    return -1;
  }

  // ---------- seating ----------
  sit(player, seat, buyIn) {
    if (seat < 0 || seat >= SEATS) return { ok: false, error: 'bad seat' };
    if (this.seats[seat]) return { ok: false, error: 'seat taken' };
    if (this.findSeatByPlayer(player.playerId) >= 0) return { ok: false, error: 'already seated' };
    if (buyIn < this.minBuyIn || buyIn > this.maxBuyIn) return { ok: false, error: 'buy-in out of range' };
    this.seats[seat] = { ...player, stack: buyIn, connected: true };
    this.emit('player_sat', { tableId: this.id, seat, playerId: player.playerId, nickname: player.nickname, stack: buyIn });
    this.maybeStartHand();
    return { ok: true };
  }

  stand(playerId) {
    const seat = this.findSeatByPlayer(playerId);
    if (seat < 0) return { ok: false, error: 'not seated' };
    const p = this.seats[seat];
    if (this.hand && this.hand.players[seat] && !this.hand.players[seat].folded) {
      this.applyFold(seat, 'stood up');
    }
    this.seats[seat] = null;
    this.emit('player_left', { tableId: this.id, seat, playerId, nickname: p.nickname, stackReturned: p.stack });
    return { ok: true, stackReturned: p.stack };
  }

  setConnected(playerId, connected) {
    const seat = this.findSeatByPlayer(playerId);
    if (seat < 0) return;
    this.seats[seat].connected = connected;
    this.emit('player_connection', { tableId: this.id, seat, playerId, connected });
  }

  // ---------- hand lifecycle ----------
  maybeStartHand() {
    if (this.hand) return;
    if (this.playersWithChips().length < 2) return;
    if (this.startTimer) return;
    this.startTimer = setTimeout(() => { this.startTimer = null; this.startHand(); }, 3000);
    this.emit('hand_scheduled', { tableId: this.id, startsInMs: 3000 });
  }

  startHand() {
    const eligible = this.playersWithChips();
    if (eligible.length < 2) return;
    // Rotate button to next occupied seat with chips.
    this.button = this.button < 0
      ? eligible[0]
      : this.nextSeat(this.button, (i) => eligible.includes(i));
    if (this.button < 0) this.button = eligible[0];

    const deck = shuffle(newDeck());
    const players = {};
    for (const seat of eligible) {
      players[seat] = {
        cards: [deck.pop(), deck.pop()],
        folded: false, allIn: false, betStreet: 0, betTotal: 0, acted: false,
      };
    }
    // Deal order is one card at a time clockwise from SB; equivalent 2-card
    // hands are already dealt above (order does not affect fairness).
    this.hand = {
      deck, community: [], street: 'preflop',
      players, button: this.button,
      currentBet: 0, minRaise: this.bigBlind, lastAggressor: null,
      needAct: new Set(), turnSeat: -1, turnDeadline: 0, pot: 0,
    };
    this.postBlinds();
    this.emit('hand_started', this.publicHandState(null, true));
    this.beginBettingRound();
  }

  postBlinds() {
    const h = this.hand;
    const headsUp = Object.keys(h.players).length === 2;
    const sbSeat = headsUp ? h.button : this.nextSeat(h.button, (i) => h.players[i]);
    const bbSeat = this.nextSeat(sbSeat, (i) => h.players[i]);
    this.postBet(sbSeat, this.smallBlind);
    this.postBet(bbSeat, this.bigBlind);
    h.currentBet = this.bigBlind;
    h.sbSeat = sbSeat; h.bbSeat = bbSeat;
  }

  postBet(seat, amount) {
    const h = this.hand;
    const p = this.seats[seat];
    const paid = Math.min(amount, p.stack);
    p.stack -= paid;
    h.players[seat].betStreet += paid;
    h.players[seat].betTotal += paid;
    h.pot += paid;
    if (p.stack === 0) h.players[seat].allIn = true;
    return paid;
  }

  activeSeats() {
    return Object.keys(this.hand.players).map(Number).filter((s) => !this.hand.players[s].folded);
  }
  canActSeats() {
    return this.activeSeats().filter((s) => !this.hand.players[s].allIn);
  }

  beginBettingRound() {
    const h = this.hand;
    const headsUp = Object.keys(h.players).length === 2;
    let first;
    if (h.street === 'preflop') {
      first = headsUp ? h.button : this.nextSeat(h.bbSeat, (i) => h.players[i] && !h.players[i].folded);
    } else {
      first = this.nextSeat(h.button, (i) => h.players[i] && !h.players[i].folded && !h.players[i].allIn);
    }
    h.needAct = new Set(this.canActSeats());
    for (const s of Object.keys(h.players).map(Number)) h.players[s].acted = false;
    if (h.street !== 'preflop') { h.currentBet = 0; h.minRaise = this.bigBlind; }
    if (this.canActSeats().length === 0) { this.endBettingRound(true); return; }
    if (this.onlyOneCanAct()) { this.endBettingRound(true); return; }
    this.setTurn(first);
  }

  onlyOneCanAct() {
    // Betting is over when at most one player can still act AND everyone who
    // can act has matched the current bet.
    const can = this.canActSeats();
    if (can.length <= 1) {
      const h = this.hand;
      return can.every((s) => h.players[s].betStreet === h.currentBet);
    }
    return false;
  }

  setTurn(seat) {
    const h = this.hand;
    h.turnSeat = seat;
    h.turnDeadline = Date.now() + TURN_TIMEOUT_MS;
    this.clearTimer();
    this.turnTimer = setTimeout(() => this.onTurnTimeout(seat), TURN_TIMEOUT_MS);
    this.emit('turn', { tableId: this.id, seat, deadline: h.turnDeadline, timeoutMs: TURN_TIMEOUT_MS });
  }

  clearTimer() {
    if (this.turnTimer) { clearTimeout(this.turnTimer); this.turnTimer = null; }
  }

  onTurnTimeout(seat) {
    const h = this.hand;
    if (!h || h.turnSeat !== seat) return;
    const p = h.players[seat];
    if (!p || p.folded || p.allIn) return;
    const toCall = h.currentBet - p.betStreet;
    if (toCall <= 0) this.applyAction(seat, 'check', 0, true);
    else this.applyAction(seat, 'fold', 0, true);
  }

  // ---------- actions ----------
  legalActions(seat) {
    const h = this.hand;
    if (!h || h.turnSeat !== seat) return [];
    const p = h.players[seat];
    if (!p || p.folded || p.allIn) return [];
    const toCall = h.currentBet - p.betStreet;
    const stack = this.seats[seat].stack;
    const acts = ['fold'];
    if (toCall <= 0) acts.push('check');
    else if (stack > 0) acts.push('call');
    const minTotal = h.currentBet + h.minRaise;
    if (stack + p.betStreet >= minTotal) acts.push('raise');
    else if (stack > 0 && toCall > 0) acts.push('allin');
    if (stack > 0 && toCall <= 0) acts.push('bet');
    return acts;
  }

  doAction(playerId, action, amount = 0) {
    const seat = this.findSeatByPlayer(playerId);
    const h = this.hand;
    if (seat < 0) return { ok: false, error: 'not seated' };
    if (!h) return { ok: false, error: 'no hand in progress' };
    if (h.turnSeat !== seat) return { ok: false, error: 'not your turn' };
    return this.applyAction(seat, action, amount, false);
  }

  applyAction(seat, action, amount, auto) {
    const h = this.hand;
    const p = h.players[seat];
    const stack = this.seats[seat].stack;
    const toCall = h.currentBet - p.betStreet;
    let applied = action;
    let betAmount = 0;

    if (action === 'fold') {
      return this.applyFold(seat, auto ? 'timeout' : 'fold');
    }
    if (action === 'check') {
      if (toCall > 0) return { ok: false, error: 'cannot check, must call or fold' };
    } else if (action === 'call') {
      if (toCall <= 0) return { ok: false, error: 'nothing to call' };
      betAmount = Math.min(toCall, stack);
      this.postBet(seat, betAmount);
      if (this.seats[seat].stack === 0) { p.allIn = true; applied = 'allin'; }
    } else if (action === 'bet' || action === 'raise') {
      const target = amount; // total bet this street
      const minTotal = h.currentBet + h.minRaise;
      if (toCall > 0 && target < minTotal && target < p.betStreet + stack) {
        return { ok: false, error: `minimum raise to ${minTotal}` };
      }
      if (target <= h.currentBet) return { ok: false, error: 'raise must exceed current bet' };
      if (target > p.betStreet + stack) return { ok: false, error: 'not enough chips' };
      const fullRaise = target >= minTotal;
      betAmount = target - p.betStreet;
      this.postBet(seat, betAmount);
      const raisedBy = target - h.currentBet;
      h.currentBet = target;
      if (fullRaise) {
        h.minRaise = raisedBy;
        h.needAct = new Set(this.canActSeats().filter((s) => s !== seat));
        h.lastAggressor = seat;
      } else {
        // Short all-in: does NOT reopen betting.
        h.needAct.delete(seat);
        if (this.seats[seat].stack === 0) p.allIn = true;
      }
      if (this.seats[seat].stack === 0) { p.allIn = true; applied = 'allin'; }
    } else if (action === 'allin') {
      if (stack <= 0) return { ok: false, error: 'no chips' };
      const target = p.betStreet + stack;
      const minTotal = h.currentBet + h.minRaise;
      const fullRaise = target >= minTotal && target > h.currentBet;
      betAmount = stack;
      this.postBet(seat, betAmount);
      p.allIn = true;
      if (fullRaise) {
        h.minRaise = target - h.currentBet;
        h.currentBet = target;
        h.needAct = new Set(this.canActSeats().filter((s) => s !== seat));
        h.lastAggressor = seat;
      } else if (target > h.currentBet) {
        h.currentBet = target;
        h.needAct.delete(seat);
      } else {
        h.needAct.delete(seat);
      }
      applied = 'allin';
    } else {
      return { ok: false, error: 'unknown action' };
    }

    p.acted = true;
    h.needAct.delete(seat);
    this.emit('action', {
      tableId: this.id, seat, playerId: this.seats[seat].playerId,
      nickname: this.seats[seat].nickname, action: applied, amount: betAmount,
      auto, pot: h.pot, currentBet: h.currentBet,
      stacks: this.stacksView(),
    });
    this.advanceAfterAction();
    return { ok: true, action: applied };
  }

  applyFold(seat, reason) {
    const h = this.hand;
    const p = h.players[seat];
    p.folded = true;
    h.needAct.delete(seat);
    this.emit('action', {
      tableId: this.id, seat, playerId: this.seats[seat].playerId,
      nickname: this.seats[seat].nickname, action: 'fold', amount: 0,
      auto: reason === 'timeout' || reason === 'stood up', pot: h.pot,
      currentBet: h.currentBet, stacks: this.stacksView(),
    });
    const remaining = this.activeSeats();
    if (remaining.length === 1) {
      this.awardToLastPlayer(remaining[0]);
      return { ok: true, action: 'fold' };
    }
    if (h.turnSeat === seat) this.advanceAfterAction();
    return { ok: true, action: 'fold' };
  }

  advanceAfterAction() {
    const h = this.hand;
    if (!h) return;
    if (this.activeSeats().length <= 1) return; // handled by award
    if (h.needAct.size === 0) { this.endBettingRound(false); return; }
    // Next player clockwise from current turn seat who still needs to act.
    let next = this.nextSeat(h.turnSeat, (i) => h.needAct.has(i));
    if (next < 0) { this.endBettingRound(false); return; }
    this.setTurn(next);
  }

  endBettingRound(allInRunout) {
    const h = this.hand;
    this.clearTimer();
    for (const s of Object.keys(h.players).map(Number)) {
      h.players[s].betStreet = 0;
      h.players[s].acted = false;
    }
    h.currentBet = 0;
    h.minRaise = this.bigBlind;
    if (this.activeSeats().length === 1) {
      this.awardToLastPlayer(this.activeSeats()[0]);
      return;
    }
    if (h.street === 'river') { this.showdown(); return; }
    if (allInRunout || this.canActSeats().length <= 1) {
      // Deal remaining streets with no more betting, then showdown.
      while (h.street !== 'river') this.dealNextStreet(true);
      this.dealNextStreet(true); // river if not yet dealt
      this.showdown();
      return;
    }
    this.dealNextStreet(false);
    this.beginBettingRound();
  }

  dealNextStreet(silent) {
    const h = this.hand;
    h.deck.pop(); // burn
    if (h.street === 'preflop') {
      h.community.push(h.deck.pop(), h.deck.pop(), h.deck.pop());
      h.street = 'flop';
    } else if (h.street === 'flop') {
      h.community.push(h.deck.pop());
      h.street = 'turn';
    } else if (h.street === 'turn') {
      h.community.push(h.deck.pop());
      h.street = 'river';
    }
    if (!silent) {
      this.emit('street', { tableId: this.id, street: h.street, community: toStrings(h.community), pot: h.pot });
    }
  }

  // ---------- showdown & pots ----------
  computeSidePots() {
    const h = this.hand;
    const levels = [...new Set(Object.values(h.players).map((p) => p.betTotal))].sort((a, b) => a - b);
    const pots = [];
    let prev = 0;
    for (const level of levels) {
      if (level <= 0) continue;
      const contributors = Object.keys(h.players).map(Number).filter((s) => h.players[s].betTotal >= level);
      const amount = (level - prev) * contributors.length;
      const eligible = contributors.filter((s) => !h.players[s].folded);
      pots.push({ amount, eligible });
      prev = level;
    }
    return pots;
  }

  awardToLastPlayer(seat) {
    const h = this.hand;
    this.clearTimer();
    const amount = h.pot;
    this.seats[seat].stack += amount;
    this.emit('hand_ended', {
      tableId: this.id, winners: [{ seat, playerId: this.seats[seat].playerId, nickname: this.seats[seat].nickname, amount, hand: null, wonBy: 'fold' }],
      community: toStrings(h.community), pot: amount, stacks: this.stacksView(),
    });
    this.hand = null;
    this.emit('table_state', this.publicTableState());
    this.maybeStartHand();
  }

  showdown() {
    const h = this.hand;
    this.clearTimer();
    const hands = {};
    for (const seat of this.activeSeats()) {
      const cards = [...h.players[seat].cards, ...h.community];
      hands[seat] = evaluate7(cards);
    }
    const pots = this.computeSidePots();
    const payouts = {}; // seat -> amount
    const winners = [];
    for (const pot of pots) {
      let best = null;
      for (const s of pot.eligible) {
        if (!best || compare(hands[s], hands[best]) > 0) best = s;
      }
      const tied = pot.eligible.filter((s) => compare(hands[s], hands[best]) === 0);
      // Odd chips go to the earliest seat clockwise from the button.
      const ordered = tied.slice().sort((a, b) => {
        const da = (a - h.button + SEATS) % SEATS;
        const db = (b - h.button + SEATS) % SEATS;
        return da - db;
      });
      const share = Math.floor(pot.amount / ordered.length);
      let remainder = pot.amount - share * ordered.length;
      for (const s of ordered) {
        let amt = share + (remainder > 0 ? 1 : 0);
        if (remainder > 0) remainder -= 1;
        payouts[s] = (payouts[s] || 0) + amt;
      }
    }
    for (const [seat, amt] of Object.entries(payouts)) {
      this.seats[seat].stack += amt;
      winners.push({
        seat: Number(seat), playerId: this.seats[seat].playerId,
        nickname: this.seats[seat].nickname, amount: amt,
        hand: hands[seat].name, handCards: toStrings(hands[seat].best5),
      });
    }
    const revealed = this.activeSeats().map((s) => ({
      seat: s, playerId: this.seats[s].playerId, nickname: this.seats[s].nickname,
      cards: toStrings(h.players[s].cards), hand: hands[s].name,
    }));
    this.emit('showdown', {
      tableId: this.id, community: toStrings(h.community), revealed,
      winners, pots: pots.map((p) => ({ amount: p.amount, eligible: p.eligible })),
      pot: h.pot, stacks: this.stacksView(),
    });
    this.emit('hand_ended', {
      tableId: this.id, winners, community: toStrings(h.community), pot: h.pot, stacks: this.stacksView(),
    });
    this.hand = null;
    this.emit('table_state', this.publicTableState());
    this.maybeStartHand();
  }

  // ---------- state views ----------
  stacksView() {
    const out = {};
    this.seats.forEach((s, i) => { if (s) out[i] = s.stack; });
    return out;
  }

  publicTableState() {
    return {
      tableId: this.id, name: this.name,
      smallBlind: this.smallBlind, bigBlind: this.bigBlind,
      minBuyIn: this.minBuyIn, maxBuyIn: this.maxBuyIn,
      seats: this.seats.map((s, i) => (s ? {
        seat: i, playerId: s.playerId, nickname: s.nickname,
        stack: s.stack, connected: s.connected,
      } : null)),
      button: this.button,
      handInProgress: !!this.hand,
    };
  }

  publicHandState(forPlayerId, includePrivate) {
    const h = this.hand;
    const base = this.publicTableState();
    if (!h) return base;
    const mySeat = forPlayerId ? this.findSeatByPlayer(forPlayerId) : -1;
    const players = {};
    for (const [seat, p] of Object.entries(h.players)) {
      players[seat] = {
        folded: p.folded, allIn: p.allIn, betStreet: p.betStreet, betTotal: p.betTotal,
        cards: Number(seat) === mySeat ? toStrings(p.cards) : (p.folded ? [] : null),
      };
    }
    return {
      ...base,
      street: h.street, community: toStrings(h.community), pot: h.pot,
      currentBet: h.currentBet, minRaise: h.minRaise,
      turnSeat: h.turnSeat, turnDeadline: h.turnDeadline,
      players,
      legalActions: mySeat >= 0 ? this.legalActions(mySeat) : [],
    };
  }
}

module.exports = { Table, TURN_TIMEOUT_MS, SEATS };
