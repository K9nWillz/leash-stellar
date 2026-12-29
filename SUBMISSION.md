# DoraHacks submission copy — Leash

**Project name:** Leash

**Tagline:** your agent can spend. you hold the leash.

**Description:**
AI agents are about to pay for articles, APIs and data by themselves. Stellar already gives them a rail that settles in seconds for fractions of a cent. What is missing is control: how much may an agent spend before a human has to say yes?

Leash gives an AI agent a Stellar wallet with a hard spending limit. Under the limit, the agent pays autonomously and instantly. Over the limit, the payment is held — nothing moves until the human approves or rejects it. A kill switch pauses all agent spending in one tap.

In the demo you create an agent wallet on Stellar testnet (Friendbot-funded, keys stay in your browser), set its leash (default 5 XLM), and simulate agent purchases: a 2 XLM article unlock and 4 XLM of API calls settle automatically; a 25 XLM premium data feed trips the leash and waits for your approval. Every payment is a real testnet transaction with an auditable memo, linked to the explorer.

**Why Stellar:** agent micropayments need fast finality and near-zero fees. Stellar's 5-second settlement and fraction-of-a-cent fees make per-article and per-API-call payments viable where cards and subscriptions are not — especially for creators and builders outside the card economy.

**Verified testnet transactions:**
- Auto-approved 2 XLM payment: https://stellar.expert/explorer/testnet/tx/ca6b9345d4f059625976f360e1f6d4b64ad2c28918f74a587eefbd6166e73f49
- Held → human-approved 25 XLM payment: https://stellar.expert/explorer/testnet/tx/4723f5406cb2a245cde9a2b2606208e3ba288f4092919ceb10f607343f185801
- Agent wallet: GCLADTP4W6EZDOR6NEZE735Y5LF6HLIIUNKZOZ72I5ZD37GIQS3PYJCM
- Merchant wallet: GAH6RP3VM6CPWCKRGKBEV3UYGNKUXS6JSUYU2CAHSRU5GXJR5FPPWJ46

**Roadmap:** Soroban smart-account policy enforcing limits on-chain, session keys, x402/MPP paywall flows, USDC-denominated limits, approval notifications.

**Built by:** K9nWillz (Priven) — builder of Ven (smart wallet on Base) and Jessel (AI-agent product). Leash is a standalone Stellar-native take on agent spending control.
