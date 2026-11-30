# Poker Casino — Multiplayer Server

Authoritative Node.js WebSocket server for the 3D casino poker game
(artifact `poker-oyunu`). Real people play Texas Hold'em together at the
same 8 tables. **Virtual chips only — no real money, no crypto, no payments
of any kind, anywhere in this code.**

## What it does

- No-Limit Texas Hold'em engine: blinds, dealer button rotation, pre-flop /
  flop / turn / river, minimum-raise rules, all-in and side pots, showdown
  with best-5-of-7 hand evaluation, split pots.
- 8 tables (Başlanğıc 10/20, Klassik 25/50, Pro 50/100, VIP 100/200, Açıq,
  Şərq, Cənub, Qızıl), 6 seats each, 20-second turn timer.
- Players join with a nickname, sit, buy in with virtual chips.
- Disconnect / reconnect: a player keeps their seat and chips for 120
  seconds; while disconnected their turn auto-folds after the 20s timer.
- Optional table chat.
- Full message reference: see [PROTOCOL.md](PROTOCOL.md).

## Files

| File | What it is |
|------|-----------|
| `src/server.js` | WebSocket server, rooms, join/reconnect, chat |
| `src/table.js` | Table + hand engine (betting, side pots, showdown) |
| `src/evaluator.js` | 7-card hand evaluation |
| `src/cards.js` | Deck + crypto shuffle |
| `src/index.js` | Entry point |
| `test/play-hand.mjs` | End-to-end test (2 real clients, full hand) |
| `test/side-pots.mjs` | Side-pot unit test |
| `PROTOCOL.md` | Every WebSocket message, both directions |
| `Dockerfile`, `fly.toml` | Fly.io deployment |
| `package.json` | `ws` is the only dependency |

## Run locally

```bash
cd poker-server
npm install
npm start            # listens on http://localhost:3000
```

Test it (boots the server, plays a full hand with two test clients,
verifies pot, winner and chip conservation, checks reconnect):

```bash
npm test
node test/side-pots.mjs
```

## Deploy on Fly.io (user does this — needs your own account)

The server is **not** deployed yet. Deploying needs a Fly.io account and a
payment method on that account. Do it from your own computer:

**1. Install flyctl**

- Windows (PowerShell): `iwr https://fly.io/install.ps1 -useb | iex`
- Mac: `brew install flyctl`
- Linux: `curl -L https://fly.io/install.sh | sh`

**2. Log in and create the app**

```bash
fly auth login
cd poker-server
fly launch --no-deploy
```

When `fly launch` asks, keep the suggested app name or pick your own
(`fly.toml` currently says `poker-casino-server` — change `app = "..."` in
`fly.toml` to match if you pick another name). Choose region `fra`
(Frankfurt, closest to Azerbaijan). Say **no** to a Postgres database and
**no** to Redis — the server needs neither.

**3. Deploy**

```bash
fly deploy
```

**4. Get the address**

```bash
fly status
fly info
```

Your server will be at `https://poker-casino-server.fly.dev`
(or whatever app name you chose). The game client connects to it with
WebSocket: `wss://poker-casino-server.fly.dev`.

**5. Check it is alive**

```bash
curl https://poker-casino-server.fly.dev/health
```

Expected: `{"ok":true,"tables":[...]}`.

**Costs (Fly.io, 2026):** one shared-cpu machine with 256 MB RAM. Fly.io
has a small free allowance; beyond that a machine this size is a few dollars
a month. `fly.toml` sets `auto_stop_machines = false` and
`min_machines_running = 1` on purpose — the server must stay running so
tables and WebSocket connections are not killed. Check current prices at
https://fly.io/docs/about/pricing/ before deploying.

## Connecting the game client

The 3D game (`poker-oyunu` artifact) still plays vs bots today. To wire it
to this server, the client must:

1. Open `wss://<your-app>.fly.dev`, send `join` with a nickname, save
   `playerId` + `token`.
2. Send `list_tables`, then `sit` at a table/seat with a buy-in.
3. Render `table_state` / `hand_started` snapshots (hole cards are only
   sent for the local player) and `turn` / `action` / `street` /
   `showdown` / `hand_ended` events.
4. Send `action` messages on the player's turn; show the 20s timer from
   `turnDeadline`.
5. On socket drop, reconnect and send `reconnect` with the saved
   `playerId` + `token`.

See [PROTOCOL.md](PROTOCOL.md) for every message shape.
