const { createHmac, timingSafeEqual } = require("node:crypto");
const env = require("../config/env");
const ApiError = require("../utils/ApiError");

function configured() {
  const { keyId, keySecret, webhookSecret } = env.razorpay;
  return Boolean(keyId && keySecret && webhookSecret);
}

async function request(path, body) {
  if (!configured()) throw new ApiError(503, "Online checkout is currently unavailable.");
  const { keyId, keySecret } = env.razorpay;
  const authorization = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
  let response;
  try {
    response = await fetch(`https://api.razorpay.com/v1${path}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Basic ${authorization}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
      redirect: "error"
    });
  } catch {
    throw new ApiError(502, "Razorpay could not be reached. Check payment status before trying again.");
  }
  if (!response.ok) throw new ApiError(502, "Razorpay could not process the request.");
  return response.json();
}

async function findLink(reference) {
  const result = await request(`/payment_links?reference_id=${encodeURIComponent(reference)}`);
  return result.payment_links?.find((link) => link.reference_id === reference) ?? null;
}

async function findLinkForPayment(id) {
  const result = await request(`/payment_links?payment_id=${encodeURIComponent(id)}`);
  return result.payment_links?.find((link) => link.payments?.some((payment) => payment.payment_id === id)) ?? null;
}

function verifyWebhook(bytes, signature) {
  if (!Buffer.isBuffer(bytes) || !env.razorpay.webhookSecret || typeof signature !== "string" || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = createHmac("sha256", env.razorpay.webhookSecret).update(bytes).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

module.exports = {
  configured, findLink, findLinkForPayment, verifyWebhook,
  createLink: (body) => request("/payment_links", body),
  cancelLink: (id) => request(`/payment_links/${encodeURIComponent(id)}/cancel`, {}),
  getLink: (id) => request(`/payment_links/${encodeURIComponent(id)}`),
  getPayment: (id) => request(`/payments/${encodeURIComponent(id)}`)
};
