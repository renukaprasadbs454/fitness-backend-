const prisma = require("../database/prismaClient");
const ApiError = require("../utils/ApiError");
const adminRepository = require("../repositories/admin.repository");
const membership = require("./membership.service");
const razorpay = require("./razorpay.service");
const consultation = require("./consultation.service");

const paise = (amount) => Math.round(Number(amount) * 100);
const activeCredit = (userId) => ({ userId, usedAt: null, payment: { status: "SUCCESS" } });

async function requireActiveMembership(userId, db = prisma, booking = false) {
  const current = await membership.current(userId, db);
  if (current?.status !== "ACTIVE" || (booking && current.package.access?.coachBooking === false)) {
    const error = new ApiError(402, "Choose an active coaching plan to continue.");
    error.code = "MEMBERSHIP_REQUIRED";
    throw error;
  }
  return current;
}

async function getCatalog(userId) {
  const consultationVerification = consultation.verificationMode();
  const [packs, balance, user, consulted] = await Promise.all([
    prisma.sessionPack.findMany({ where: { isActive: true }, orderBy: { size: "asc" } }),
    prisma.sessionCredit.count({ where: activeCredit(userId) }),
    consultationVerification === "ACCOUNT_PHONE"
      ? prisma.user.findUnique({ where: { id: userId }, select: { phone: true } })
      : null,
    prisma.consultationClaim.findFirst({ where: { appointment: { userId } }, select: { phoneHash: true } })
  ]);
  return {
    checkoutAvailable: razorpay.configured(),
    consultationAvailable: Boolean(consultationVerification) && !consulted,
    consultationVerification,
    hasConsultationPhone: Boolean(consultation.savedPhone(user?.phone)),
    packs: packs.map((pack) => ({ size: pack.size, amountPaise: paise(pack.price) })),
    sessionCredits: balance
  };
}

async function getProduct(db, userId, input) {
  if (input.type === "MEMBERSHIP") {
    const pkg = await db.package.findFirst({ where: { id: input.packageId, isActive: true, archivedAt: null } });
    if (!pkg) throw ApiError.notFound("Package not found.");
    return {
      purpose: "SUBSCRIPTION", referenceId: pkg.id, currency: pkg.currency, name: pkg.name,
      basePaise: paise(pkg.price), durationMonths: pkg.durationMonths, durationDays: pkg.durationDays,
      sessionCount: pkg.sessionCount, color: pkg.color
    };
  }
  await requireActiveMembership(userId, db);
  const pack = await db.sessionPack.findFirst({ where: { size: input.packSize, isActive: true } });
  if (!pack) throw ApiError.notFound("Session pack not found.");
  return {
    purpose: "SESSION_PACK", referenceId: String(pack.size), currency: "INR",
    name: `${pack.size} coaching sessions`, basePaise: paise(pack.price), packSize: pack.size
  };
}

async function getQuote(userId, input, db = prisma, reserve = false) {
  const product = await getProduct(db, userId, input);
  if (product.currency !== "INR") throw ApiError.badRequest("This checkout supports INR pricing.");
  let promoId = null;
  let discountPaise = 0;
  if (input.promoCode) {
    const code = input.promoCode.trim().toUpperCase();
    if (reserve) await db.$queryRaw`SELECT id FROM public.promo_codes WHERE code = ${code} FOR UPDATE`;
    const promo = await db.promoCode.findUnique({ where: { code } });
    const now = new Date();
    if (!promo?.isActive || !promo.appliesTo.includes(product.purpose) || (promo.startsAt && promo.startsAt > now)
      || (promo.expiresAt && promo.expiresAt <= now)) {
      throw ApiError.badRequest("This promo code is unavailable for the selected purchase.");
    }
    const where = { promoId: promo.id, status: { in: ["PENDING", "SUCCESS", "REFUNDED"] } };
    const [reserved, byClient] = await Promise.all([
      promo.maxUses == null ? 0 : db.payment.count({ where }),
      promo.perUserLimit == null ? 0 : db.payment.count({ where: { ...where, userId } })
    ]);
    if ((promo.maxUses != null && reserved >= promo.maxUses) || (promo.perUserLimit != null && byClient >= promo.perUserLimit)) {
      throw ApiError.conflict("This promo code has reached its redemption limit.");
    }
    promoId = promo.id;
    discountPaise = promo.kind === "PERCENT" ? Math.round(product.basePaise * promo.value / 100) : promo.value;
  }
  const amountPaise = product.basePaise - discountPaise;
  if (amountPaise < 100) throw ApiError.badRequest("The final amount must be at least ₹1.");
  return { ...product, promoId, promoCode: input.promoCode?.trim().toUpperCase() ?? null, discountPaise, amountPaise };
}

async function setPack(adminId, size, { amountPaise, isActive }) {
  return prisma.$transaction(async (db) => {
    const values = { price: amountPaise / 100, isActive };
    const row = await db.sessionPack.upsert({ where: { size }, create: { size, ...values }, update: values });
    await adminRepository.createAuditLog(adminId, "UPDATE_PACKAGE", "SESSION_PACK", String(size), { amountPaise, isActive }, db);
    return { size, amountPaise: paise(row.price), isActive: row.isActive };
  });
}

async function savePromo(adminId, data, id) {
  if (data.startsAt && data.expiresAt && Date.parse(data.startsAt) >= Date.parse(data.expiresAt)) {
    throw ApiError.badRequest("The promo end must follow its start.");
  }
  const values = { ...data, startsAt: data.startsAt ? new Date(data.startsAt) : null, expiresAt: data.expiresAt ? new Date(data.expiresAt) : null };
  return prisma.$transaction(async (db) => {
    const promo = id ? await db.promoCode.update({ where: { id }, data: values }) : await db.promoCode.create({ data: values });
    await adminRepository.createAuditLog(adminId, "UPDATE_PACKAGE", "PROMO_CODE", promo.id, data, db);
    return promo;
  });
}

async function adminCatalog() {
  const [packs, promos] = await Promise.all([
    prisma.sessionPack.findMany({ orderBy: { size: "asc" } }),
    prisma.promoCode.findMany({
      orderBy: { createdAt: "desc" },
      include: { _count: { select: { payments: { where: { status: { in: ["SUCCESS", "REFUNDED"] } } } } } }
    })
  ]);
  return {
    packs: packs.map((row) => ({ size: row.size, amountPaise: paise(row.price), isActive: row.isActive })),
    promos: promos.map(({ _count, ...promo }) => ({ ...promo, redemptions: _count.payments }))
  };
}

module.exports = { getCatalog, getQuote, adminCatalog, savePromo, setPack, paise, activeCredit, requireActiveMembership };
