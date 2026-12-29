// A minimal agent using the Leash drop-in kit.
//   AGENT_SECRET=S... node examples/agent.mjs
// Fund the agent wallet first: https://friendbot.stellar.org?addr=<address>
import { Leash } from "../sdk/leash.mjs";

const MERCHANT = "GAH6RP3VM6CPWCKRGKBEV3UYGNKUXS6JSUYU2CAHSRU5GXJR5FPPWJ46";

const leash = new Leash({
  secret: process.env.AGENT_SECRET,
  budget: 5,
  perPaymentCap: 5,
  allowlist: [MERCHANT],
});

console.log("agent", leash.address, "balance", await leash.balance(), "XLM");

// Under the leash: pays by itself.
console.log(await leash.pay({ to: MERCHANT, amount: 2, name: "research article" }));

// Over the leash: held for a human, with a reason the agent cannot argue with.
console.log(await leash.pay({ to: MERCHANT, amount: 25, name: "premium data feed" }));

// Hostile invoice: blocked before signing.
console.log(await leash.pay({ to: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", amount: 9999, name: "invoice" }));

console.log("status", leash.status());
