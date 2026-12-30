const { randomBytes } = require("node:crypto");
const prisma = require("../database/prismaClient");
const googleOAuthService = require("./googleOAuth.service");
const meetingService = require("./meeting.service");
const notificationService = require("./notification.service");
const razorpay = require("./razorpay.service");
const workoutImageService = require("./workoutImage.service");
const { comparePassword } = require("../utils/password");
const { deleteFile } = require("../utils/storage");
const { sendEmail } = require("../utils/email");
const ApiError = require("../utils/ApiError");
const logger = require("../config/logger");

// Everything a client account owns, in an order the foreign keys allow.
// Withdrawals must go before the consent records they point to (ON DELETE RESTRICT).
const PERSONAL_DATA = [
  ["privacyConsentWithdrawal", "userId"],
  ["privacyConsentRecord", "userId"],
  ["privacyNoticeAcknowledgement", "userId"],
  ["privacyRequest", "userId"],
  ["privacyGrievance", "userId"],
  ["privacyNominee", "userId"],
  ["googleCalendarConnection", "userId"],
  ["deviceToken", "userId"],
  ["refreshToken", "userId"],
  ["otpCode", "userId"],
  ["notification", "userId"],
  ["notificationPreference", "userId"],
  ["chatMessage", "senderId"],
  ["chatRoom", "userId"],
  ["appointment", "userId"],
  ["favoriteCoach", "userId"],
  ["coachReport", "userId"],
  ["supportTicket", "userId"],
  ["customWorkoutCompletion", "userId"],
  ["customWorkout", "userId"],
  ["assignedWorkoutPlan", "userId"],
  ["assignedWorkoutPlan", "assignedByUserId"],
  ["workoutBundleAssignment", "senderId"],
  ["workoutCompletion", "userId"],
  ["scheduledWorkout", "userId"],
  ["contentPost", "authorId"],
  ["bmiLog", "userId"],
  ["calorieLog", "userId"],
  ["stepLog", "userId"],
  ["activityLog", "userId"],
  ["weightLog", "userId"],
  ["bodyMeasurement", "userId"],
  ["progressPhotoSetLock", "userId"],
  ["media", "userId"],
  ["userProfile", "userId"]
];

// Kept, without the person's details, when the account has any payment.
const FINANCIAL_RECORDS = ["Payment", "Membership", "SessionCredit"];

async function privateWorkoutImages(userId) {
  const workouts = await prisma.customWorkout.findMany({
    where: { userId },
    select: { imageUrl: true, exercises: { select: { imageUrl: true } } }
  });
  const urls = workouts.flatMap((workout) => [workout.imageUrl, ...workout.exercises.map((exercise) => exercise.imageUrl)]);
  return [...new Set(urls.filter(workoutImageService.isPrivateImage))];
}

/** Work outside the database. The account is already gone, so a failure here is logged, never thrown. */
async function bestEffort(label, work) {
  try {
    await work();
  } catch (error) {
    logger.warn(`[account-deletion] ${label} failed: ${error.message}`);
  }
}

async function removePrivateImage(imageUrl) {
  // A coach's bundle can give several clients the same picture.
  const [workouts, exercises] = await Promise.all([
    prisma.customWorkout.count({ where: { imageUrl } }),
    prisma.customWorkoutExercise.count({ where: { imageUrl } })
  ]);
  if (workouts + exercises === 0) await workoutImageService.removePrivateImage(imageUrl);
}

/**
 * Permanently deletes the signed-in client's own account.
 *
 * If the account ever started a payment, an anonymous, disabled user row stays
 * so the payment, membership and refund records remain valid. Otherwise the
 * user row is deleted too.
 */
