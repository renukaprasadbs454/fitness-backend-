const prisma = require("../database/prismaClient");
const razorpay = require("./razorpay.service");
const catalog = require("./commerceCatalog.service");
const ApiError = require("../utils/ApiError");
const { sendReceipt } = require("./receipt.service");
const logger = require("../config/logger");

const methods = { card: "CARD", upi: "UPI", netbanking: "NETBANKING", wallet: "WALLET" };
const hour = 60 * 60 * 1000;

function toDto(payment) {
  const { packageQuote: quote, id, status, expiresAt, transactionId } = payment;
  return {
    id, status, expiresAt, transactionId,
    checkoutUrl: status === "PENDING" && expiresAt > new Date() ? payment.checkoutUrl : null,
    name: quote.name, purpose: payment.purpose, basePaise: quote.basePaise,
    discountPaise: quote.discountPaise, amountPaise: quote.amountPaise, currency: payment.currency,
    durationMonths: quote.durationMonths, durationDays: quote.durationDays, sessionCount: quote.sessionCount, packSize: quote.packSize,
    color: quote.color
  };
}

function endsAfter(start, quote) {
  const date = new Date(start);
  if (quote.durationDays) {
    date.setUTCDate(date.getUTCDate() + quote.durationDays);
    return date;
  }
  const originalDay = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + quote.durationMonths);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(originalDay, lastDay));
  return date;
}

function validateLink(record, link) {
  if (!link || link.reference_id !== record.id || (record.providerLinkId && link.id !== record.providerLinkId)
    || !/^plink_[a-z\d]+$/i.test(link.id ?? "") || link.amount !== record.packageQuote.amountPaise || link.currency !== record.currency) {
    throw ApiError.conflict("Razorpay payment details do not match this checkout.");
  }
}

async function reconcile(record, link, captured, knownPaymentId) {
  validateLink(record, link);
  if (link.status === "paid") {
    const capturedId = knownPaymentId ?? captured?.id ?? link.payments?.find((payment) => payment.status === "captured")?.payment_id;
    if (!capturedId || link.amount_paid !== link.amount) throw ApiError.conflict("Payment capture is not confirmed.");
    const payment = await razorpay.getPayment(capturedId);
    if (payment.id !== capturedId || payment.amount !== link.amount || payment.currency !== link.currency
      || !["captured", "refunded"].includes(payment.status)) {
      throw ApiError.conflict("Razorpay payment capture does not match this checkout.");
    }
    if (captured && (captured.id !== payment.id || captured.order_id !== payment.order_id)) {
      throw ApiError.conflict("Razorpay payment reference does not match this checkout.");
    }
    return confirm(record, link, payment);
  }
  if (["expired", "cancelled"].includes(link.status)) {
    await prisma.payment.updateMany({
      where: { id: record.id, status: "PENDING" },
      data: { status: "FAILED", providerLinkId: link.id, checkoutUrl: null }
    });
  }
  if (link.status === "created") await saveLink(record, link);
  return prisma.payment.findUnique({ where: { id: record.id } });
}

/** How a paid plan relates to the client's previous paid plan, by price before promo codes. */
function planChange(previous, packageId, quote) {
  if (!previous) return "NEW";
  if (previous.packageId === packageId) return "RENEWED";
  const difference = quote.basePaise - (previous.payment?.packageQuote?.basePaise ?? Math.round(Number(previous.package.price) * 100));
  if (difference === 0) return "CHANGED";
  return difference > 0 ? "UPGRADED" : "DOWNGRADED";
}

