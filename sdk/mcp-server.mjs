#!/usr/bin/env node
// Leash MCP server: give any MCP-capable agent a wallet with a leash.
//
//   AGENT_SECRET=S... LEASH_BUDGET=5 LEASH_ALLOWLIST=G...,G... node sdk/mcp-server.mjs
//
// Tools:
//   leash_status         budget, spent, remaining, paused, allowlist
//   leash_check_payment  dry-run a payment against policy (no money moves)
//   leash_pay            policy-checked payment on Stellar testnet
//   leash_pause          pull the kill switch (owner action)
//
// Refusals explain exactly why and tell the agent not to retry or split
// payments, because an LLM told only "error" will try variations.
import { createInterface } from "node:readline";
import { Leash, LeashPolicy } from "./leash.mjs";

const allowlist = (process.env.LEASH_ALLOWLIST ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const policyOpts = {
  budget: Number(process.env.LEASH_BUDGET ?? 5),
  perPaymentCap: Number(process.env.LEASH_CAP ?? 5),
  allowlist,
};
const leash = process.env.AGENT_SECRET
  ? new Leash({ secret: process.env.AGENT_SECRET, ...policyOpts })
  : new LeashPolicy(policyOpts);

const tools = [
  {
    name: "leash_status",
    description: "Show the agent wallet policy: budget, spent, remaining, kill switch, merchant allowlist.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "leash_check_payment",
    description: "Dry-run a payment against the leash policy. Returns allowed, held (needs human approval), or blocked, with the reason. No money moves.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: "Destination Stellar address (G...)" },
        amount: { type: "number", description: "Amount in XLM" },
        name: { type: "string", description: "What is being bought, e.g. 'research article'" },
      },
      required: ["to", "amount"],
    },
  },
  {
    name: "leash_simulate",
    description: "Dry-run a payment and return a structured refusal code (OK, CAP_EXCEEDED, BUDGET_EXCEEDED, NOT_ALLOWLISTED, VELOCITY_TRIPPED, AGENT_FROZEN, PAUSED, PRICE_HIKE, DUPLICATE) with retryAfterMs where relevant. Always simulate before paying; on any code other than OK, stop and report instead of retrying.",
    inputSchema: {
      type: "object",
      properties: { to: { type: "string" }, amount: { type: "number" }, name: { type: "string" } },
      required: ["to", "amount"],
    },
  },
  {
    name: "leash_pay",
    description: "Pay on Stellar testnet if the leash policy allows it. Over-budget, over-cap, duplicate, price-hiked or non-allowlisted payments are refused before signing, with the reason.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string" }, amount: { type: "number" }, name: { type: "string" },
      },
      required: ["to", "amount"],
    },
  },
  {
    name: "leash_pause",
    description: "Pull or release the kill switch. While paused, the agent cannot spend anything.",
    inputSchema: {
      type: "object",
      properties: { paused: { type: "boolean" } },
      required: ["paused"],
    },
  },
];

async function callTool(name, args = {}) {
  switch (name) {
    case "leash_status":
      return { address: leash.address ?? null, ...leash.status() };
    case "leash_check_payment":
    case "leash_simulate":
      return leash.evaluate(args);
    case "leash_pay":
      if (!leash.pay) return { status: "blocked", reason: "No AGENT_SECRET configured on the MCP server. Policy checks still work via leash_check_payment." };
      return leash.pay(args);
    case "leash_pause":
      args.paused ? leash.pause() : leash.resume();
      return leash.status();
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let req;
  try { req = JSON.parse(line); } catch { return; }
  const { id, method, params } = req;
  try {
    if (method === "initialize") {
      send({ jsonrpc: "2.0", id, result: {
        protocolVersion: params?.protocolVersion ?? "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "leash", version: "0.1.0" },
      }});
    } else if (method === "tools/list") {
      send({ jsonrpc: "2.0", id, result: { tools } });
    } else if (method === "tools/call") {
      const result = await callTool(params.name, params.arguments);
      send({ jsonrpc: "2.0", id, result: {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      }});
    } else if (id !== undefined) {
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  } catch (e) {
    send({ jsonrpc: "2.0", id, result: {
      content: [{ type: "text", text: JSON.stringify({ status: "error", reason: e.message }) }],
      isError: true,
    }});
  }
});
