const test = require("node:test");
const assert = require("node:assert/strict");
const http2 = require("node:http2");
const { generateKeyPairSync } = require("node:crypto");
const jwt = require("jsonwebtoken");

// The config module needs these to load; nothing here connects to them.
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ||= "test-access-secret";
process.env.JWT_REFRESH_SECRET ||= "test-refresh-secret";

function stub(modulePath, exports) {
  const filename = require.resolve(modulePath);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

const { privateKey, publicKey } = generateKeyPairSync("ec", {
  namedCurve: "P-256",
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" }
});

let devices = [];
let removed = [];
const fcmMessages = [];
stub("../src/database/prismaClient", {
  deviceToken: {
    findMany: async () => devices,
    deleteMany: async ({ where }) => { removed.push(where.token); }
  }
});
stub("../src/config/firebase", {
  getMessaging: () => ({
    sendEachForMulticast: async (message) => {
      fcmMessages.push(message);
      return { successCount: message.tokens.length, failureCount: 0, responses: [] };
    }
  })
});

const env = require("../src/config/env");
const apns = require("../src/config/apns");
const { dispatchPush } = require("../src/services/notification.service");

// Stands in for Apple: answers by device token and records what arrived.
const answers = {
  "ios-gone": [410, { reason: "Unregistered" }],
  "ios-bad": [400, { reason: "BadDeviceToken" }],
  "ios-wrong-app": [400, { reason: "DeviceTokenNotForTopic" }]
};
let received = [];
let connections = 0;
const apple = http2.createServer();
apple.on("session", () => { connections += 1; });
apple.on("stream", (stream, headers) => {
  let text = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => { text += chunk; });
  stream.on("end", () => {
    received.push({ headers, payload: JSON.parse(text) });
    const [status, body] = answers[headers[":path"].split("/").pop()] || [200, null];
    stream.respond({ ":status": status });
    stream.end(body ? JSON.stringify(body) : undefined);
  });
});

test.before(async () => {
  await new Promise((resolve) => { apple.listen(0, "127.0.0.1", resolve); });
  Object.assign(env.apns, {
    keyBase64: Buffer.from(privateKey).toString("base64"),
    keyId: "KEY1234567",
    teamId: "TEAM123456",
    topic: "com.fitnerve.app",
    host: `http://127.0.0.1:${apple.address().port}`
  });
});
test.after(() => { apns.close(); apple.close(); });
test.beforeEach(() => { received = []; removed = []; fcmMessages.length = 0; });

test("iPhones are sent through Apple and Android phones through Firebase", async () => {
  devices = [{ token: "ios-1", platform: "IOS" }, { token: "android-1", platform: "ANDROID" }];
  await dispatchPush("u1", "Hello", "World", { type: "COACH_MESSAGE", roomId: "r1" });

  assert.deepEqual(fcmMessages.map((m) => m.tokens), [["android-1"]]);
  assert.equal(received.length, 1);
  const [{ headers, payload }] = received;
  assert.equal(headers[":path"], "/3/device/ios-1");
  assert.equal(headers["apns-topic"], "com.fitnerve.app");
  assert.equal(headers["apns-push-type"], "alert");
  assert.deepEqual(payload, {
    aps: { alert: { title: "Hello", body: "World" }, sound: "default" },
    body: { type: "COACH_MESSAGE", roomId: "r1" }
  });
  const token = jwt.verify(headers.authorization.replace("bearer ", ""), publicKey, { algorithms: ["ES256"], complete: true });
  assert.equal(token.header.kid, "KEY1234567");
  assert.equal(token.payload.iss, "TEAM123456");
});

test("only dead iPhone tokens are removed, over one connection", async () => {
  devices = ["ios-1", "ios-gone", "ios-bad", "ios-wrong-app"].map((token) => ({ token, platform: "IOS" }));
  await dispatchPush("u1", "Hello", "World");
  assert.equal(received.length, 4);
  assert.deepEqual(removed.sort(), ["ios-bad", "ios-gone"]);
  assert.equal(connections, 1);
});

test("an unreachable Apple server doesn't throw, and sending recovers", async () => {
  const { host } = env.apns;
  devices = [{ token: "ios-1", platform: "IOS" }];
  apns.close();
  env.apns.host = "http://127.0.0.1:1";
  await dispatchPush("u1", "Hello", "World");
  assert.equal(received.length, 0);
  env.apns.host = host;
  await dispatchPush("u1", "Hello", "World");
  assert.equal(received.length, 1);
});

test("iPhone push is skipped when the Apple key isn't configured", async () => {
  const { keyId } = env.apns;
  env.apns.keyId = "";
  devices = [{ token: "ios-1", platform: "IOS" }, { token: "android-1", platform: "ANDROID" }];
  await dispatchPush("u1", "Hello", "World");
  env.apns.keyId = keyId;
  assert.equal(received.length, 0);
  assert.equal(fcmMessages.length, 1);
});