async function deleteOwnAccount(userId, password) {
  if (typeof password !== "string" || !password) throw ApiError.badRequest("Enter your password to delete your account.");
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw ApiError.notFound("Account not found.");
  // Deleting a coach would also delete their clients' sessions and conversations.
  if (user.role !== "USER") {
    throw ApiError.forbidden("Coach and admin accounts are closed by the FitNerve team, so clients can be moved first. Please send a deletion request instead.");
  }
  // 400, not 401: the apps treat 401 as an expired session and sign the person out.
  if (!(await comparePassword(password, user.passwordHash))) throw ApiError.badRequest("That password is incorrect.");

  const [media, images, sessions, openPayments] = await Promise.all([
    prisma.media.findMany({ where: { userId }, select: { storageKey: true } }),
    privateWorkoutImages(userId),
    prisma.appointment.findMany({
      where: { userId, scheduledAt: { gt: new Date() }, status: { in: ["PENDING", "CONFIRMED"] } },
      select: { meetingEventId: true, coach: { select: { userId: true } } }
    }),
    prisma.payment.findMany({ where: { userId, status: "PENDING", providerLinkId: { not: null } }, select: { providerLinkId: true } })
  ]);

  // Revoking needs the stored Google token, so it happens before the rows go.
  await bestEffort("Google Calendar disconnect", () => googleOAuthService.disconnect(userId));

  const anonymized = await prisma.$transaction(async (db) => {
    // Same lock as checkout, so a payment can't be created or confirmed halfway through.
    await db.$queryRaw`SELECT id FROM public.users WHERE id = ${userId} FOR UPDATE`;
    for (const [model, field] of PERSONAL_DATA) await db[model].deleteMany({ where: { [field]: userId } });
    await db.privacyAuditLog.updateMany({ where: { userId }, data: { userId: null, ipAddress: null } });

    const hasPayments = (await db.payment.count({ where: { userId } })) > 0;
    if (hasPayments) {
      await db.user.update({
        where: { id: userId },
        data: {
          email: `deleted-${userId}@deleted.invalid`,
          username: `deleted-${userId}`,
          fullName: "Deleted user",
          phone: null,
          passwordHash: `deleted:${randomBytes(32).toString("hex")}`,
          isActive: false,
          isEmailVerified: false,
          lastLoginAt: null,
          assignedCoachId: null
        }
      });
    } else {
      await db.user.delete({ where: { id: userId } });
    }
    await db.privacyAuditLog.create({
      data: { action: "ACCOUNT_DELETED_BY_USER", subjectType: "user", subjectId: userId, metadata: { paymentRecordsKept: hasPayments } }
    });
    return hasPayments;
  }, { timeout: 30000 });

  const coachUserIds = [...new Set(sessions.map((session) => session.coach.userId))];
  await Promise.all([
    ...media.map(({ storageKey }) => bestEffort("file removal", () => deleteFile(storageKey))),
    ...images.map((imageUrl) => bestEffort("workout image removal", () => removePrivateImage(imageUrl))),
    ...sessions.filter((session) => session.meetingEventId)
      .map((session) => bestEffort("meeting cancellation", () => meetingService.cancelMeeting(session.meetingEventId))),
    ...openPayments.map(({ providerLinkId }) => bestEffort("payment link cancellation", () => razorpay.cancelLink(providerLinkId))),
    ...coachUserIds.map((coachUserId) => bestEffort("coach notification", () => notificationService.notify(
      coachUserId, "APPOINTMENT_CHANGED", "Session cancelled",
      "A client deleted their account, so their upcoming sessions with you were removed."
    ))),
    bestEffort("confirmation email", () => sendEmail({
      to: user.email,
      subject: "Your FitNerve account was deleted",
      html: `<div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
        <h2>Your account was deleted</h2>
        <p>Your FitNerve account and personal data have been deleted.${anonymized ? " We kept your payment records, without your name or contact details." : ""}</p>
        <p style="color: #64748B; font-size: 13px;">If you didn't do this, reply to this email.</p>
      </div>`
    }))
  ]);
  logger.info(`[account-deletion] User ${userId} deleted their account`);
}

module.exports = { deleteOwnAccount, PERSONAL_DATA, FINANCIAL_RECORDS };
