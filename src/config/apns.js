const http2 = require("node:http2");
const jwt = require("jsonwebtoken");
const env = require("./env");
const logger = require("./logger");

// Apple rejects provider tokens older than an hour, and refreshing them more
// often than every 20 minutes.
const PROVIDER_TOKEN_MAX_AGE_MS = 45 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10 * 1000;
const IDLE_CLOSE_MS = 5 * 60 * 1000;

let providerToken = null;
let session = null;
let warned = false;

function isConfigured() {
  const { keyBase64, keyId, teamId } = env.apns;
  const ready = Boolean(keyBase64 && keyId && teamId);
  if (!ready && !warned) {
    warned = true;
    logger.warn("[apns] APNS_KEY_BASE64, APNS_KEY_ID or APNS_TEAM_ID is missing — iPhone push notifications are disabled.");
  }
  return ready;
}

function getProviderToken() {
  if (!providerToken || Date.now() - providerToken.createdAt > PROVIDER_TOKEN_MAX_AGE_MS) {
    const { keyBase64, keyId, teamId } = env.apns;
    const key = Buffer.from(keyBase64, "base64").toString("utf8");
    providerToken = { value: jwt.sign({}, key, { algorithm: "ES256", keyid: keyId, issuer: teamId }), createdAt: Date.now() };
  }
  return providerToken.value;
}

/** Apple wants one long-lived connection rather than one per notification. */
function getSession() {
  if (session && !session.closed && !session.destroyed) return session;
  const current = http2.connect(env.apns.host);
  const forget = () => { if (session === current) session = null; };
  current.on("error", (error) => { logger.warn(`[apns] Connection error: ${error.message}`); forget(); });
  current.on("goaway", forget);
  current.on("close", forget);
  current.setTimeout(IDLE_CLOSE_MS, () => current.close());
  // An idle connection must not keep the process alive.
  current.unref();
  session = current;
  return current;
}

/**
 * Sends one notification to one iPhone.
 * Resolves to { ok, status, reason }; rejects only if Apple can't be reached.
 */
function send(deviceToken, payload) {
  return new Promise((resolve, reject) => {
    const connection = getSession();
    const request = connection.request({
      ":method": "POST",
      ":path": `/3/device/${encodeURIComponent(deviceToken)}`,
      authorization: `bearer ${getProviderToken()}`,
      "apns-topic": env.apns.topic,
      "apns-push-type": "alert",
      "apns-priority": "10"
    });
    let status = 0;
    let text = "";
    request.setEncoding("utf8");
    request.setTimeout(REQUEST_TIMEOUT_MS, () => {
      // A connection that went silent is dropped so the next send opens a new one.
      connection.destroy();
      reject(new Error("APNs did not answer in time"));
    });
    request.on("response", (headers) => { status = headers[":status"]; });
    request.on("data", (chunk) => { text += chunk; });
    request.on("error", reject);
    request.on("close", () => reject(new Error("APNs closed the connection")));
    request.on("end", () => {
      if (!status) return;
      let reason;
      try { reason = text ? JSON.parse(text).reason : undefined; } catch { reason = text.slice(0, 200); }
      if (reason === "ExpiredProviderToken") providerToken = null;
      resolve({ ok: status === 200, status, reason });
    });
    request.end(JSON.stringify(payload));
  });
}

function close() {
  if (session) session.close();
  session = null;
}

module.exports = { isConfigured, send, close };
