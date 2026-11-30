// cards.js — deck, shuffle, card helpers (virtual chips only, no money).
// Card: { r: 2..14 (11=J, 12=Q, 13=K, 14=A), s: 's' | 'h' | 'd' | 'c' }
// Serialised on the wire as e.g. "As", "Td", "7h".
const crypto = require('node:crypto');

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
const SUITS = ['s', 'h', 'd', 'c'];

function newDeck() {
  const deck = [];
  for (const s of SUITS) for (let r = 2; r <= 14; r++) deck.push({ r, s });
  return deck;
}

// Fisher-Yates with crypto randomness (uniform, unbiased).
function shuffle(deck) {
  for (let i = deck.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function toString(card) {
  return RANKS[card.r - 2] + card.s;
}

function fromString(str) {
  return { r: RANKS.indexOf(str[0]) + 2, s: str[1] };
}

function toStrings(cards) {
  return cards.map(toString);
}

module.exports = { newDeck, shuffle, toString, fromString, toStrings };
