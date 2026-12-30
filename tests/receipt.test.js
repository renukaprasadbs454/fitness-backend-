const test = require("node:test");
const assert = require("node:assert/strict");

// The config module needs these to load; nothing here connects to them.
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "test-access-secret";
process.env.JWT_REFRESH_SECRET ||= "test-refresh-secret";

const { buildReceipt } = require("../src/services/receipt.service");
const { planChange } = require("../src/services/checkout.service");
const { updatePackage } = require("../src/validators/package.validator");
const { assertChatAccess } = require("../src/services/membership.service");

const payment = {
  currency: "INR", transactionId: "pay_123", paidAt: new Date("2026-12-30T10:00:00Z"),
  packageQuote: { name: "Silver", basePaise: 549900, discountPaise: 54990, amountPaise: 494910, promoCode: "NEW10", sessionCount: 12 }
};

test("a plan receipt shows the price paid, promo code, end date and payment ID", () => {
  const { html, body } = buildReceipt(payment, { fullName: "<b>Asha</b>", endsAt: new Date("2027-03-30T10:00:00Z") });
  for (const text of ["5,499", "NEW10", "4,949.10", "30 Mar 2027", "pay_123", ">12<"]) assert.ok(html.includes(text), text);
  assert.ok(!html.includes("<b>Asha"));
  assert.match(body, /4,949\.10 for Silver\. Your plan is active until 30 Mar 2027/);
});

test("a session pack receipt has no end date", () => {
  const { html, body } = buildReceipt({ ...payment, packageQuote: { name: "24 coaching sessions", basePaise: 1099900, discountPaise: 0, amountPaise: 1099900, packSize: 24 } }, { fullName: "Asha" });
  assert.ok(!html.includes("Valid until") && !html.includes("Promo code"));
  assert.match(body, /ready to book/);
});

test("plan changes are logged by price before promo codes", () => {
  const previous = { packageId: "a", package: { price: 1 }, payment: { packageQuote: { basePaise: 1000 } } };
  assert.equal(planChange(null, "a", { basePaise: 1000 }), "NEW");
  assert.equal(planChange(previous, "a", { basePaise: 2000 }), "RENEWED");
  assert.equal(planChange(previous, "b", { basePaise: 2000 }), "UPGRADED");
  assert.equal(planChange(previous, "b", { basePaise: 500 }), "DOWNGRADED");
  assert.equal(planChange(previous, "b", { basePaise: 1000 }), "CHANGED");
});

const client = { id: "u", role: "USER" };
const chatDb = (record) => ({ membership: {
  findFirst: async ({ where }) => !record || (where.endsAt && record.endsAt <= new Date()) ? null : record,
  findMany: async () => (record ? [record] : [])
} });
const plan = (days, access = {}) => ({
  id: "m", startsAt: new Date(0), endsAt: new Date(Date.now() + days * 86400000), sessionCount: null, sessionsUsed: 0, package: { access }
});

test("chat asks for a plan once the client's plan has ended or doesn't include it", async () => {
  const required = { statusCode: 402, code: "MEMBERSHIP_REQUIRED" };
  await assert.rejects(assertChatAccess(client, chatDb(plan(-1))), required);
  await assert.rejects(assertChatAccess(client, chatDb(plan(5, { chat: false }))), required);
  assert.equal((await assertChatAccess(client, chatDb(plan(5)))).status, "ACTIVE");
});

test("chat stays open for coaches and for clients who never had a plan", async () => {
  assert.equal(await assertChatAccess({ id: "c", role: "COACH" }, chatDb(plan(-1))), null);
  assert.equal(await assertChatAccess(client, chatDb(null)), null);
});

test("a plan color must be a six-digit hex color", () => {
  assert.equal(updatePackage.body.safeParse({ color: "#EAB308" }).success, true);
  for (const color of ["gold", "#FFF", "#EAB308;background:url(x)"]) assert.equal(updatePackage.body.safeParse({ color }).success, false);
});
