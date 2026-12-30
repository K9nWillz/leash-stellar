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

// v4: on-chain P-256 passkey approval, deployed separately
let r = await submit(owner, contract.call("init", addr(owner.publicKey()), addr(agent.publicKey()), addr(XLM_SAC), i128(5n * STROOP), i128(5n * STROOP)));
console.log("init", r.hash, r.status);
r = await submit(owner, contract.call("deposit", i128(100n * STROOP)));
console.log("deposit", r.hash, r.status);
r = await submit(owner, contract.call("set_allowed", addr(MERCHANT), nativeToScVal(true)));
console.log("allowlist", r.hash, r.status);

async function attempt(label, source, op) {
  try { const r = await submit(source, op); console.log(label, r.status, r.hash); return r; }
  catch (e) { console.log(label, "REJECTED:", String(e.message).slice(0, 160)); return null; }
}
const { createHash, execFileSync } = await import("node:crypto").then(async (c) => ({ ...c, execFileSync: (await import("node:child_process")).execFileSync }));
function approvalDigest(to, amountStroops, expiry) {
  const amt = Buffer.alloc(16); amt.writeBigInt64BE(BigInt(amountStroops) >> 64n, 0); amt.writeBigUInt64BE(BigInt(amountStroops) & ((1n<<64n)-1n), 8);
  const exp = Buffer.alloc(8); exp.writeBigUInt64BE(BigInt(expiry));
  return createHash("sha256").update(Buffer.concat([new Address(to).toScVal().toXDR(), amt, exp, Buffer.from("approve")])).digest();
}
// P-256 signing over the prehashed digest, the way a WebAuthn authenticator
// signature is verified by secp256r1_verify on-chain.
const py = `
import sys
from cryptography.hazmat.primitives.asymmetric import ec, utils
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
key = ec.generate_private_key(ec.SECP256R1())
pub = key.public_key().public_numbers()
print((b"\x04" + pub.x.to_bytes(32,"big") + pub.y.to_bytes(32,"big")).hex())
digest = bytes.fromhex(sys.argv[1])
der = key.sign(digest, ec.ECDSA(utils.Prehashed(hashes.SHA256())))
r, s = decode_dss_signature(der)
print((r.to_bytes(32,"big") + s.to_bytes(32,"big")).hex())
`;
const expiry = BigInt(Math.floor(Date.now()/1000) + 600);
const digest25 = approvalDigest(MERCHANT, 25n * STROOP, expiry);
const [pubHex, sigHex] = execFileSync(process.env.HOME + "/workspace/tools/venv/bin/python", ["-c", py, digest25.toString("hex")], { encoding: "utf8" }).trim().split("\n");
const pub = Buffer.from(pubHex, "hex");
const sig25 = Buffer.from(sigHex, "hex");
await attempt("owner registers passkey public key", owner,
  contract.call("set_owner_passkey", xdr.ScVal.scvBytes(pub)));
await attempt("tampered: passkey sig for 25 XLM, call asks 50", agent,
  contract.call("pay_passkey_approved", addr(MERCHANT), i128(50n * STROOP), nativeToScVal(expiry, { type: "u64" }), xdr.ScVal.scvBytes(sig25)));
await attempt("passkey-approved 25 XLM over the 5 XLM leash", agent,
  contract.call("pay_passkey_approved", addr(MERCHANT), i128(25n * STROOP), nativeToScVal(expiry, { type: "u64" }), xdr.ScVal.scvBytes(sig25)));
await attempt("replay same passkey approval", agent,
  contract.call("pay_passkey_approved", addr(MERCHANT), i128(25n * STROOP), nativeToScVal(expiry, { type: "u64" }), xdr.ScVal.scvBytes(sig25)));
writeFileSync(new URL("../policy-v4-deployment.json", import.meta.url), JSON.stringify({
  contractId, owner: owner.publicKey(), agent: agent.publicKey(), merchant: MERCHANT,
  version: "v4 on-chain P-256 passkey approval (secp256r1_verify)",
}, null, 2));
console.log("saved policy-v4-deployment.json");
