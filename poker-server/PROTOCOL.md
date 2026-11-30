# Poker Server Protocol (WebSocket, JSON)

Server: `ws://<host>:<port>` (default port 3000). Every message is a JSON
object with a `type` field. All chips are **virtual** — no money, no crypto,
no payments anywhere in this protocol.

## Connection flow (client)

```
client -> server: { "type": "join", "nickname": "Aysel" }
server -> client: { "type": "hello", "tables": ["baslangic", ...], "turnTimeoutMs": 20000 }
server -> client: { "type": "joined", "playerId": "<uuid>", "token": "<hex>", "nickname": "Aysel" }
```

Save `playerId` + `token` (e.g. localStorage). They are the reconnect
credential. If the socket drops, reconnect and send:

```
client -> server: { "type": "reconnect", "playerId": "<uuid>", "token": "<hex>" }
server -> client: { "type": "reconnected", "playerId": "<uuid>", "nickname": "Aysel" }
server -> client: { "type": "table_state", ... }   // only if seated at a table
```

A disconnected player keeps their seat and chips for 120 seconds; after
that the server auto-stands them (folds their hand if in one) and returns
their stack. While disconnected and it is their turn, the 20s timer
auto-folds them (or auto-checks if there is nothing to call).

## Tables

```
client -> server: { "type": "list_tables" }
server -> client: { "type": "tables", "tables": [
  { "id": "klassik", "name": "Klassik", "smallBlind": 25, "bigBlind": 50,
    "minBuyIn": 1000, "maxBuyIn": 5000, "players": 2, "handInProgress": true },
  ... 8 tables total
] }
```

| id | name | blinds | buy-in |
|----|------|--------|--------|
| baslangic | Başlanğıc | 10/20 | 400–2000 |
| klasik | Klassik | 25/50 | 1000–5000 |
| pro | Pro | 50/100 | 2000–10000 |
| vip | VIP | 100/200 | 4000–20000 |
| aciq | Açıq | 25/50 | 1000–5000 |
| serq | Şərq | 50/100 | 2000–10000 |
| cenub | Cənub | 10/20 | 400–2000 |
| qizil | Qızıl | 100/200 | 4000–20000 |

## Watching and sitting

```
client -> server: { "type": "watch", "tableId": "klassik" }
server -> client: { "type": "table_state", ... }   // full snapshot, no hole cards

client -> server: { "type": "sit", "tableId": "klassik", "seat": 0, "buyIn": 5000 }
server -> client: { "type": "sat", "tableId": "klassik", "seat": 0, "stack": 5000 }
server -> everyone at table: { "type": "player_sat", "tableId": "klassik", "seat": 0,
  "playerId": "<uuid>", "nickname": "Aysel", "stack": 5000 }

client -> server: { "type": "stand" }            // or "leave_table"
server -> client: { "type": "left_table", "stackReturned": 4800 }
server -> everyone at table: { "type": "player_left", "tableId": "klassik", "seat": 0,
  "playerId": "<uuid>", "nickname": "Aysel", "stackReturned": 4800 }
```

A hand auto-starts 3 seconds after at least 2 seated players have chips.
Players who sit mid-hand wait for the next hand.

## Table state snapshot (`table_state` / `hand_started`)

Sent to each player individually — hole cards are only included for the
receiving player (`cards: null` means "cards face down", `[]` means folded).

```json
{
  "type": "table_state",
  "tableId": "klassik", "name": "Klassik",
  "smallBlind": 25, "bigBlind": 50, "minBuyIn": 1000, "maxBuyIn": 5000,
  "seats": [
    { "seat": 0, "playerId": "<uuid>", "nickname": "Aysel", "stack": 4800, "connected": true },
    null, null, null, null, null
  ],
  "button": 0,
  "handInProgress": true,
  "street": "flop",
  "community": ["Th", "8d", "Ts"],
  "pot": 200,
  "currentBet": 100,
  "minRaise": 50,
  "turnSeat": 1,
  "turnDeadline": 1796065000000,
  "players": {
    "0": { "folded": false, "allIn": false, "betStreet": 100, "betTotal": 100, "cards": ["As", "Kd"] },
    "1": { "folded": false, "allIn": false, "betStreet": 100, "betTotal": 100, "cards": null }
  },
  "legalActions": ["fold", "check", "bet"]
}
```

