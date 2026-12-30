const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const bcrypt = require("bcrypt");

// The config module needs these to load; nothing here connects to them.
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "test-access-secret";
process.env.JWT_REFRESH_SECRET ||= "test-refresh-secret";

let user;
const writes = [];
const fakeDb = {
  user: { findUnique: async () => user },
  $transaction: async () => { writes.push("transaction"); }
};
const dbPath = require.resolve("../src/database/prismaClient");
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };
const { deleteOwnAccount, PERSONAL_DATA, FINANCIAL_RECORDS } = require("../src/services/accountDeletion.service");

test("account deletion covers every table that belongs to a user", () => {
  const schema = fs.readFileSync(path.join(__dirname, "../prisma/schema.prisma"), "utf8");
  // Coach and admin accounts can't delete themselves, so their own tables are out of scope.
  const outOfScope = new Set(["Coach", "AdminAuditLog", ...FINANCIAL_RECORDS]);
  const covered = new Set(PERSONAL_DATA.map(([model, field]) => `${model}.${field}`));
  const missing = [];
  for (const [, model, body] of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
    if (outOfScope.has(model)) continue;
    // Required relations only: optional ones are cleared by the database or handled separately.
    for (const [, field] of body.matchAll(/^\s+\w+\s+User\s+@relation\([^)]*fields: \[(\w+)\]/gm)) {
      const key = `${model[0].toLowerCase()}${model.slice(1)}.${field}`;
      if (!covered.has(key)) missing.push(key);
    }
  }
  assert.deepEqual(missing, []);
});

test("account deletion requires the current password", async () => {
  user = { id: "u1", role: "USER", passwordHash: await bcrypt.hash("right-password", 4) };
  await assert.rejects(deleteOwnAccount("u1", ""), { statusCode: 400 });
  await assert.rejects(deleteOwnAccount("u1", "wrong-password"), { statusCode: 400 });
  assert.deepEqual(writes, []);
});

test("coach and admin accounts cannot delete themselves", async () => {
  for (const role of ["COACH", "ADMIN"]) {
    user = { id: "u1", role, passwordHash: await bcrypt.hash("right-password", 4) };
    await assert.rejects(deleteOwnAccount("u1", "right-password"), { statusCode: 403 });
  }
  assert.deepEqual(writes, []);
});