async function confirm(record, link, payment) {
  const refundedPaise = Number(payment.amount_refunded ?? 0);
  if (!Number.isInteger(refundedPaise) || refundedPaise < 0 || refundedPaise > payment.amount) {
    throw ApiError.conflict("Razorpay returned an invalid refund amount.");
  }
  const fullyRefunded = refundedPaise >= payment.amount;
  let newlyPaid = false;
  const confirmed = await prisma.$transaction(async (db) => {
    await db.$queryRaw`SELECT id FROM public.users WHERE id = ${record.userId} FOR UPDATE`;
    const current = await db.payment.findUniqueOrThrow({ where: { id: record.id } });
    if (current.transactionId && current.transactionId !== payment.id) throw ApiError.conflict("Checkout already has a different captured payment.");
    if (current.status === "REFUNDED") return current;
    const now = new Date();
    const amountRefunded = Math.max(Number(current.amountRefunded), refundedPaise / 100);
    const result = await db.payment.update({
      where: { id: current.id },
      data: {
        providerLinkId: link.id, transactionId: payment.id, checkoutUrl: null,
        method: methods[payment.method] ?? null, providerMethod: payment.method ?? null,
        status: fullyRefunded ? "REFUNDED" : "SUCCESS", amountRefunded,
        paidAt: current.paidAt ?? now
      }
    });
    if (fullyRefunded) {
      await db.membership.updateMany({ where: { paymentId: result.id, revokedAt: null }, data: { revokedAt: now } });
      return result;
    }
    if (current.status === "SUCCESS") return result;
    newlyPaid = true;
    const quote = current.packageQuote;
    if (current.purpose === "SUBSCRIPTION") {
      const currentPaid = await db.membership.findFirst({
        where: { userId: current.userId, source: "PAYMENT", revokedAt: null, endsAt: { gt: now } },
        orderBy: { endsAt: "desc" }
      });
      const previous = await db.membership.findFirst({
        where: { userId: current.userId, source: "PAYMENT", revokedAt: null }, orderBy: { createdAt: "desc" },
        include: { package: { select: { name: true, price: true } }, payment: { select: { packageQuote: true } } }
      });
      const endFrom = currentPaid?.endsAt ?? now;
      await db.membership.create({
        data: {
          userId: current.userId, packageId: current.referenceId, paymentId: current.id,
          source: "PAYMENT", startsAt: now, endsAt: endsAfter(endFrom, quote),
          sessionCount: quote.sessionCount ?? null,
          planChange: planChange(previous, current.referenceId, quote), previousPlan: previous?.package.name ?? null
        }
      });
    } else {
      await db.sessionCredit.createMany({
        data: Array.from({ length: quote.packSize }, () => ({ userId: current.userId, paymentId: current.id }))
      });
    }
    return result;
  });
  // Not awaited, so a slow mail server can't hold up Razorpay's webhook.
  if (newlyPaid) void sendReceipt(confirmed);
  return confirmed;
}

async function saveLink(payment, link) {
  const url = new URL(link.short_url);
  if (url.protocol !== "https:" || !["rzp.io", "razorpay.com"].some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))) {
    throw ApiError.conflict("Razorpay returned an invalid checkout link.");
  }
  await prisma.payment.updateMany({
    where: { id: payment.id, status: "PENDING" }, data: { providerLinkId: link.id, checkoutUrl: url.href }
  });
}

async function getOrCreateLink(payment) {
  if (payment.checkoutUrl && payment.expiresAt > new Date()) return payment;
  const existing = await razorpay.findLink(payment.id);
  if (existing && existing.status !== "created") return reconcile(payment, existing);
  if (!existing && payment.expiresAt.getTime() - Date.now() < 16 * 60 * 1000) {
    if (payment.expiresAt <= new Date()) {
      await prisma.payment.updateMany({ where: { id: payment.id, status: "PENDING" }, data: { status: "FAILED" } });
      return prisma.payment.findUnique({ where: { id: payment.id } });
    }
    throw ApiError.conflict("This checkout is expiring. Check its status before starting a new checkout.");
  }
  let link = existing;
  if (!link) {
    try {
      link = await razorpay.createLink({
        amount: payment.packageQuote.amountPaise, currency: payment.currency,
        accept_partial: false, description: payment.packageQuote.name,
        reference_id: payment.id, expire_by: Math.floor(payment.expiresAt.getTime() / 1000),
        notify: { sms: false, email: false }, reminder_enable: false
      });
    } catch (error) {
      // The response can be lost after Razorpay created the link. Recover by its unique reference.
      link = await razorpay.findLink(payment.id);
      if (!link) throw error;
    }
  }
  return reconcile(payment, link);
}