`legalActions` is only populated for the player whose turn it is (the
receiver); otherwise it is `[]`.

## Playing a hand (server -> everyone at the table)

```
{ "type": "hand_scheduled", "tableId": "klassik", "startsInMs": 3000 }
{ "type": "hand_started", ...table_state... }   // personalised per player

{ "type": "turn", "tableId": "klassik", "seat": 1,
  "deadline": 1796065000000, "timeoutMs": 20000 }

{ "type": "action", "tableId": "klassik", "seat": 1, "playerId": "<uuid>",
  "nickname": "Aysel", "action": "raise", "amount": 50, "auto": false,
  "pot": 250, "currentBet": 150, "stacks": { "0": 4800, "1": 4650 } }

{ "type": "street", "tableId": "klassik", "street": "turn",
  "community": ["Th", "8d", "Ts", "Tc"], "pot": 400 }

{ "type": "showdown", "tableId": "klassik",
  "community": ["Th", "8d", "Ts", "Tc", "4h"],
  "revealed": [ { "seat": 0, "playerId": "<uuid>", "nickname": "Aysel",
                  "cards": ["As", "Kd"], "hand": "One Pair, Aces" } ],
  "winners": [ { "seat": 1, "playerId": "<uuid>", "nickname": "Tural",
                 "amount": 400, "hand": "Three of a Kind, 10s",
                 "handCards": ["Th", "Ts", "Tc", "Kd", "Ah"] } ],
  "pots": [ { "amount": 400, "eligible": [0, 1] } ],
  "pot": 400, "stacks": { "0": 4600, "1": 5400 } }

{ "type": "hand_ended", "tableId": "klassik", "winners": [ ...same as above... ],
  "community": [...], "pot": 400, "stacks": { ... } }
```

`action` values: `fold`, `check`, `call`, `raise`, `bet`, `allin`.
`auto: true` means the server acted for the player (turn timeout).
If everybody folds, `hand_ended` arrives with one winner and
`wonBy: "fold"` and no `showdown` event.

## Player actions (client -> server)

```
{ "type": "action", "action": "fold" }
{ "type": "action", "action": "check" }
{ "type": "action", "action": "call" }
{ "type": "action", "action": "raise", "amount": 150 }   // TOTAL bet this street
{ "type": "action", "action": "bet",   "amount": 100 }   // TOTAL bet this street
{ "type": "action", "action": "allin" }

server -> client: { "type": "action_ok", "action": "raise" }
  — or —
server -> client: { "type": "error", "error": "minimum raise to 150", "ref": "action" }
```

Rules enforced by the server:
- `raise`/`bet` `amount` is the **total** bet for the street, not the added
  amount. Minimum raise = size of the previous bet/raise.
- A short all-in (less than a full minimum raise) is accepted but does **not**
  reopen betting for players who already acted.
- Illegal actions are rejected with an `error` message; the turn stays with
  the same player.

## Chat (optional)

```
client -> server: { "type": "chat", "text": "Uğurlar!" }
server -> everyone at table: { "type": "chat", "playerId": "<uuid>",
  "nickname": "Aysel", "text": "Uğurlar!" }
```

## Misc

```
client -> server: { "type": "ping" }
server -> client: { "type": "pong" }

server -> client (on any problem): { "type": "error", "error": "...", "ref": "<request type>" }
server -> everyone at table: { "type": "player_connection", "tableId": "klassik",
  "seat": 0, "playerId": "<uuid>", "connected": false }
```

HTTP `GET /health` returns `{ "ok": true, "tables": [...] }` (used by Fly.io
health checks; the game itself uses only WebSocket).
