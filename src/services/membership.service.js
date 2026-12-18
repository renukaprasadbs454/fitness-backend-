const prisma = require("../database/prismaClient");
const adminRepository = require("../repositories/admin.repository");
const ApiError = require("../utils/ApiError");
const { parsePagination, buildMeta } = require("../utils/pagination");

const packageFields = { id: true, name: true, access: true };
const activeAt = (now) => ({ startsAt: { lte: now }, endsAt: { gt: now }, revokedAt: null });

function toDto(record, now) {
  if (!record) return null;
  const status = record.revokedAt ? "REVOKED"
    : record.endsAt <= now ? "EXPIRED"
      : record.startsAt > now ? "SCHEDULED" : "ACTIVE";
  return {
    id: record.id, package: record.package, user: record.user, source: record.source,
    startsAt: record.startsAt, endsAt: record.endsAt, status, transactionId: record.payment?.transactionId ?? null
  };
}

async function current(userId, db = prisma) {
  const now = new Date();
  const include = { package: { select: packageFields } };
  const active = await db.membership.findFirst({
    where: { userId, ...activeAt(now) }, orderBy: [{ source: "desc" }, { endsAt: "desc" }], include
  });
  if (active) return toDto(active, now);
  const latest = await db.membership.findFirst({
    where: { userId, startsAt: { lte: now } }, orderBy: { endsAt: "desc" }, include
  });
  return toDto(latest, now);
}

async function assertFeature(user, feature, db = prisma) {
  if (user.role !== "USER") return null;
  const membership = await current(user.id, db);
  // Accounts with no membership keep access until paid enrollment is rolled out.
  if (!membership) return null;
  if (membership.status !== "ACTIVE" || membership.package.access?.[feature] === false) {
    const error = new ApiError(402, membership.status === "ACTIVE"
      ? "This feature requires a different membership plan."
      : "Your membership has ended. Choose a plan to continue.");
    error.code = "MEMBERSHIP_REQUIRED";
    throw error;
  }
  return membership;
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
        data: { userId, packageId, startsAt, endsAt, source: "TRIAL" },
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
  const where = filters[query.status] ?? {};
  const [records, total] = await Promise.all([
    prisma.membership.findMany({
      where, skip, take: limit, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: {
        package: { select: packageFields },
        user: { select: { id: true, fullName: true, email: true } },
        payment: { select: { transactionId: true } }
      }
    }),
    prisma.membership.count({ where })
  ]);
  return { items: records.map((record) => toDto(record, now)), meta: buildMeta(page, limit, total) };
}

module.exports = { current, assertFeature, grantTrial, list };
