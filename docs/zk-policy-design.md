# ZK-proven policy compliance: design (roadmap, not shipped)

Status: design only. Nothing in this document is deployed. The shipped
vaults are v2 (policy) and v3 (call-tree firewall), proven on testnet.

## Problem

Enterprises want agents paying contractors and APIs under a strict cap,
velocity window and vendor allowlist, without publishing salary bands,
vendor identities or per-department burn rates on a public ledger.

## Circuit statement

Public inputs, bound to the deployment so proofs cannot be replayed
across contracts, networks or operations:

- contract address, network passphrase hash, operation tag
- nullifier (hash of secret, operation, epoch)
- commitment to the policy (cap, window, vendor set root)
- payment amount bucket, epoch

Private witness:

- exact cap, exact vendor address, Merkle path into the vendor set
- spent-so-far in the window, agent secret

Constraints proven:

- amount <= cap, and spent + amount <= window budget
- vendor is a member of the committed vendor set
- nullifier is correctly derived from the secret and epoch
- quoted unit price matches the committed invoice hash, so a spoofed
  tool cannot slip a surcharge past a generic pay() check

## On-chain side

- A stateless verifier contract beside the vault, never inside it.
  The vault releases funds only after the verifier accepts and the
  nullifier is persisted in the same transaction.
- Verification via Soroban BN254 host functions (Protocol 25) with a
  Groth16 verifier generated from the Noir circuit.
- A valid proof alone authorizes nothing: replay dies on the persisted
  nullifier, cross-contract replay dies on the domain-bound public
  inputs, and the vault policy checks still run.

## Why it is roadmap here

The verifier tooling is young and this build prioritizes proven
reverts over untested cryptography under a hackathon deadline. The
design is ready to implement against the shipped vault interface.
