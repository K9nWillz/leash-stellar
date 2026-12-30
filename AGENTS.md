# Runbook

Leash: agent payments on Stellar with human-held policy. Stellar Hacks: Full Orbit submission.

- Live demo: https://k9nwillz.github.io/leash-stellar/
- Policy vault v2: CDYZXNSNYPAC57TNYNKAESV2TNTGYZ3MIPI23ZOAQN3ZD5F777WVFMJL
- Call-tree firewall v3: CDBBLOJ7NMG42X6FGE47GDQQ3DGFXI3R5CGVWB7QVRJU5BCTETYFA362
- Passkey approval v4: CC4J7HJPTY4SLRUCNNT4JDWT4YFQOFEZOMSD32WPNSH2MSYWBUKN77IG
- Proof reverts: AgentFrozen #9, TimelockActive #10, TicketInvalid #11, CallTreeMismatch #12 (see README proof table)

## Run

```bash
npm install
npm start            # serve the demo site
npm run demo         # headless payment loop proof
node examples/agent.mjs   # SDK example, needs AGENT_SECRET (testnet, Friendbot-funded)
AGENT_SECRET=S... LEASH_BUDGET=5 LEASH_ALLOWLIST=G... node sdk/mcp-server.mjs
node scripts/deploy-policy.mjs      # redeploy v2 vault + proofs
node scripts/deploy-policy-v3.mjs   # redeploy v3 firewall + proofs
node scripts/deploy-policy-v4.mjs   # redeploy v4 passkey approval + proofs
node scripts/x402-server.mjs        # anti-replay x402 paywall
```

Env vars (no secrets in repo): AGENT_SECRET, LEASH_BUDGET, LEASH_CAP, LEASH_ALLOWLIST. Testnet only. Demo keys are generated fresh per deploy and never persisted.
