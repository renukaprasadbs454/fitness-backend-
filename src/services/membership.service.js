const env = require("../config/env");
const prisma = require("../database/prismaClient");
const adminRepository = require("../repositories/admin.repository");
const ApiError = require("../utils/ApiError");
const { parsePagination, buildMeta } = require("../utils/pagination");

const packageFields = { id: true, name: true, access: true, color: true };
const activeAt = (now) => ({ startsAt: { lte: now }, endsAt: { gt: now }, revokedAt: null });

function toDto(record, now) {
  if (!record) return null;
  const status = record.revokedAt ? "REVOKED"
    : record.endsAt <= now ? "EXPIRED"
      : record.startsAt > now ? "SCHEDULED" : "ACTIVE";
  return {
    id: record.id, package: record.package, user: record.user, source: record.source,
    startsAt: record.startsAt, endsAt: record.endsAt, status,
    sessionCount: record.sessionCount, sessionsUsed: record.sessionsUsed, transactionId: record.payment?.transactionId ?? null,
    planChange: record.planChange, previousPlan: record.previousPlan
  };
}

/**
 * Chat is part of a client's coaching plan. Clients who never had a plan keep
 * access, so they can talk to their coach after a free consultation.
 */
async function assertChatAccess(user, db = prisma) {
  if (user.role !== "USER" || !env.chatRequiresPlan) return null;
  const membership = await current(user.id, db);
  if (!membership) return null;
  if (membership.status !== "ACTIVE" || membership.package.access?.chat === false) {
    const error = new ApiError(402, membership.status === "ACTIVE"
      ? "Your plan doesn't include chat. Choose another plan to message your coach."
      : "Your plan has ended. Choose a plan to keep chatting with your coach.");
    error.code = "MEMBERSHIP_REQUIRED";
    throw error;
  }
  return membership;
}

/** Running plans that include coaching sessions. After an early renewal two can run at once. */
async function bookingPlans(userId, now, db) {
  const plans = await db.membership.findMany({
    where: { userId, ...activeAt(now) }, orderBy: [{ endsAt: "asc" }, { createdAt: "asc" }],
    include: { package: { select: packageFields } }
  });
  return plans.filter((plan) => plan.package.access?.coachBooking !== false);
}

/** Sessions the client can still book from their plans; null means no limit. */
async function sessionsLeft(userId, now, db) {
  const plans = await bookingPlans(userId, now, db);
  if (plans.some((plan) => plan.sessionCount == null)) return null;
  return plans.reduce((total, plan) => total + Math.max(0, plan.sessionCount - plan.sessionsUsed), 0);
}

/**
 * Takes one session from the client's plan for a booking at `scheduledAt`, using
 * the plan that ends first. Returns the plan's id, or null when nothing is
 * counted: the plan has no limit, or there is no plan to check.
 */
async function takeSession(userId, scheduledAt, db) {
  const plans = await bookingPlans(userId, new Date(), db);
  if (!plans.length || plans.some((plan) => plan.sessionCount == null)) return null;
  const covering = plans.filter((plan) => plan.endsAt > scheduledAt);
  if (!covering.length) throw ApiError.conflict("The plan ends before this date. Choose an earlier time or renew the plan.");
  for (const plan of covering) {
    const taken = await db.membership.updateMany({
      where: { id: plan.id, sessionsUsed: { lt: plan.sessionCount } }, data: { sessionsUsed: { increment: 1 } }
    });
    if (taken.count === 1) return plan.id;
  }
  throw ApiError.conflict("All sessions in the plan are booked. Renew the plan or buy extra sessions to book more.");
}

async function current(userId, db = prisma) {
  const now = new Date();
  const include = { package: { select: packageFields } };
  const active = await db.membership.findFirst({
    where: { userId, ...activeAt(now) }, orderBy: [{ source: "desc" }, { endsAt: "desc" }], include
  });
  if (active) return { ...toDto(active, now), sessionsLeft: await sessionsLeft(userId, now, db) };
  const latest = await db.membership.findFirst({
    where: { userId, startsAt: { lte: now } }, orderBy: { endsAt: "desc" }, include
  });
  return toDto(latest, now);
}

async function grantTrial(adminId, { userId, packageId }) {
  try {
    return await prisma.$transaction(async (db) => {
      await db.$queryRaw`SELECT id FROM public.users WHERE id = ${userId} FOR UPDATE`;
      const [user, pkg] = await Promise.all([
        db.user.findFirst({ where: { id: userId, role: "USER", isActive: true }, select: { id: true } }),
        db.package.findFirst({ where: { id: packageId, isActive: true, archivedAt: null } })
      ]);
      if (!user) throw ApiError.notFound("Active client not found");
      if (!pkg?.trialDays) throw ApiError.badRequest("Choose an active package with a trial enabled");
      const previousTrial = await db.membership.findFirst({
        where: { userId, source: "TRIAL" }, select: { id: true }
      });
      if (previousTrial) throw ApiError.conflict("This client has already received a trial");
      const startsAt = new Date();
      const endsAt = new Date(startsAt.getTime() + pkg.trialDays * 86400000);
      const overlap = await db.membership.findFirst({
        where: { userId, revokedAt: null, startsAt: { lt: endsAt }, endsAt: { gt: startsAt } },
        select: { id: true }
      });
      if (overlap) throw ApiError.conflict("The client already has access during this trial period");
      const record = await db.membership.create({
        data: { userId, packageId, startsAt, endsAt, source: "TRIAL", sessionCount: pkg.sessionCount },
        include: { package: { select: packageFields } }
      });
      await adminRepository.createAuditLog(adminId, "UPDATE_PACKAGE", "MEMBERSHIP", record.id, {
        operation: "GRANT_TRIAL", userId, packageId, endsAt: endsAt.toISOString()
      }, db);
      return toDto(record, startsAt);
    });
  } catch (error) {
    if (error.code === "P2002") throw ApiError.conflict("This client has already received a trial");
    throw error;
  }
}

async function list(query) {
  const { page, limit, skip } = parsePagination(query);
  const now = new Date();
  const filters = {
    ACTIVE: activeAt(now),
    EXPIRED: { revokedAt: null, endsAt: { lte: now } },
    REVOKED: { revokedAt: { not: null } },
    SCHEDULED: { revokedAt: null, startsAt: { gt: now } }
  };
  const where = { ...filters[query.status], ...(query.change ? { planChange: query.change } : {}) };
  const active = activeAt(now);
  const paidPlan = { ...active, source: "PAYMENT" };
  const inAWeek = new Date(now.getTime() + 7 * 86400000);
  const [records, total, paid, trial, endingSoon, expired] = await Promise.all([
    prisma.membership.findMany({
      where, skip, take: limit, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: {
        package: { select: packageFields },
        user: { select: { id: true, fullName: true, email: true } },
        payment: { select: { transactionId: true } }
      }
    }),
    prisma.membership.count({ where }),
    // Counted per client: someone who renews early has two plans running.
    prisma.user.count({ where: { memberships: { some: paidPlan } } }),
    prisma.user.count({ where: { memberships: { some: { ...active, source: "TRIAL" }, none: paidPlan } } }),
    prisma.user.count({ where: { memberships: { some: active, none: { ...active, endsAt: { gt: inAWeek } } } } }),
    prisma.user.count({ where: { memberships: { some: filters.EXPIRED, none: active } } })
  ]);
  return {
    items: records.map((record) => toDto(record, now)),
    meta: { ...buildMeta(page, limit, total), summary: { paid, trial, endingSoon, expired } }
  };
}

module.exports = { current, assertChatAccess, takeSession, grantTrial, list };
