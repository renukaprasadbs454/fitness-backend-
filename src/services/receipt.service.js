const prisma = require("../database/prismaClient");
const logger = require("../config/logger");
const notificationService = require("./notification.service");
const { sendEmail } = require("../utils/email");

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const formatDate = (date) => date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

function money(paise, currency) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency, minimumFractionDigits: paise % 100 ? 2 : 0 }).format(paise / 100);
}

function buildReceipt(payment, { fullName, endsAt }) {
  const quote = payment.packageQuote;
  const total = money(quote.amountPaise, payment.currency);
  const sessions = quote.packSize ?? quote.sessionCount;
  const rows = [
    ["Item", quote.name],
    ["Price", money(quote.basePaise, payment.currency)],
    quote.discountPaise > 0 && [`Promo code ${quote.promoCode}`, `-${money(quote.discountPaise, payment.currency)}`],
    ["Total paid", total],
    ["Paid on", formatDate(payment.paidAt)],
    endsAt && ["Valid until", formatDate(endsAt)],
    sessions && ["1:1 sessions", sessions],
    ["Payment ID", payment.transactionId]
  ].filter(Boolean);
  return {
    body: `We received ${total} for ${quote.name}.${endsAt ? ` Your plan is active until ${formatDate(endsAt)}.` : " Your sessions are ready to book."}`,
    subject: `Your FitNerve receipt: ${quote.name}`,
    html: `<div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
      <h2>Payment received</h2>
      <p>Hi ${escapeHtml(fullName)}, thank you for your payment.</p>
      <table style="width: 100%; border-collapse: collapse;">${rows.map(([label, value]) => `
        <tr><td style="padding: 8px 0; color: #64748B;">${escapeHtml(label)}</td><td style="padding: 8px 0; text-align: right;">${escapeHtml(value)}</td></tr>`).join("")}
      </table>
    </div>`
  };
}

/** Tells the client their payment went through. Never throws: the payment is already recorded. */
async function sendReceipt(payment) {
  try {
    const [user, membership] = await Promise.all([
      prisma.user.findUnique({ where: { id: payment.userId }, select: { email: true, fullName: true } }),
      prisma.membership.findUnique({ where: { paymentId: payment.id }, select: { endsAt: true } })
    ]);
    if (!user) return;
    const receipt = buildReceipt(payment, { fullName: user.fullName, endsAt: membership?.endsAt });
    const results = await Promise.allSettled([
      notificationService.notify(payment.userId, "SYSTEM", "Payment received", receipt.body),
      sendEmail({ to: user.email, subject: receipt.subject, html: receipt.html })
    ]);
    for (const result of results) {
      if (result.status === "rejected") logger.warn("Payment receipt was not delivered", { paymentId: payment.id, error: result.reason.message });
    }
  } catch (error) {
    logger.warn("Payment receipt was not delivered", { paymentId: payment.id, error: error.message });
  }
}

module.exports = { buildReceipt, sendReceipt };
