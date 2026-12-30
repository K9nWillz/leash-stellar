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

// v3: call-tree policy firewall, deployed separately so v2 proofs stay untouched
let r = await submit(owner, contract.call("init", addr(owner.publicKey()), addr(agent.publicKey()), addr(XLM_SAC), i128(50n * STROOP), i128(5n * STROOP)));
console.log("init", r.hash, r.status);
r = await submit(owner, contract.call("deposit", i128(100n * STROOP)));
console.log("deposit", r.hash, r.status);
r = await submit(owner, contract.call("set_allowed", addr(MERCHANT), nativeToScVal(true)));
console.log("allowlist", r.hash, r.status);

async function attempt(label, source, op) {
  try { const r = await submit(source, op); console.log(label, r.status, r.hash); return r; }
  catch (e) { console.log(label, "REJECTED:", String(e.message).slice(0, 160)); return null; }
}
const { createHash } = await import("node:crypto");
function intentDigest(to, amountStroops) {
  const addrXdr = new Address(to).toScVal().toXDR();
  const amt = Buffer.alloc(16); amt.writeBigInt64BE(BigInt(amountStroops) >> 64n, 0); amt.writeBigUInt64BE(BigInt(amountStroops) & ((1n<<64n)-1n), 8);
  return createHash("sha256").update(Buffer.concat([addrXdr, amt, Buffer.from("pay")])).digest();
}
const expiry = BigInt(Math.floor(Date.now()/1000) + 3600);
const good = intentDigest(MERCHANT, 2n * STROOP);
await attempt("owner commits intent digest (merchant, 2 XLM, pay)", owner,
  contract.call("commit_intent", xdr.ScVal.scvBytes(good), nativeToScVal(expiry, { type: "u64" })));
await attempt("trojan: same digest, swapped amount 4 XLM", agent,
  contract.call("pay_with_digest", addr(MERCHANT), i128(4n * STROOP), xdr.ScVal.scvBytes(good)));
await attempt("agent pays exact committed intent 2 XLM", agent,
  contract.call("pay_with_digest", addr(MERCHANT), i128(2n * STROOP), xdr.ScVal.scvBytes(good)));
await attempt("replay committed intent", agent,
  contract.call("pay_with_digest", addr(MERCHANT), i128(2n * STROOP), xdr.ScVal.scvBytes(good)));
writeFileSync(new URL("../policy-v3-deployment.json", import.meta.url), JSON.stringify({
  contractId, owner: owner.publicKey(), agent: agent.publicKey(), merchant: MERCHANT,
  version: "v3 call-tree policy firewall (intent digest pinning)",
}, null, 2));
console.log("saved policy-v3-deployment.json");
