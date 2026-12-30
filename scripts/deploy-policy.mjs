// Deploy the Leash policy vault to Stellar testnet and prove the rules on-chain.
//   node scripts/deploy-policy.mjs
// Owner + agent keys are generated fresh, funded by Friendbot, and printed.
// Testnet only — never reuse these keys with real funds.
import {
  Keypair, Networks, TransactionBuilder, BASE_FEE, Operation, Address,
  nativeToScVal, rpc, Contract, xdr,
} from "@stellar/stellar-sdk";
import { readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

const RPC = new rpc.Server("https://soroban-testnet.stellar.org");
const PASSPHRASE = Networks.TESTNET;
const XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"; // native XLM on testnet
const MERCHANT = "GAH6RP3VM6CPWCKRGKBEV3UYGNKUXS6JSUYU2CAHSRU5GXJR5FPPWJ46";
const STROOP = 10_000_000n;

const owner = Keypair.random();
const agent = Keypair.random();
console.log("owner", owner.publicKey());
console.log("agent", agent.publicKey());

async function fund(kp) {
  const r = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
  if (!r.ok) throw new Error("friendbot failed " + r.status);
}
await fund(owner); await fund(agent);
console.log("funded via friendbot");

async function submit(source, op, signers = [source]) {
  const account = await RPC.getAccount(source.publicKey());
  let tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(op).setTimeout(120).build();
  tx = await RPC.prepareTransaction(tx);
  tx.sign(...signers);
  const sent = await RPC.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error("send error " + JSON.stringify(sent.errorResult));
  let got = await RPC.getTransaction(sent.hash);
  while (got.status === "NOT_FOUND") { await new Promise(r => setTimeout(r, 2000)); got = await RPC.getTransaction(sent.hash); }
  return { hash: sent.hash, ...got };
}

// 1. Upload WASM
const wasm = readFileSync(new URL("../contracts/target/wasm32v1-none/release/leash_policy.wasm", import.meta.url));
const up = await submit(owner, Operation.uploadContractWasm({ wasm }));
const raw = up.returnValue.bytes.value;
const wasmHash = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, "hex");
console.log("wasm uploaded", up.hash);

// 2. Create contract instance
const salt = randomBytes(32);
const create = await submit(owner, Operation.createCustomContract({
  address: new Address(owner.publicKey()), wasmHash, salt,
}));
const contractId = Address.fromScVal(create.returnValue).toString();
console.log("CONTRACT", contractId, create.hash);
const contract = new Contract(contractId);
const addr = (a) => new Address(a).toScVal();
const i128 = (n) => nativeToScVal(n, { type: "i128" });

// 3. Init v2: budget 50 XLM, cap 5 XLM, velocity 3 payments / 60s
let r = await submit(owner, contract.call("init", addr(owner.publicKey()), addr(agent.publicKey()), addr(XLM_SAC), i128(50n * STROOP), i128(5n * STROOP)));
console.log("init", r.hash, r.status);
r = await submit(owner, contract.call("deposit", i128(100n * STROOP)));
console.log("deposit 100 XLM", r.hash, r.status);
r = await submit(owner, contract.call("set_allowed", addr(MERCHANT), nativeToScVal(true)));
console.log("allowlist merchant", r.hash, r.status);

async function attempt(label, source, op) {
  try {
    const r = await submit(source, op);
    console.log(label, r.status, r.hash);
    return r;
  } catch (e) {
    console.log(label, "REJECTED:", String(e.message).slice(0, 200));
    return null;
  }
}
// Velocity: 3 quick payments pass, the 4th trips the breaker and freezes the agent on-chain
for (let i = 1; i <= 4; i++) {
  await attempt(`agent payment ${i} of 1 XLM`, agent, contract.call("pay", addr(MERCHANT), i128(1n * STROOP)));
}
await attempt("agent pays while frozen", agent, contract.call("pay", addr(MERCHANT), i128(1n * STROOP)));
await attempt("owner unfreezes agent", owner, contract.call("set_frozen", nativeToScVal(false)));
// Capability ticket: one-shot, replay-proof
const { createHash } = await import("node:crypto");
const ticketHash = createHash("sha256").update("leash-ticket-" + Date.now()).digest();
const expiry = BigInt(Math.floor(Date.now() / 1000) + 3600);
await attempt("owner issues ticket (merchant, max 2 XLM, 1h)", owner,
  contract.call("issue_ticket", xdr.ScVal.scvBytes(ticketHash), addr(MERCHANT), i128(2n * STROOP), nativeToScVal(expiry, { type: "u64" })));
await attempt("agent redeems ticket for 2 XLM", agent,
  contract.call("redeem_ticket", xdr.ScVal.scvBytes(ticketHash), addr(MERCHANT), i128(2n * STROOP)));
await attempt("agent replays same ticket", agent,
  contract.call("redeem_ticket", xdr.ScVal.scvBytes(ticketHash), addr(MERCHANT), i128(2n * STROOP)));
// Timelock: budget raise cannot apply instantly
await attempt("owner proposes budget raise (600s timelock)", owner,
  contract.call("propose_budget", i128(500n * STROOP), nativeToScVal(600n, { type: "u64" })));
await attempt("apply budget raise immediately", owner, contract.call("apply_budget"));
await attempt("owner cancels pending raise", owner, contract.call("cancel_pending_budget"));
// Originals still hold
const stranger = Keypair.random().publicKey();
await attempt("agent pays stranger (not allowlisted)", agent, contract.call("pay", addr(stranger), i128(1n * STROOP)));
await attempt("owner approves 25 XLM", owner, contract.call("pay_approved", addr(MERCHANT), i128(25n * STROOP)));

writeFileSync(new URL("../policy-deployment.json", import.meta.url), JSON.stringify({
  contractId, owner: owner.publicKey(), agent: agent.publicKey(), merchant: MERCHANT,
  version: "v2 velocity+freeze, capability tickets, timelocked policy changes",
  note: "testnet demo keys were generated in-session and not persisted",
}, null, 2));
console.log("saved policy-deployment.json");
