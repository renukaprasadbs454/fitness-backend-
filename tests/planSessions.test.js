const test = require("node:test");
const assert = require("node:assert/strict");

// The config module needs these to load; nothing here connects to them.
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "test-access-secret";
process.env.JWT_REFRESH_SECRET ||= "test-refresh-secret";

const { takeSession } = require("../src/services/membership.service");

const DAY = 86400000;
const inDays = (days) => new Date(Date.now() + days * DAY);
const plan = (id, sessionCount, sessionsUsed, endsInDays, access = {}) => ({
  id, sessionCount, sessionsUsed, endsAt: inDays(endsInDays), package: { access }
});

function fakeDb(plans) {
  return {
    membership: {
      findMany: async () => [...plans].sort((a, b) => a.endsAt - b.endsAt),
      updateMany: async ({ where }) => {
        const match = plans.find((item) => item.id === where.id && item.sessionsUsed < where.sessionsUsed.lt);
        if (match) match.sessionsUsed += 1;
        return { count: match ? 1 : 0 };
      }
    }
  };
}

test("booking stops once the plan's sessions are used", async () => {
  const db = fakeDb([plan("a", 2, 0, 30)]);
  assert.equal(await takeSession("u", inDays(1), db), "a");
  assert.equal(await takeSession("u", inDays(2), db), "a");
  await assert.rejects(takeSession("u", inDays(3), db), { statusCode: 409, message: /All sessions in the plan are booked/ });
});

test("a session must take place before the plan ends", async () => {
  const plans = [plan("a", 2, 0, 30)];
  await assert.rejects(takeSession("u", inDays(31), fakeDb(plans)), { statusCode: 409, message: /plan ends before/ });
  assert.equal(plans[0].sessionsUsed, 0);
});

test("after an early renewal the older plan's sessions are used first", async () => {
  const db = fakeDb([plan("new", 2, 0, 40), plan("old", 2, 1, 10)]);
  assert.equal(await takeSession("u", inDays(1), db), "old");
  assert.equal(await takeSession("u", inDays(1), db), "new");
});

test("nothing is counted for plans without a limit", async () => {
  assert.equal(await takeSession("u", inDays(1), fakeDb([plan("a", null, 0, 30), plan("b", 1, 0, 30)])), null);
  assert.equal(await takeSession("u", inDays(1), fakeDb([plan("a", 1, 0, 30, { coachBooking: false })])), null);
});
