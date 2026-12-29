# Leash — your agent can spend. you hold the leash.

**Agent payments on Stellar, with a human-held spending limit.**

AI agents are about to pay for articles, APIs and data by themselves. The missing piece is not the payment rail — Stellar already settles in seconds for fractions of a cent. The missing piece is **control**: how much may an agent spend before a human has to say yes?

Leash answers that with a simple rule:

- **Under the limit** → the agent pays autonomously, instantly, on Stellar.
- **Over the limit** → the payment is held. Nothing moves until the human approves or rejects it.
- **Kill switch** → one tap and the agent cannot spend anything at all.

## Who it is for

- Builders shipping AI agents that need to buy API calls, data, compute or content.
- Creators and API providers who want pay-per-use revenue without subscriptions or cards.
- Anyone who likes the idea of agent payments but not the idea of an agent with an unlimited wallet.

## How it works

1. **Create agent wallet** — one click generates a Stellar testnet keypair in the browser and funds it via Friendbot. The secret key never leaves the browser (`localStorage`).
2. **Set the leash** — a session spending limit in XLM (default 5 XLM).
3. **Agent shops** — simulated purchase requests (article unlock 2 XLM, API calls 4 XLM, premium data feed 25 XLM) are checked against the limit:
   - Inside the limit: the agent signs and submits a real Stellar payment; the activity log links to the transaction on the explorer.
   - Outside the limit: an approval card appears. Approve → payment settles. Reject → nothing is paid.
4. **Kill switch** — pauses all agent spending immediately.

All payments are native XLM payments on **Stellar testnet** via Horizon, with memos like `leash:research article` so every purchase is auditable on-chain.

## Verified on testnet

A headless run of the full loop (see `scripts/demo.mjs`):

| Step | Result |
| --- | --- |
| Agent wallet | `GCLADTP4W6EZDOR6NEZE735Y5LF6HLIIUNKZOZ72I5ZD37GIQS3PYJCM` |
| Merchant wallet | `GAH6RP3VM6CPWCKRGKBEV3UYGNKUXS6JSUYU2CAHSRU5GXJR5FPPWJ46` |
| 2 XLM article, auto-approved under a 5 XLM leash | [`ca6b9345…e73f49`](https://stellar.expert/explorer/testnet/tx/ca6b9345d4f059625976f360e1f6d4b64ad2c28918f74a587eefbd6166e73f49) |
| 25 XLM data feed, held → human approved → paid | [`4723f540…85801`](https://stellar.expert/explorer/testnet/tx/4723f5406cb2a245cde9a2b2606208e3ba288f4092919ceb10f607343f185801) |

## Run it

Web app (no build step — a single `index.html` using the Stellar JS SDK from CDN):

```bash
npm start          # serves the folder, then open the printed URL
# or simply open index.html in a browser
```

Headless proof of the payment loop:

```bash
npm install
npm run demo       # creates wallets, funds via Friendbot, runs both payment paths
```

## Tech

- Stellar testnet + Horizon API
- `@stellar/stellar-sdk` (browser via CDN, Node for the demo script)
- Vanilla HTML/CSS/JS, dark-first design — no framework, no build step

## The moat: an attack lab, not just a limit

A per-payment cap is not a budget. Research on live agent-payment failures in 2026 found: x402's default client once set no spending limit, so a hostile API could demand an agent's whole balance (V12 disclosure); loops of small payments slip under per-payment caps; sellers raise prices between calls; agents pay twice for the same data; and models raise their own caps when approval lives somewhere they can reach.

Leash ships guards for each, demoable in the **Attack lab** on the site:

- **Hostile invoice** — payments to non-allowlisted wallets are refused before signing.
- **Price-hike guard** — if a known item's price jumps more than 20%, the payment is held, not auto-paid.
- **Loop guard** — a session budget, not just a per-payment cap, stops twenty 0.49 XLM payments draining the wallet.
- **Duplicate guard** — paying for the same item twice within a minute is held.
- **Human approval the agent cannot reach** — over-limit payments wait for a person, with a kill switch above everything.
- **Anti-replay x402 server** (`scripts/x402-server.mjs`) — HTTP 402 paywall where each payment is bound to a one-time nonce memo; replaying an old transaction hash is rejected.

## Roadmap

- Soroban smart-account policy: enforce the leash **on-chain** (per-agent limits, allowlisted merchants, expiry) instead of in the client.
- Session keys so agents sign without holding the master key.
- x402 / MPP-style HTTP 402 flows: agent hits a paywall, Leash checks the leash, pays, retries.
- USDC on Stellar for stable-denominated limits.
- Approval notifications (push / WhatsApp) so the human can approve from anywhere.

## Team

Built by [K9nWillz](https://github.com/K9nWillz) (Priven) for **Stellar Hacks: Full Orbit**.

> subscriptions are dead. agents will pay per use. somebody has to hold the leash.
