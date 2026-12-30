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

// v5: real WebAuthn assertion verified on-chain
let r = await submit(owner, contract.call("init", addr(owner.publicKey()), addr(agent.publicKey()), addr(XLM_SAC), i128(5n * STROOP), i128(5n * STROOP)));
console.log("init", r.hash, r.status);
async function attempt(label, source, op) {
  try { const r = await submit(source, op); console.log(label, r.status, r.hash, r.returnValue ? JSON.stringify(r.returnValue) : ""); return r; }
  catch (e) { console.log(label, "REJECTED:", String(e.message).slice(0, 160)); return null; }
}
const { createHash, execFileSync } = await import("node:crypto").then(async (c) => ({ ...c, execFileSync: (await import("node:child_process")).execFileSync }));
const digest = createHash("sha256").update("approve merchant 25 XLM expiry").digest();
const py = `
import sys, hashlib, base64, json
from cryptography.hazmat.primitives.asymmetric import ec, utils
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
key = ec.generate_private_key(ec.SECP256R1())
pub = key.public_key().public_numbers()
print((b"\x04" + pub.x.to_bytes(32,"big") + pub.y.to_bytes(32,"big")).hex())
digest = bytes.fromhex(sys.argv[1])
challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode()
client = json.dumps({"type":"webauthn.get","challenge":challenge,"origin":"https://k9nwillz.github.io","crossOrigin":False}, separators=(",",":")).encode()
auth = hashlib.sha256(b"k9nwillz.github.io").digest() + bytes([5]) + (1).to_bytes(4,"big")
msg = hashlib.sha256(auth + hashlib.sha256(client).digest()).digest()
der = key.sign(msg, ec.ECDSA(utils.Prehashed(hashes.SHA256())))
r, s = decode_dss_signature(der)
print(auth.hex()); print(client.hex()); print((r.to_bytes(32,"big") + s.to_bytes(32,"big")).hex())
`;
const [pubHex, authHex, clientHex, sigHex] = execFileSync(process.env.HOME + "/workspace/tools/venv/bin/python", ["-c", py, digest.toString("hex")], { encoding: "utf8" }).trim().split("\n");
await attempt("verify genuine WebAuthn assertion on-chain", agent,
  contract.call("verify_passkey_assertion", xdr.ScVal.scvBytes(Buffer.from(pubHex,"hex")), xdr.ScVal.scvBytes(digest),
    xdr.ScVal.scvBytes(Buffer.from(authHex,"hex")), xdr.ScVal.scvBytes(Buffer.from(clientHex,"hex")), xdr.ScVal.scvBytes(Buffer.from(sigHex,"hex"))));
const wrongDigest = createHash("sha256").update("different approval").digest();
await attempt("same assertion, different approval digest", agent,
  contract.call("verify_passkey_assertion", xdr.ScVal.scvBytes(Buffer.from(pubHex,"hex")), xdr.ScVal.scvBytes(wrongDigest),
    xdr.ScVal.scvBytes(Buffer.from(authHex,"hex")), xdr.ScVal.scvBytes(Buffer.from(clientHex,"hex")), xdr.ScVal.scvBytes(Buffer.from(sigHex,"hex"))));
writeFileSync(new URL("../policy-v5-deployment.json", import.meta.url), JSON.stringify({
  contractId, version: "v5 WebAuthn assertion verification on-chain",
}, null, 2));
console.log("saved policy-v5-deployment.json");
