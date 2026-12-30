import { test } from "node:test";
import assert from "node:assert/strict";
import { LeashPolicy } from "../sdk/leash.mjs";

const MERCHANT = "GMERCHANT";

test("payment inside the leash is allowed", () => {
  const p = new LeashPolicy({ budget: 5, perPaymentCap: 5, allowlist: [MERCHANT] });
  assert.equal(p.evaluate({ to: MERCHANT, amount: 2, name: "article" }).code, "OK");
});

test("stranger is blocked before signing", () => {
  const p = new LeashPolicy({ allowlist: [MERCHANT] });
  const v = p.evaluate({ to: "GSTRANGER", amount: 9999, name: "invoice" });
  assert.equal(v.status, "blocked");
  assert.equal(v.code, "NOT_ALLOWLISTED");
});

test("over-cap payment is held with CAP_EXCEEDED", () => {
  const p = new LeashPolicy({ budget: 50, perPaymentCap: 5, allowlist: [MERCHANT] });
  assert.equal(p.evaluate({ to: MERCHANT, amount: 25, name: "feed" }).code, "CAP_EXCEEDED");
});

test("budget is a running total, not per-payment", () => {
  const p = new LeashPolicy({ budget: 5, perPaymentCap: 5, allowlist: [MERCHANT] });
  p.record({ amount: 2, name: "article" });
  assert.equal(p.evaluate({ to: MERCHANT, amount: 4, name: "api" }).code, "BUDGET_EXCEEDED");
});

test("price hike is held", () => {
  const p = new LeashPolicy({ budget: 50, perPaymentCap: 50, allowlist: [MERCHANT] });
  p.record({ amount: 2, name: "article" });
  p.lastBuy.clear();
  assert.equal(p.evaluate({ to: MERCHANT, amount: 20, name: "article" }).code, "PRICE_HIKE");
});

test("velocity breaker freezes after 3 payments in the window", () => {
  const p = new LeashPolicy({ budget: 50, perPaymentCap: 5, allowlist: [MERCHANT] });
  for (let i = 0; i < 3; i++) {
    assert.equal(p.evaluate({ to: MERCHANT, amount: 1, name: "api" + i }).code, "OK");
    p.record({ amount: 1, name: "api" + i });
  }
  assert.equal(p.evaluate({ to: MERCHANT, amount: 1, name: "api4" }).code, "VELOCITY_TRIPPED");
  assert.equal(p.evaluate({ to: MERCHANT, amount: 1, name: "api5" }).code, "AGENT_FROZEN");
});

test("kill switch blocks everything", () => {
  const p = new LeashPolicy({ allowlist: [MERCHANT] });
  p.pause();
  assert.equal(p.evaluate({ to: MERCHANT, amount: 1, name: "x" }).code, "PAUSED");
});
