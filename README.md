# leash. - your agent spends. you hold the leash.

**The treasury guardrail layer for agentic payments on Stellar.**

Institutions are not holding back on agentic commerce because of AI capability. They are holding back because of liability, auditability and trust. Everyone is verifying the human, some are verifying the agent, and almost nobody is cryptographically enforcing what the agent is allowed to touch and for how much. MCP, ACP and AP2 standardize checkout. Leash is the immutable policy firewall underneath those rails, so an MCP-connected agent becomes safe enough for an enterprise risk committee to approve.

## Proof first: contract reverts judges can verify

Policy vault v2: [`CDYZXNSNYPAC57TNYNKAESV2TNTGYZ3MIPI23ZOAQN3ZD5F777WVFMJL`](https://stellar.expert/explorer/testnet/contract/CDYZXNSNYPAC57TNYNKAESV2TNTGYZ3MIPI23ZOAQN3ZD5F777WVFMJL)
Call-tree firewall v3: [`CDBBLOJ7NMG42X6FGE47GDQQ3DGFXI3R5CGVWB7QVRJU5BCTETYFA362`](https://stellar.expert/explorer/testnet/contract/CDBBLOJ7NMG42X6FGE47GDQQ3DGFXI3R5CGVWB7QVRJU5BCTETYFA362)
Passkey approval v4: [`CC4J7HJPTY4SLRUCNNT4JDWT4YFQOFEZOMSD32WPNSH2MSYWBUKN77IG`](https://stellar.expert/explorer/testnet/contract/CC4J7HJPTY4SLRUCNNT4JDWT4YFQOFEZOMSD32WPNSH2MSYWBUKN77IG)
WebAuthn verifier v5: [`CDHNYPGZET34S2FN6SGPOOCQ3FUPCCTVELWRWAAW25F254UB56K6KSUY`](https://stellar.expert/explorer/testnet/contract/CDHNYPGZET34S2FN6SGPOOCQ3FUPCCTVELWRWAAW25F254UB56K6KSUY)
Live demo: https://k9nwillz.github.io/leash-stellar/

| Enterprise control | On-chain proof |
| --- | --- |
| Automated fraud freeze: velocity breaker stops runaway LLM billing loops and treasury drains | 4th payment in 60s froze the agent in-contract; next attempt reverted `AgentFrozen` error #9 |
| Separation of duties: change-management cooling period on limit raises | Budget raise in 600s timelock; applying early reverted `TimelockActive` error #10 |
| Cryptographic purchase order: one-shot ticket bound to vendor, max price, expiry | Ticket redeemed once; replay reverted `TicketInvalid` error #11 |
| Call-tree firewall: intent digest pins the exact invocation, swapped arguments die | Trojan amount swap under a valid digest reverted `CallTreeMismatch` error #12; exact intent paid, replay reverted #12 |
| Deterministic audit logs for SOC teams | MCP `leash_simulate` returns structured codes: `CAP_EXCEEDED`, `VELOCITY_TRIPPED`, `NOT_ALLOWLISTED`, `AGENT_FROZEN` |
| Approval an agent cannot fake | P-256 passkey signature over exact merchant, amount and expiry, verified on-chain by Soroban `secp256r1_verify`. Tampered amount rejected by the host crypto check, exact approval paid 25 XLM over a 5 XLM leash, replay rejected. Never a bare button, never an OTP an agent could read |

Every department can run its own isolated Soroban policy vault with hard caps, giving finance a clean verifiable ledger on Stellar Expert without exposing the master treasury key. Roadmap rails: SEP-10 authentication, SEP-24 anchor ramps, SEP-38 RFQ quotes, idle budget in a Blend v2.1 or DeFindex yield vault unwrapping only the exact payment amount, and ZK-proven policy compliance so budgets and vendor identities stay private (full circuit design in `docs/zk-policy-design.md`).

Honest boundaries: the demo approval flow is wired end to end. The browser passkey signs the approval digest as its WebAuthn challenge, and the site sends the assertion to the v5 Soroban verifier, which checks the challenge binding and verifies the P-256 signature on-chain before payment proceeds. Yield and ZK are roadmap, not shipped. Everything else above is deployed and proven on testnet.

## Who it is for

- Builders shipping AI agents that need to buy API calls, data, compute or content.
- Creators and API providers who want pay-per-use revenue without subscriptions or cards.
- Anyone who likes the idea of agent payments but not the idea of an agent with an unlimited wallet.

## How it works

1. **Create agent wallet** - one click generates a Stellar testnet keypair in the browser and funds it via Friendbot. The secret key never leaves the browser (`localStorage`).
2. **Set the leash** - a session spending limit in XLM (default 5 XLM).
3. **Agent shops** - simulated purchase requests (article unlock 2 XLM, API calls 4 XLM, premium data feed 25 XLM) are checked against the limit:
   - Inside the limit: the agent signs and submits a real Stellar payment; the activity log links to the transaction on the explorer.
   - Outside the limit: an approval card appears. Approve → payment settles. Reject → nothing is paid.
4. **Kill switch** - pauses all agent spending immediately.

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

Web app (no build step - a single `index.html` using the Stellar JS SDK from CDN):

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
- Vanilla HTML/CSS/JS, dark-first design - no framework, no build step

## Drop-in kit for builders

Leash is not only a demo page. Other builders can put their agent on a leash in minutes.

**SDK** (`sdk/leash.mjs`):

```js
import { Leash } from "./sdk/leash.mjs";

const leash = new Leash({
  secret: process.env.AGENT_SECRET,
  budget: 5,                 // session budget in XLM
  perPaymentCap: 5,          // max single autonomous payment
  allowlist: ["G...MERCHANT"],
});

await leash.pay({ to: "G...MERCHANT", amount: 2, name: "research article" });
// { status: "paid", hash, explorer, spent: 2, remaining: 3 }

await leash.pay({ to: "G...MERCHANT", amount: 25, name: "premium data feed" });
// { status: "held", reason: "25 XLM is over the 5 XLM per-payment cap. Needs human approval." }
```

**MCP server** (`sdk/mcp-server.mjs`): any MCP-capable agent gets four tools, `leash_status`, `leash_check_payment`, `leash_pay`, `leash_pause`.

```sh
AGENT_SECRET=S... LEASH_BUDGET=5 LEASH_ALLOWLIST=G... node sdk/mcp-server.mjs
```

Refusals explain exactly why and tell the agent not to retry or split payments, because an LLM told only "error" will try variations. Runnable example: `examples/agent.mjs`.

## On-chain policy (Soroban)

The rules do not live in the web page. They live in a Soroban contract on Stellar testnet:

**Contract:** [`CDYZXNSNYPAC57TNYNKAESV2TNTGYZ3MIPI23ZOAQN3ZD5F777WVFMJL`](https://stellar.expert/explorer/testnet/contract/CDYZXNSNYPAC57TNYNKAESV2TNTGYZ3MIPI23ZOAQN3ZD5F777WVFMJL)

The owner deposits XLM and sets a session budget, per-payment cap, merchant allowlist and kill switch. The agent calls `pay()` and the contract enforces every rule before releasing funds. Over-limit payments need the owner's signature via `pay_approved()` - approval the agent cannot give itself. Even a stolen agent key is capped by the contract.

Proven on testnet (budget 5 XLM, vault funded with 100 XLM):

- Agent pays 2 XLM under budget: [success](https://stellar.expert/explorer/testnet/tx/67fe14e22a6d1ee97bdc3898c193fb47ad1b44255a7c65326da05d1003b19b61)
- Agent tries 4 XLM more: rejected by contract, `OverBudget` (#6)
- Agent tries paying a non-allowlisted stranger: rejected, `NotAllowlisted` (#4)
- Owner approves 25 XLM: [success](https://stellar.expert/explorer/testnet/tx/1397bb2e1441dc6fd834302f682af70d1a98526bfdad0ddd790abf6be161326c)
- Owner pulls kill switch, agent tries again: rejected, `Paused` (#3)

Source: `contracts/leash-policy/src/lib.rs`. Reproduce with `node scripts/deploy-policy.mjs` (deploys a fresh vault and runs the same proof).

## The moat: an attack lab, not just a limit

A per-payment cap is not a budget. Research on live agent-payment failures in 2026 found: x402's default client once set no spending limit, so a hostile API could demand an agent's whole balance (V12 disclosure); loops of small payments slip under per-payment caps; sellers raise prices between calls; agents pay twice for the same data; and models raise their own caps when approval lives somewhere they can reach.

Leash ships guards for each, demoable in the **Attack lab** on the site:

- **Hostile invoice** - payments to non-allowlisted wallets are refused before signing.
- **Price-hike guard** - if a known item's price jumps more than 20%, the payment is held, not auto-paid.
- **Loop guard** - a session budget, not just a per-payment cap, stops twenty 0.49 XLM payments draining the wallet.
- **Duplicate guard** - paying for the same item twice within a minute is held.
- **Human approval the agent cannot reach** - over-limit payments wait for a person, with a kill switch above everything.
- **Anti-replay x402 server** (`scripts/x402-server.mjs`) - HTTP 402 paywall where each payment is bound to a one-time nonce memo; replaying an old transaction hash is rejected.

## Policy vault v2: velocity freeze, tickets, timelock

Contract `CDYZXNSNYPAC57TNYNKAESV2TNTGYZ3MIPI23ZOAQN3ZD5F777WVFMJL` adds three defenses, each proven on testnet:

- **Velocity circuit breaker.** Max 3 agent payments per 60-second window. The 4th payment tripped the breaker, froze the agent on-chain (`AgentFrozen`, error #9 on the next attempt), and did not execute. Only the owner can unfreeze.
- **One-shot capability tickets.** The owner issues a sha256 ticket bound to an exact merchant, max price and expiry. Redemption deletes the ticket in the same transaction; replay was rejected (`TicketInvalid`, error #11).
- **Timelocked policy changes.** Budget raises sit pending for a delay and cannot apply early (`TimelockActive`, error #10), so even a compromised owner key cannot raise the leash instantly. The owner can cancel while pending.

Approvals in the demo are passkey signatures over the exact action, merchant, amount and a 2-minute expiry, never a bare button and never an OTP an agent could read. The SDK and MCP server return structured refusal codes (`CAP_EXCEEDED`, `BUDGET_EXCEEDED`, `NOT_ALLOWLISTED`, `VELOCITY_TRIPPED`, `AGENT_FROZEN`, `PAUSED`, `PRICE_HIKE`, `DUPLICATE`) with `retryAfterMs`, and `leash_simulate` dry-runs a payment before any signature is requested.

Roadmap: idle budget earning yield in a Blend or DeFindex vault, unwrapping only the exact payment amount inside the policy transaction.

## Tests

```bash
npm test              # 7 SDK policy tests (allowlist, cap, budget, price hike, velocity freeze, kill switch)
npm run test:contract # 8 Soroban contract tests (freeze #9, timelock #10, ticket #11, trojan #12, kill switch)
```


## Roadmap

- Soroban smart-account policy: enforce the leash **on-chain** (per-agent limits, allowlisted merchants, expiry) instead of in the client.
- Session keys so agents sign without holding the master key.
- x402 / MPP-style HTTP 402 flows: agent hits a paywall, Leash checks the leash, pays, retries.
- USDC on Stellar for stable-denominated limits.
- Approval notifications (push / WhatsApp) so the human can approve from anywhere.

## Team

Built by [K9nWillz](https://github.com/K9nWillz) (Priven) for **Stellar Hacks: Full Orbit**.

> subscriptions are dead. agents will pay per use. somebody has to hold the leash.

