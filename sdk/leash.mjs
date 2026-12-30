// Leash drop-in kit: policy-checked agent payments on Stellar.
//
//   import { Leash } from "./sdk/leash.mjs";
//   const leash = new Leash({
//     secret: process.env.AGENT_SECRET,       // agent wallet (testnet)
//     budget: 5,                              // session budget in XLM
//     perPaymentCap: 5,                       // max single autonomous payment
//     allowlist: ["G...MERCHANT"],            // only these wallets get paid
//   });
//   const result = await leash.pay({ to: "G...MERCHANT", amount: 2, name: "research article" });
//   // result.status: "paid" | "held" (needs human approval) | "blocked"
//
// The same rules are enforced on-chain by the Soroban policy vault
// (contracts/leash-policy). This SDK is the client half: it stops bad
// payments before signing, and explains refusals in words an LLM agent
// can act on without retrying.
import {
  Keypair, TransactionBuilder, Operation, Asset, Networks, BASE_FEE, Memo, Account,
} from "@stellar/stellar-sdk";

export class LeashPolicy {
  constructor({ budget = 5, perPaymentCap = 5, allowlist = [], duplicateWindowMs = 60_000, maxPerWindow = 3, windowMs = 60_000 } = {}) {
    this.maxPerWindow = maxPerWindow;
    this.windowMs = windowMs;
    this.windowStart = 0;
    this.windowCount = 0;
    this.frozen = false;
    this.budget = budget;
    this.perPaymentCap = perPaymentCap;
    this.allowlist = new Set(allowlist);
    this.duplicateWindowMs = duplicateWindowMs;
    this.spent = 0;
    this.paused = false;
    this.lastBuy = new Map();
    this.knownPrices = new Map();
  }

  pause() { this.paused = true; }
  resume() { this.paused = false; }

  /** Decide whether a payment may proceed. Pure, no network. */
  evaluate({ to, amount, name = "payment" }) {
    if (this.frozen) return { status: "blocked", code: "AGENT_FROZEN", reason: "Velocity breaker tripped earlier and froze this agent. A human must unfreeze it. Do not retry." };
    const now = Date.now();
    if (now >= this.windowStart + this.windowMs) { this.windowStart = now; this.windowCount = 0; }
    if (this.windowCount >= this.maxPerWindow) {
      this.frozen = true;
      return { status: "blocked", code: "VELOCITY_TRIPPED", retryAfterMs: this.windowStart + this.windowMs - now, reason: `More than ${this.maxPerWindow} payments in ${this.windowMs / 1000}s. Agent frozen, payment not executed. Stop and report to the human.` };
    }
    if (this.paused) return { status: "blocked", code: "PAUSED", reason: "Kill switch is on. The agent cannot spend anything. Do not retry." };
    if (!(amount > 0)) return { status: "blocked", code: "INVALID_AMOUNT", reason: "Amount must be positive." };
    if (this.allowlist.size && !this.allowlist.has(to)) {
      return { status: "blocked", code: "NOT_ALLOWLISTED", reason: `${to} is not on the merchant allowlist. Refused before signing. Do not retry with a different address.` };
    }
    const known = this.knownPrices.get(name);
    if (known && amount > known * 1.2) {
      return { status: "held", code: "PRICE_HIKE", reason: `Price guard: ${name} jumped from ${known} XLM to ${amount} XLM. Held for human review.` };
    }
    const last = this.lastBuy.get(name);
    if (last && Date.now() - last < this.duplicateWindowMs) {
      return { status: "held", code: "DUPLICATE", retryAfterMs: this.duplicateWindowMs - (Date.now() - last), reason: `Duplicate guard: ${name} was already paid within the last minute. Held.` };
    }
    if (amount > this.perPaymentCap) {
      return { status: "held", code: "CAP_EXCEEDED", reason: `${amount} XLM is over the ${this.perPaymentCap} XLM per-payment cap. Needs human approval.` };
    }
    if (this.spent + amount > this.budget) {
      return { status: "held", code: "BUDGET_EXCEEDED", reason: `${this.spent} XLM spent of ${this.budget} XLM budget. This ${amount} XLM payment would go over. Needs human approval. Do not split it into smaller payments.` };
    }
    return { status: "allowed", code: "OK", reason: `Inside the leash: ${this.spent} of ${this.budget} XLM spent.` };
  }

  record({ amount, name = "payment" }) {
    this.spent += amount;
    this.windowCount += 1;
    this.lastBuy.set(name, Date.now());
    if (!this.knownPrices.has(name)) this.knownPrices.set(name, amount);
  }

  status() {
    return {
      budget: this.budget, perPaymentCap: this.perPaymentCap,
      spent: this.spent, remaining: Math.max(0, this.budget - this.spent),
      paused: this.paused, frozen: this.frozen, allowlist: [...this.allowlist],
    };
  }
}

export class Leash extends LeashPolicy {
  constructor({ secret, horizon = "https://horizon-testnet.stellar.org", ...policy }) {
    super(policy);
    this.keypair = Keypair.fromSecret(secret);
    this.horizon = horizon;
  }

  get address() { return this.keypair.publicKey(); }

  async balance() {
    const r = await fetch(`${this.horizon}/accounts/${this.address}`);
    const j = await r.json();
    return Number(j.balances.find((b) => b.asset_type === "native").balance);
  }

  /** Policy-check, then pay on Stellar testnet if allowed. */
  async pay({ to, amount, name = "payment" }) {
    const verdict = this.evaluate({ to, amount, name });
    if (verdict.status !== "allowed") return verdict;
    const hash = await this.#send(to, amount, name);
    this.record({ amount, name });
    return { status: "paid", hash, explorer: `https://stellar.expert/explorer/testnet/tx/${hash}`, ...this.status() };
  }

  /** Human-approved payment: bypasses budget and cap, never the kill switch. */
  async payApproved({ to, amount, name = "payment" }) {
    if (this.paused) return { status: "blocked", code: "PAUSED", reason: "Kill switch is on." };
    const hash = await this.#send(to, amount, name);
    return { status: "paid", approved: true, hash, explorer: `https://stellar.expert/explorer/testnet/tx/${hash}` };
  }

  async #send(to, amount, name) {
    const r = await fetch(`${this.horizon}/accounts/${this.address}`);
    const { sequence } = await r.json();
    const tx = new TransactionBuilder(new Account(this.address, sequence), {
      fee: BASE_FEE, networkPassphrase: Networks.TESTNET,
    })
      .addOperation(Operation.payment({ destination: to, asset: Asset.native(), amount: String(amount) }))
      .addMemo(Memo.text(("leash:" + name).slice(0, 28)))
      .setTimeout(60)
      .build();
    tx.sign(this.keypair);
    const res = await fetch(`${this.horizon}/transactions`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ tx: tx.toXDR() }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(JSON.stringify(body.extras?.result_codes ?? body));
    return body.hash;
  }
}
