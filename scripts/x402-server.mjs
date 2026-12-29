// Leash x402 demo server: HTTP 402 paywall on Stellar testnet with anti-replay.
//   node scripts/x402-server.mjs
//   curl localhost:4020/article            -> 402 + payment instructions (nonce memo)
//   agent pays on testnet with memo "leash:<nonce>", then:
//   curl -H "X-Payment-Tx: <hash>" localhost:4020/article -> 200, once. Replay is rejected.
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const MERCHANT = process.env.LEASH_MERCHANT ?? "GAH6RP3VM6CPWCKRGKBEV3UYGNKUXS6JSUYU2CAHSRU5GXJR5FPPWJ46";
const PRICE_XLM = "2";
const HORIZON = "https://horizon-testnet.stellar.org";
const issued = new Map(); // nonce -> { expires }
const consumed = new Set(); // tx hashes already redeemed

async function verifyPayment(txHash, nonce) {
  if (consumed.has(txHash)) return { ok: false, reason: "replay: this transaction was already redeemed" };
  const res = await fetch(`${HORIZON}/transactions/${txHash}/operations`);
  if (!res.ok) return { ok: false, reason: "transaction not found on testnet" };
  const { _embedded } = await res.json();
  const txRes = await fetch(`${HORIZON}/transactions/${txHash}`);
  const tx = await txRes.json();
  if (tx.memo !== `leash:${nonce}`) return { ok: false, reason: "memo does not match the issued nonce" };
  const pay = _embedded.records.find(
    (op) => op.type === "payment" && op.to === MERCHANT && op.asset_type === "native" && Number(op.amount) >= Number(PRICE_XLM)
  );
  if (!pay) return { ok: false, reason: "no qualifying payment to the merchant in this transaction" };
  consumed.add(txHash);
  return { ok: true };
}

createServer(async (req, res) => {
  const send = (code, body) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(body, null, 2)); };
  if (req.url !== "/article") return send(404, { error: "not found" });
  const txHash = req.headers["x-payment-tx"];
  const nonce = req.headers["x-payment-nonce"];
  if (!txHash) {
    const fresh = randomUUID().slice(0, 8);
    issued.set(fresh, { expires: Date.now() + 5 * 60_000 });
    return send(402, {
      error: "Payment Required",
      accepts: [{ network: "stellar-testnet", asset: "XLM", amount: PRICE_XLM, payTo: MERCHANT, memo: `leash:${fresh}`, nonce: fresh }],
      hint: "Pay on Stellar testnet with the memo above, then retry with X-Payment-Tx and X-Payment-Nonce headers. Your Leash policy decides whether the agent may pay at all.",
    });
  }
  if (!issued.has(nonce) || issued.get(nonce).expires < Date.now()) return send(402, { error: "nonce unknown or expired; request a fresh 402" });
  const verdict = await verifyPayment(txHash, nonce);
  if (!verdict.ok) return send(402, { error: verdict.reason });
  issued.delete(nonce);
  return send(200, { article: "subscriptions are dead. agents pay per use. somebody has to hold the leash.", paidWith: txHash });
}).listen(4020, () => console.log("Leash x402 demo on http://localhost:4020/article"));
