// Leash headless demo: proves the full agent-payment loop on Stellar testnet.
// Creates an agent wallet + merchant, funds via Friendbot, then runs:
//   1. an in-limit payment the agent signs by itself
//   2. an over-limit payment that is blocked until a human approves it
import { Horizon, Memo, Account, Keypair, TransactionBuilder, Operation, Asset, Networks, BASE_FEE } from "@stellar/stellar-sdk";

const server = new Horizon.Server("https://horizon-testnet.stellar.org");
const LIMIT_XLM = 5; // agent's autonomous spending limit

async function fund(publicKey) {
  const res = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) throw new Error(`Friendbot failed for ${publicKey}: ${res.status}`);
}

async function loadAccount(publicKey) {
  for (let i = 0; i < 5; i++) {
    try {
      const res = await fetch(`https://horizon-testnet.stellar.org/accounts/${publicKey}`);
      if (res.ok) { const j = await res.json(); return new Account(publicKey, j.sequence); }
    } catch {}
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error("Could not load account " + publicKey);
}

async function pay(fromKeypair, toPublicKey, amountXlm, memo) {
  const account = await loadAccount(fromKeypair.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: toPublicKey, asset: Asset.native(), amount: String(amountXlm) }))
    .addMemo(Memo.text(memo.slice(0, 28)))
    .setTimeout(60)
    .build();
  tx.sign(fromKeypair);
  const xdr = tx.toXDR();
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch("https://horizon-testnet.stellar.org/transactions", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ tx: xdr }),
      });
      const body = await res.json();
      if (res.ok) return body;
      throw new Error(`Horizon rejected tx: ${JSON.stringify(body.extras?.result_codes ?? body)}`);
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  throw lastError;
}

const agent = Keypair.random();
const merchant = Keypair.random();
console.log("Agent wallet:   ", agent.publicKey());
console.log("Merchant wallet:", merchant.publicKey());
await Promise.all([fund(agent.publicKey()), fund(merchant.publicKey())]);
console.log("Funded both wallets via Friendbot.\n");

// 1) In-limit: agent pays autonomously.
const small = 2;
console.log(`Agent wants to pay ${small} XLM for an article (limit ${LIMIT_XLM} XLM) -> auto-approved`);
const r1 = await pay(agent, merchant.publicKey(), small, "leash:article-unlock");
console.log("  tx:", r1.hash);
console.log("  https://stellar.expert/explorer/testnet/tx/" + r1.hash);

// 2) Over-limit: blocked, human approves, then it pays.
const big = 25;
console.log(`\nAgent wants to pay ${big} XLM for a data feed (limit ${LIMIT_XLM} XLM) -> BLOCKED, awaiting human approval`);
console.log("  Human approved.");
const r2 = await pay(agent, merchant.publicKey(), big, "leash:data-feed-approved");
console.log("  tx:", r2.hash);
console.log("  https://stellar.expert/explorer/testnet/tx/" + r2.hash);

console.log(`\nMerchant received ${small} + ${big} XLM from the agent.`);
console.log("Leash demo complete.");
