const { createHash } = require("node:crypto");
const prisma = require("../database/prismaClient");
const customWorkoutRepository = require("../repositories/customWorkout.repository");
const notificationService = require("./notification.service");
const logger = require("../config/logger");
const ApiError = require("../utils/ApiError");
const { parsePagination, buildMeta } = require("../utils/pagination");

const bundleFields = {
  id: true, title: true, startDate: true, entries: true, recipientCount: true, createdAt: true
};

async function list(senderId, query) {
  const { page, limit, skip } = parsePagination(query);
  const where = { senderId };
  const [items, total] = await Promise.all([
    prisma.workoutBundleAssignment.findMany({
      where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip, take: limit, select: bundleFields
    }),
    prisma.workoutBundleAssignment.count({ where })
  ]);
  return { items, meta: buildMeta(page, limit, total) };
}

function scheduledAt(startDate, { dayOffset, timezoneOffset }) {
  const day = new Date(`${startDate}T12:00:00.000Z`);
  day.setUTCDate(day.getUTCDate() + dayOffset);
  day.setUTCMinutes(day.getUTCMinutes() + timezoneOffset);
  return day;
}

async function assign({ id: senderId, role }, { requestId, title, startDate, recipientIds, entries }) {
  const request = { title, startDate, recipientIds, entries };
  const requestHash = createHash("sha256").update(JSON.stringify(request)).digest("hex");
  const where = { senderId_requestId: { senderId, requestId } };
  const readRetry = async () => {
    const existing = await prisma.workoutBundleAssignment.findUnique({
      where, select: { ...bundleFields, requestHash: true }
    });
    if (!existing) return null;
    const { requestHash: savedHash, ...bundle } = existing;
    if (savedHash !== requestHash) throw ApiError.conflict("This request ID was already used for another bundle");
    return bundle;
  };

  const retry = await readRetry();
  if (retry) return retry;

  let bundle;
  try {
    bundle = await prisma.$transaction(async (db) => {
      const coach = role === "COACH"
        ? await db.coach.findUnique({ where: { userId: senderId }, select: { id: true } })
        : null;
      if (role === "COACH" && !coach) throw ApiError.forbidden("Coach profile not found for this account");
      const recipients = await db.user.count({
        where: { id: { in: recipientIds, not: senderId }, role: "USER", isActive: true, assignedCoachId: coach?.id }
      });
      if (recipients !== recipientIds.length) {
        throw ApiError.forbidden("One or more clients are no longer eligible for this assignment");
      }

      const plans = await db.workoutPlan.findMany({
        where: { id: { in: entries.filter((entry) => entry.kind === "PLAN").map((entry) => entry.workoutId) }, isActive: true },
        select: { id: true, title: true }
      });
      const customWorkouts = await db.customWorkout.findMany({
        where: {
          id: { in: entries.filter((entry) => entry.kind === "CUSTOM").map((entry) => entry.workoutId) },
          isAvailable: true,
          OR: [{ assignedByUserId: senderId }, { createdByUserId: senderId }],
          ...(coach && { user: { assignedCoachId: coach.id, isActive: true } })
        },
        select: {
          id: true, title: true, description: true, durationMinutes: true, difficulty: true, categoryKey: true,
          accentColor: true, imageUrl: true, videoUrl: true,
          exercises: {
            orderBy: { sortOrder: "asc" },
            select: { name: true, muscleGroup: true, equipment: true, imageUrl: true, videoUrl: true, sets: true, reps: true }
          }
        }
      });
      const plansById = new Map(plans.map((plan) => [plan.id, plan]));
      const customById = new Map(customWorkouts.map((workout) => [workout.id, workout]));
      const savedEntries = entries.map((entry) => {
        const workout = (entry.kind === "PLAN" ? plansById : customById).get(entry.workoutId);
        if (!workout) throw ApiError.badRequest("One or more selected workouts are no longer available");
        return { ...entry, title: workout.title };
      });
      const record = await db.workoutBundleAssignment.create({
        data: { senderId, requestId, requestHash, title, startDate, entries: savedEntries, recipientCount: recipients },
        select: bundleFields
      });

      const base = { assignedByUserId: senderId, createdByUserId: senderId };
      const planRows = [];
      for (const entry of entries) {
        const date = scheduledAt(startDate, entry);
        if (entry.kind === "PLAN") {
          for (const userId of recipientIds) {
            planRows.push({ ...base, userId, planId: entry.workoutId, scheduledAt: date, note: entry.note });
          }
        } else {
          const { id, ...workout } = customById.get(entry.workoutId);
          for (const userId of recipientIds) {
            await customWorkoutRepository.create(userId, { ...workout, ...base, scheduledAt: date }, db);
          }
        }
      }
      if (planRows.length) await db.assignedWorkoutPlan.createMany({ data: planRows });
      return record;
    }, { timeout: 30000 });
  } catch (error) {
    if (error.code === "P2002") {
      const existing = await readRetry();
      if (existing) return existing;
    }
    throw error;
  }

  await Promise.all(recipientIds.map((userId) =>
    notificationService.notify(userId, "WORKOUT_ASSIGNED", "New workout bundle", `You were assigned "${title}".`)
      .catch((error) => logger.warn("Workout bundle notification failed", { bundleId: bundle.id, error: error.message }))
  ));
  return bundle;
}

module.exports = { list, assign };
