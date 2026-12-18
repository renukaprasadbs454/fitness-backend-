const { createHmac } = require("node:crypto");
const jwt = require("jsonwebtoken");
const env = require("../config/env");
const prisma = require("../database/prismaClient");
const ApiError = require("../utils/ApiError");

function verificationMode() {
  const { verifyServiceSid, apiKeySid, apiSecret, phoneHashSecret } = env.consultation;
  if (!phoneHashSecret || phoneHashSecret.length < 32) return null;
  return /^VA[0-9a-f]{32}$/i.test(verifyServiceSid ?? "") && apiKeySid && apiSecret ? "SMS" : "ACCOUNT_PHONE";
}

function normalizePhone(phone) {
  const compact = phone.replace(/[\s()-]/g, "");
  const international = /^(?:0|91)?[6-9]\d{9}$/.test(compact) ? `+91${compact.slice(-10)}`
    : compact.startsWith("00") ? `+${compact.slice(2)}` : compact;
  if (!/^\+[1-9]\d{7,14}$/.test(international)) throw ApiError.badRequest("Enter a valid phone number with country code.");
  return international;
}

function hashPhone(phone) {
  return createHmac("sha256", env.consultation.phoneHashSecret).update(`consultation:${phone}`).digest("hex");
}

function savedPhone(phone) {
  if (!phone?.trim()) return null;
  try {
    return normalizePhone(phone);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return null;
  }
}

function sign(userId, audience, data, expiresIn) {
  return jwt.sign(data, env.consultation.phoneHashSecret, { subject: userId, audience, expiresIn });
}

function verify(userId, audience, token) {
  if (verificationMode() !== "SMS") throw new ApiError(503, "SMS verification is currently unavailable.");
  try {
    return jwt.verify(token, env.consultation.phoneHashSecret, { algorithms: ["HS256"], audience, subject: userId });
  } catch {
    throw ApiError.badRequest("Phone verification expired. Request a new code.");
  }
}

async function verifyRequest(resource, data) {
  if (verificationMode() !== "SMS") throw new ApiError(503, "SMS verification is currently unavailable.");
  const { verifyServiceSid, apiKeySid, apiSecret } = env.consultation;
  const authorization = Buffer.from(`${apiKeySid}:${apiSecret}`).toString("base64");
  let response;
  try {
    response = await fetch(`https://verify.twilio.com/v2/Services/${verifyServiceSid}/${resource}`, {
      method: "POST", headers: { Authorization: `Basic ${authorization}` },
      body: new URLSearchParams(data), signal: AbortSignal.timeout(10000), redirect: "error"
    });
  } catch {
    throw new ApiError(502, "Phone verification could not be reached.");
  }
  if (!response.ok) {
    if (response.status === 429) throw new ApiError(429, "Too many verification requests. Try again later.");
    if (resource === "VerificationCheck" && [400, 404].includes(response.status)) {
      throw ApiError.badRequest("That verification code is incorrect or has expired.");
    }
    throw new ApiError(502, "Phone verification could not process the request.");
  }
  return response.json();
}

async function start(userId, phone) {
  const normalized = normalizePhone(phone);
  const result = await verifyRequest("Verifications", { To: normalized, Channel: "sms" });
  if (!/^VE[0-9a-f]{32}$/i.test(result.sid ?? "") || result.to !== normalized) {
    throw new ApiError(502, "Phone verification could not be started.");
  }
  return { challenge: sign(userId, "consultation-challenge", { sid: result.sid, phoneHash: hashPhone(normalized) }, "10m") };
}

async function check(userId, challenge, code) {
  const { sid, phoneHash } = verify(userId, "consultation-challenge", challenge);
  const result = await verifyRequest("VerificationCheck", { VerificationSid: sid, Code: code });
  if (result.status !== "approved" || typeof result.to !== "string" || hashPhone(result.to) !== phoneHash) {
    throw ApiError.badRequest("That verification code is incorrect or has expired.");
  }
  if (await prisma.consultationClaim.findUnique({ where: { phoneHash } })) {
    throw ApiError.conflict("This phone number has already used its free consultation.");
  }
  return { consultationToken: sign(userId, "consultation-booking", { phoneHash }, "30m") };
}

function bookingPhone(user, { consultationToken, consultationPhone }) {
  if (user.role !== "USER") throw ApiError.forbidden("Free consultations are available to client accounts.");
  const mode = verificationMode();
  if (!mode) throw new ApiError(503, "Free consultation booking is currently unavailable.");
  if (mode === "SMS") {
    if (!consultationToken) throw ApiError.badRequest("Verify your consultation phone number by SMS first.");
    return { phoneHash: verify(user.id, "consultation-booking", consultationToken).phoneHash };
  }
  if (!user.isEmailVerified) throw ApiError.forbidden("Verify your account email before booking a consultation.");
  const current = savedPhone(user.phone);
  if (current) return { phoneHash: hashPhone(current) };
  if (!consultationPhone) throw ApiError.badRequest("Add a phone number to book your consultation.");
  const phoneToSave = normalizePhone(consultationPhone);
  return { phoneHash: hashPhone(phoneToSave), phoneToSave };
}

module.exports = { verificationMode, savedPhone, start, check, bookingPhone };
