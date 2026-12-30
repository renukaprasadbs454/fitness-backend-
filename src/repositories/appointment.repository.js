const prisma = require("../database/prismaClient");
const ApiError = require("../utils/ApiError");

const includeShape = {
  // Emails are needed to invite both people to a generated Google Meet event.
  coach: { include: { user: { select: { fullName: true, email: true } } } },
  user: { select: { id: true, fullName: true, email: true } }
};

const appointmentRepository = {
  create: (data, db = prisma) => db.appointment.create({ data, include: includeShape }),

  findById: (id) => prisma.appointment.findUnique({ where: { id }, include: includeShape }),

  listForUser: (userId, { skip, take, status }) =>
    prisma.appointment.findMany({
      where: { userId, status: status || undefined },
      include: includeShape,
      orderBy: { scheduledAt: "desc" },
      skip,
      take
    }),

  countForUser: (userId, status) =>
    prisma.appointment.count({ where: { userId, status: status || undefined } }),

  upcomingForUser: (userId, take = 10) =>
    prisma.appointment.findMany({
      where: {
        userId,
        scheduledAt: { gte: new Date() },
        status: { in: ["PENDING", "CONFIRMED"] }
      },
      include: includeShape,
      orderBy: { scheduledAt: "asc" },
      take
    }),

  overlappingForCoach: (coachId, startsAt, endsAt, db = prisma) =>
    db.appointment.findMany({
      where: {
        coachId,
        status: { in: ["PENDING", "CONFIRMED"] },
        scheduledAt: { lt: endsAt }
        // narrowed further in-service using each row's own duration
      }
    }),

  bookingWindowsForCoach: (coachId, from, to) =>
    prisma.appointment.findMany({
      where: {
        coachId,
        status: { in: ["PENDING", "CONFIRMED"] },
        scheduledAt: { lt: to }
      },
      select: { scheduledAt: true, durationMinutes: true }
    }).then((items) => items.filter((item) => new Date(item.scheduledAt).getTime() + item.durationMinutes * 60000 > from.getTime())),

  // Sessions per client, optionally only with one coach: { userId -> { total, upcoming } }.
  countsByClient: async (userIds, coachId) => {
    if (!userIds.length) return new Map();
    const base = { userId: { in: userIds }, ...(coachId ? { coachId } : {}) };
    const [all, upcoming] = await Promise.all([
      prisma.appointment.groupBy({ by: ["userId"], where: base, _count: { _all: true } }),
      prisma.appointment.groupBy({
        by: ["userId"],
        where: { ...base, status: { in: ["PENDING", "CONFIRMED"] }, scheduledAt: { gte: new Date() } },
        _count: { _all: true }
      })
    ]);
    const counts = new Map(all.map((row) => [row.userId, { total: row._count._all, upcoming: 0 }]));
    upcoming.forEach((row) => {
      if (counts.has(row.userId)) counts.get(row.userId).upcoming = row._count._all;
    });
    return counts;
  },

  updateStatus: (id, status) => prisma.$transaction(async (db) => {
    await db.$queryRaw`SELECT id FROM public.appointments WHERE id = ${id} FOR UPDATE`;
    const current = await db.appointment.findUniqueOrThrow({ where: { id } });
    // Bookings that used something paid for or one-time can't be undone and redone freely.
    if ((current.bookingKind !== "STANDARD" || current.membershipId) && current.status === "CANCELLED" && status !== "CANCELLED") {
      throw ApiError.conflict("A cancelled booking cannot be reopened. Please book a new session.");
    }
    if ((current.bookingKind === "SESSION_CREDIT" || current.membershipId) && current.status === "COMPLETED" && status !== "COMPLETED") {
      throw ApiError.conflict("A completed booking cannot be changed.");
    }
    const appointment = await db.appointment.update({ where: { id }, data: { status }, include: includeShape });
    if (status === "CANCELLED" && current.bookingKind === "SESSION_CREDIT") {
      await db.sessionCredit.updateMany({ where: { appointmentId: id }, data: { appointmentId: null, usedAt: null } });
    }
    if (status === "CANCELLED" && current.status !== "CANCELLED" && current.membershipId) {
      await db.membership.updateMany({
        where: { id: current.membershipId, sessionsUsed: { gt: 0 } }, data: { sessionsUsed: { decrement: 1 } }
      });
    }
    return appointment;
  }),

  updateSchedule: (id, { scheduledAt, durationMinutes, resetReminder = false }, db = prisma) =>
    db.appointment.update({
      where: { id },
      data: {
        scheduledAt,
        durationMinutes: durationMinutes ?? undefined,
        // A moved session needs a fresh reminder for its new time.
        reminderSentAt: resetReminder ? null : undefined
      },
      include: includeShape
    }),

  updateDetails: (id, { title, notes }) =>
    prisma.appointment.update({
      where: { id },
      data: {
        title: title ?? undefined,
        notes: notes ?? undefined
      },
      include: includeShape
    }),

  remove: (id) => prisma.appointment.delete({ where: { id } }),

  upcomingForUserWithCoach: (userId, coachId) =>
    prisma.appointment.findMany({
      where: { userId, coachId, status: { in: ["PENDING", "CONFIRMED"] }, scheduledAt: { gte: new Date() } },
      include: includeShape
    }),

  updateMeeting: (id, { meetingLink, meetingProvider, meetingEventId }) =>
    prisma.appointment.update({
      where: { id },
      data: { meetingLink, meetingProvider, meetingEventId },
      include: includeShape
    }),

  // ── Reminders (Phase 3) ─────────────────────────────────
  dueForReminder: (windowStart, windowEnd) =>
    prisma.appointment.findMany({
      where: {
        status: "CONFIRMED",
        reminderSentAt: null,
        scheduledAt: { gte: windowStart, lte: windowEnd }
      },
      include: includeShape
    }),

  claimReminder: (id, scheduledAt, sentAt) =>
    prisma.appointment.updateMany({
      where: {
        id,
        status: "CONFIRMED",
        scheduledAt,
        reminderSentAt: null
      },
      data: { reminderSentAt: sentAt }
    }),

  releaseReminderClaim: (id, sentAt) =>
    prisma.appointment.updateMany({
      where: { id, reminderSentAt: sentAt },
      data: { reminderSentAt: null }
    })
};

module.exports = appointmentRepository;