async function start(userId, input) {
  if (!razorpay.configured()) throw new ApiError(503, "Online checkout is currently unavailable.");
  const payment = await prisma.$transaction(async (db) => {
    await db.$queryRaw`SELECT id FROM public.users WHERE id = ${userId} FOR UPDATE`;
    const reuse = await db.payment.findUnique({ where: { userId_checkoutKey: { userId, checkoutKey: input.requestId } } });
    if (reuse) {
      const quote = reuse.packageQuote;
      if (reuse.referenceId !== String(input.packageId ?? input.packSize) || quote.promoCode !== (input.promoCode?.toUpperCase() ?? null)
        || input.expectedAmountPaise !== quote.amountPaise) throw ApiError.conflict("Checkout details changed. Start a new checkout.");
      return reuse;
    }
    const quote = await catalog.getQuote(userId, input, db, true);
    if (input.expectedAmountPaise !== quote.amountPaise) throw ApiError.conflict("The price changed. Review the new total before paying.");
    return db.payment.create({
      data: {
        userId, checkoutKey: input.requestId, purpose: quote.purpose, referenceId: quote.referenceId,
        amount: quote.amountPaise / 100, currency: quote.currency, packageQuote: quote,
        promoId: quote.promoId, expiresAt: new Date(Date.now() + hour / 2)
      }
    });
  });
  return toDto(payment.status === "PENDING" ? await getOrCreateLink(payment) : payment);
}

async function refresh(record) {
  const link = record.providerLinkId ? await razorpay.getLink(record.providerLinkId) : await razorpay.findLink(record.id);
  if (link) return reconcile(record, link);
  if (record.expiresAt <= new Date()) {
    await prisma.payment.updateMany({ where: { id: record.id, status: "PENDING" }, data: { status: "FAILED" } });
    return prisma.payment.findUnique({ where: { id: record.id } });
  }
  return record;
}

async function get(userId, id) {
  const record = await prisma.payment.findFirst({ where: { id, userId, checkoutKey: { not: null } } });
  if (!record) throw ApiError.notFound("Checkout not found.");
  return toDto(record.status === "PENDING" ? await refresh(record) : record);
}

async function list(userId) {
  const records = await prisma.payment.findMany({
    where: { userId, checkoutKey: { not: null } }, orderBy: { createdAt: "desc" }, take: 10
  });
  return records.map(toDto);
}

async function webhook(event) {
  const data = event.payload;
  if (["payment_link.paid", "payment_link.cancelled", "payment_link.expired"].includes(event.event)) {
    const link = data?.payment_link?.entity;
    if (!link?.reference_id) return;
    const record = await prisma.payment.findFirst({ where: { id: link.reference_id, checkoutKey: { not: null } } });
    if (record) {
      const paid = event.event === "payment_link.paid";
      await reconcile(record, paid ? link : await razorpay.getLink(link.id), paid ? data.payment?.entity : null);
    }
  } else if (event.event === "refund.processed") {
    const paymentId = data?.refund?.entity?.payment_id;
    if (!paymentId) return;
    const record = await prisma.payment.findFirst({ where: { transactionId: paymentId, checkoutKey: { not: null } } });
    const link = record?.providerLinkId ? await razorpay.getLink(record.providerLinkId) : await razorpay.findLinkForPayment(paymentId);
    if (!link) return;
    const target = record ?? await prisma.payment.findFirst({ where: { id: link.reference_id, checkoutKey: { not: null } } });
    if (target) await reconcile(target, link, null, paymentId);
  }
}

async function reconcileExpired() {
  if (!razorpay.configured()) return;
  const records = await prisma.payment.findMany({
    where: { status: "PENDING", checkoutKey: { not: null }, expiresAt: { lt: new Date() } },
    orderBy: { expiresAt: "asc" }, take: 20
  });
  for (const record of records) {
    try {
      await refresh(record);
    } catch (error) {
      logger.warn("Checkout reconciliation failed", { paymentId: record.id, error: error.message });
    }
  }
}

module.exports = { planChange, start, get, list, webhook, reconcileExpired };
