const appointmentRepository = require("../repositories/appointment.repository");
const coachRepository = require("../repositories/coach.repository");
const userRepository = require("../repositories/user.repository");
const ApiError = require("../utils/ApiError");
const logger = require("../config/logger");
const activityFeed = require("./activityFeed.service");
const meetingService = require("./meeting.service");
const membershipService = require("./membership.service");
const chatService = require("./chat.service");
const chatRepository = require("../repositories/chat.repository");
const notificationService = require("./notification.service");
const { parsePagination, buildMeta } = require("../utils/pagination");
const prisma = require("../database/prismaClient");
const commerce = require("./commerceCatalog.service");
const consultation = require("./consultation.service");

// Coach availability ("09:00"-"17:00") is entered assuming IST, so it must be
// read back in IST too — using the server's local timezone (Date#getHours /
// Date#getDay) works only by coincidence on a machine already set to IST and
// silently breaks once deployed to a host running in UTC (e.g. Render).
const IST_TIME_ZONE = "Asia/Kolkata";

function getIstParts(date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: IST_TIME_ZONE,
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  const hour = get("hour") === "24" ? "00" : get("hour");
  return { dayOfWeek: get("weekday").toUpperCase(), hhmm: `${hour}:${get("minute")}` };
}

function toHHMM(date) {
  return getIstParts(date).hhmm;
}

function formatIst(date) {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: IST_TIME_ZONE,
    dateStyle: "medium",
    timeStyle: "short"
  }).format(new Date(date));
}

// `checkAvailability` is skipped when a coach schedules a session themselves:
// their weekly slots describe when clients may book, not when the coach may work.
async function assertNoConflict(coachId, scheduledAt, durationMinutes, excludeAppointmentId, { checkAvailability = true, db = prisma } = {}) {
  const startsAt = new Date(scheduledAt);
  const endsAt = new Date(startsAt.getTime() + durationMinutes * 60000);

  if (checkAvailability) {
    // Availability check: coach must have an active slot covering this window.
    const dayOfWeek = getIstParts(startsAt).dayOfWeek;
    const slots = await coachRepository.listAvailability(coachId, db);
    const withinAvailability = slots.some(
      (s) =>
        s.isActive &&
        s.dayOfWeek === dayOfWeek &&
        s.startTime <= toHHMM(startsAt) &&
        s.endTime >= toHHMM(endsAt)
    );
    if (!withinAvailability) {
      throw ApiError.badRequest("Requested time is outside the coach's availability");
    }
  }

  // Double-booking check: any existing PENDING/CONFIRMED appointment overlapping this window.
  const candidates = await appointmentRepository.overlappingForCoach(coachId, startsAt, endsAt, db);
  const conflict = candidates.some((c) => {
    if (excludeAppointmentId && c.id === excludeAppointmentId) return false;
    const cStart = new Date(c.scheduledAt);
    const cEnd = new Date(cStart.getTime() + c.durationMinutes * 60000);
    return cStart < endsAt && cEnd > startsAt;
  });
  if (conflict) {
    throw ApiError.conflict("This coach already has an appointment during that time slot");
  }
}

async function create(userId, {
  coachId, title, scheduledAt, durationMinutes = 60, notes, bookingKind = "STANDARD", consultationToken, consultationPhone
}, { onChatMessage } = {}) {
  const startsAt = new Date(scheduledAt);
  if (!Number.isFinite(startsAt.getTime()) || startsAt <= new Date()) throw ApiError.badRequest("Choose a future time.");
  const sessionLength = bookingKind === "CONSULTATION" ? 30 : durationMinutes;
  if (bookingKind !== "CONSULTATION" && ![45, 60].includes(sessionLength)) throw ApiError.badRequest("Choose a 45- or 60-minute coaching session");
  const result = await prisma.$transaction(async (db) => {
    await db.$queryRaw`SELECT id FROM public.users WHERE id = ${userId} FOR UPDATE`;
    await db.$queryRaw`SELECT id FROM public.coaches WHERE id = ${coachId} FOR UPDATE`;
    const [user, coach] = await Promise.all([
      db.user.findUnique({ where: { id: userId } }),
      db.coach.findUnique({ where: { id: coachId }, include: { user: { select: { fullName: true, isActive: true } } } })
    ]);
    if (!coach?.user.isActive) throw ApiError.notFound("Coach not found");
    if (!user?.isActive) throw ApiError.notFound("Client not found");
    const consultationPhoneData = bookingKind === "CONSULTATION"
      ? consultation.bookingPhone(user, { consultationToken, consultationPhone })
      : null;
    const phoneHash = consultationPhoneData?.phoneHash;
    if (user.role === "USER" && user.assignedCoachId && user.assignedCoachId !== coachId) {
      throw ApiError.forbidden("You can only book sessions with your assigned coach. Report a problem to request a change.");
    }
    if (!phoneHash && (user.role === "USER" || bookingKind === "SESSION_CREDIT")) {
      await commerce.requireActiveMembership(userId, db, bookingKind === "STANDARD");
    }
    await assertNoConflict(coachId, startsAt, sessionLength, undefined, { db });
    const credit = bookingKind === "SESSION_CREDIT"
      ? await db.sessionCredit.findFirst({ where: commerce.activeCredit(userId), orderBy: { createdAt: "asc" } })
      : null;
    if (bookingKind === "SESSION_CREDIT" && !credit) throw ApiError.conflict("No extra session credits are available.");
    const membershipId = bookingKind === "STANDARD" && user.role === "USER"
      ? await membershipService.takeSession(userId, startsAt, db)
      : null;
    const appointment = await appointmentRepository.create({
      userId, coachId, title: phoneHash ? "Free consultation" : title, scheduledAt: startsAt,
      durationMinutes: sessionLength, notes, bookingKind, membershipId
    }, db);
    if (phoneHash) {
      const claim = await db.consultationClaim.createMany({
        data: { phoneHash, appointmentId: appointment.id }, skipDuplicates: true
      });
      if (claim.count !== 1) throw ApiError.conflict("This phone number has already used its free consultation.");
    }
    if (credit) await db.sessionCredit.update({ where: { id: credit.id }, data: { appointmentId: appointment.id, usedAt: new Date() } });
    const assignedCoachId = user.role === "USER" && !user.assignedCoachId ? coachId : undefined;
    if (assignedCoachId || consultationPhoneData?.phoneToSave) {
      try {
        await db.user.update({
          where: { id: userId }, data: { assignedCoachId, phone: consultationPhoneData?.phoneToSave }
        });
      } catch (error) {
        if (consultationPhoneData?.phoneToSave && error.code === "P2002") {
          throw ApiError.conflict("This phone number is already attached to a FitNerve account.");
        }
        throw error;
      }
    }
    return { appointment, coach, user };
  });
  const { appointment, coach, user } = result;

  // Tell the coach when a client books so the Appointments badge reflects
  // new sessions as well as later schedule changes.
  if (coach.userId) {
    notificationService.notify(
      coach.userId,
      "APPOINTMENT_CHANGED",
      "New session booked",
      `${user?.fullName || "A client"} booked "${appointment.title}" for ${formatIst(appointment.scheduledAt)}.`,
      { data: { appointmentId: appointment.id, status: "BOOKED" } }
    ).catch((err) => logger.warn(`[appointments] coach booking notice failed: ${err.message}`));
  }

  // Also notify the booking client with confirmation push notification
  notificationService.notify(
    userId,
    "APPOINTMENT_CHANGED",
    "Session booked",
    `Your session "${appointment.title}" with ${coach.user?.fullName || "your coach"} on ${formatIst(appointment.scheduledAt)} has been booked.`,
    { data: { appointmentId: appointment.id, status: "BOOKED" } }
  ).catch((err) => logger.warn(`[appointments] client booking notice failed: ${err.message}`));

  // Generate a unique Meet link as part of the booking response when the
  // platform Google account is connected. If Google is unavailable, keep the
  // booking successful; the coach/admin can retry later, and confirmation
  // also makes another best-effort attempt.
  const appointmentWithMeeting = await autoGenerateMeeting(appointment);

  await activityFeed.record(
    userId,
    "APPOINTMENT_BOOKED",
    `Booked ${appointment.title} with ${coach.user?.fullName || "coach"}`
  ).catch((error) => logger.warn(`[appointments] activity entry failed: ${error.message}`));

  // The coach's custom "thanks for booking" note lands in the client's Chats.
  // Best-effort: a chat hiccup must never make a successful booking look failed.
  try {
    const sent = await chatService.sendBookingMessage(userId, coachId);
    if (sent && onChatMessage) onChatMessage(userId, sent.message);
  } catch (err) {
    logger.warn(`[chat] booking message failed: ${err.message}`);
  }

  return appointmentWithMeeting;
}

async function list(userId, query) {
  const { page, limit, skip } = parsePagination(query);
  const [items, total] = await Promise.all([
    appointmentRepository.listForUser(userId, { skip, take: limit, status: query.status }),
    appointmentRepository.countForUser(userId, query.status)
  ]);
  return { items, meta: buildMeta(page, limit, total) };
}

async function getById(userId, id, userRole) {
  const appointment = await appointmentRepository.findById(id);
  if (!appointment) throw ApiError.notFound("Appointment not found");
  if (appointment.userId !== userId && userRole !== "ADMIN" && !(await isCoachCurrentlyAssigned(userId, userRole, appointment))) {
    throw ApiError.forbidden("Not your appointment");
  }
  return appointment;
}

// ── Meeting links ─────────────────────────────────────────

async function notifyMeetingLink(appointment) {
  await notificationService.notify(
    appointment.userId,
    "APPOINTMENT_REMINDER",
    "Meeting link ready",
    `Your join link for "${appointment.title}" on ${formatIst(appointment.scheduledAt)} is ready.`,
    { data: { appointmentId: appointment.id } }
  );
}

async function scheduleAppointmentReminder(appointment) {
  if (appointment.status !== "CONFIRMED") return;
  const scheduledAt = new Date(appointment.scheduledAt);
  if (scheduledAt <= new Date()) return;

  const delay = scheduledAt.getTime() - 60 * 60 * 1000 - Date.now();
  const { enqueueAppointmentReminder } = require("../queues/booking.queue");
  await enqueueAppointmentReminder(appointment.id, scheduledAt, delay);
}

/** Best-effort Meet link for a newly booked or confirmed session; never blocks booking/confirmation. */
async function autoGenerateMeeting(appointment) {
  if (appointment.meetingLink || !(await meetingService.isConnected())) return appointment;
  try {
    const meeting = await meetingService.createMeetLink(appointment);
    const updated = await appointmentRepository.updateMeeting(appointment.id, { ...meeting, meetingProvider: "GOOGLE_MEET" });
    await notifyMeetingLink(updated);
    return updated;
  } catch (err) {
    logger.warn(`[meet] Auto-generate for appointment ${appointment.id} failed: ${err.message}`);
    return appointment;
  }
}

/** A coach may manage a session only while the client is actively assigned to that coach. */
async function isCoachCurrentlyAssigned(userId, userRole, appointment) {
  if (userRole !== "COACH") return false;
  const coach = await coachRepository.findByUserId(userId);
  if (!coach || appointment.coachId !== coach.id) return false;
  const client = await userRepository.findById(appointment.userId);
  return Boolean(client?.isActive && client.assignedCoachId === coach.id);
}

async function loadForMeetingChange(userId, userRole, id) {
  const appointment = await appointmentRepository.findById(id);
  if (!appointment) throw ApiError.notFound("Appointment not found");
  if (userRole !== "ADMIN" && !(await isCoachCurrentlyAssigned(userId, userRole, appointment))) {
    throw ApiError.forbidden("Only the session's coach or an admin can manage its meeting link");
  }
  if (appointment.status === "CANCELLED" || appointment.status === "COMPLETED") {
    throw ApiError.badRequest("This session is closed, so its meeting link can't be changed");
  }
  return appointment;
}

/** Sets (or clears, with null) a pasted meeting link. Replaces any generated meeting. */
async function setMeetingLink(userId, userRole, id, meetingLink) {
  const appointment = await loadForMeetingChange(userId, userRole, id);
  if (appointment.meetingEventId) await meetingService.cancelMeeting(appointment.meetingEventId);

  const updated = await appointmentRepository.updateMeeting(
    id,
    meetingLink
      ? { meetingLink, meetingProvider: "MANUAL", meetingEventId: null }
      : { meetingLink: null, meetingProvider: null, meetingEventId: null }
  );
  if (meetingLink && meetingLink !== appointment.meetingLink) await notifyMeetingLink(updated);
  return updated;
}

/** Creates a fresh, unique Google Meet link through the platform account. */
async function generateMeetingLink(userId, userRole, id) {
  const appointment = await loadForMeetingChange(userId, userRole, id);
  const meeting = await meetingService.createMeetLink(appointment);
  if (appointment.meetingEventId) await meetingService.cancelMeeting(appointment.meetingEventId);

  const updated = await appointmentRepository.updateMeeting(id, { ...meeting, meetingProvider: "GOOGLE_MEET" });
  await notifyMeetingLink(updated);
  return updated;
}

// ── Status, schedule, details ─────────────────────────────

async function updateStatus(userId, userRole, id, status) {
  const appointment = await appointmentRepository.findById(id);
  if (!appointment) throw ApiError.notFound("Appointment not found");

  const isOwner = appointment.userId === userId;
  const isCoachOnAppointment = await isCoachCurrentlyAssigned(userId, userRole, appointment);
  if (!isOwner && !isCoachOnAppointment && userRole !== "ADMIN") {
    throw ApiError.forbidden("You cannot modify this appointment");
  }

  // Users may only cancel their own appointment; coaches/admins can confirm/complete/cancel.
  if (isOwner && !isCoachOnAppointment && userRole !== "ADMIN" && status !== "CANCELLED") {
    throw ApiError.forbidden("You can only cancel your own appointment");
  }

  // Otherwise a client could attend a paid session and then cancel it to get it back.
  const isPaidSession = appointment.membershipId || appointment.bookingKind === "SESSION_CREDIT";
  if (status === "CANCELLED" && isOwner && userRole === "USER" && isPaidSession && appointment.scheduledAt <= new Date()) {
    throw ApiError.badRequest("This session has already started, so it can't be cancelled. Ask your coach if it didn't take place.");
  }

  const wasAlreadyCancelled = appointment.status === "CANCELLED";
  let updated = await appointmentRepository.updateStatus(id, status);

  if (status === "CONFIRMED") {
    await scheduleAppointmentReminder(updated).catch((err) =>
      logger.warn(`[appointments] BullMQ reminder scheduling failed: ${err.message}`)
    );
    updated = await autoGenerateMeeting(updated);
    const coachName = appointment.coach?.user?.fullName || "your coach";
    await notificationService
      .notify(
        appointment.userId,
        "APPOINTMENT_CHANGED",
        "Session confirmed",
        `Your session "${appointment.title}" with ${coachName} on ${formatIst(appointment.scheduledAt)} has been confirmed.${updated.meetingLink ? " Your meeting link is ready in Appointments." : ""}`,
        { data: { appointmentId: appointment.id, status: "CONFIRMED" } }
      )
      .catch((err) => logger.warn(`[appointments] confirmation notice failed: ${err.message}`));
  } else if (status === "CANCELLED" && (appointment.meetingEventId || appointment.meetingLink)) {
    await meetingService.cancelMeeting(appointment.meetingEventId);
    updated = await appointmentRepository.updateMeeting(id, { meetingLink: null, meetingProvider: null, meetingEventId: null });
  }

  if (status === "CANCELLED" && !wasAlreadyCancelled) {
    const when = formatIst(appointment.scheduledAt);
    const cancelledBy = userRole === "ADMIN"
      ? "an administrator"
      : isOwner ? (appointment.user?.fullName || "your client") : (appointment.coach?.user?.fullName || "your coach");
    const recipients = userRole === "ADMIN"
      ? [appointment.userId, appointment.coach?.userId].filter(Boolean)
      : [isOwner ? appointment.coach?.userId : appointment.userId].filter(Boolean);
    await Promise.all(recipients.map((recipientId) => notificationService.notify(
      recipientId,
      "APPOINTMENT_CHANGED",
      "Session cancelled",
      `Your session "${appointment.title}" on ${when} was cancelled by ${cancelledBy}.`,
      { data: { appointmentId: appointment.id, status: "CANCELLED" } }
    ).catch((err) => logger.warn(`[appointments] cancellation notice failed: ${err.message}`))));
  }

  return updated;
}

async function reschedule(userId, userRole, id, { scheduledAt, durationMinutes }) {
  const appointment = await appointmentRepository.findById(id);
  if (!appointment) throw ApiError.notFound("Appointment not found");

  const isOwner = appointment.userId === userId;
  const isCoachOnAppointment = await isCoachCurrentlyAssigned(userId, userRole, appointment);
  if (!isOwner && !isCoachOnAppointment && userRole !== "ADMIN") {
    throw ApiError.forbidden("You cannot modify this appointment");
  }
  if (appointment.status === "CANCELLED" || appointment.status === "COMPLETED") {
    throw ApiError.badRequest("Cannot reschedule a cancelled or completed appointment");
  }
  const requestedDuration = appointment.bookingKind === "CONSULTATION" ? 30 : durationMinutes ?? appointment.durationMinutes;
  if (appointment.bookingKind !== "CONSULTATION" && isOwner && !isCoachOnAppointment && userRole !== "ADMIN" && ![45, 60].includes(requestedDuration)) {
    throw ApiError.badRequest("Choose a 45- or 60-minute coaching session");
  }

  const moved = new Date(scheduledAt).getTime() !== new Date(appointment.scheduledAt).getTime();
  const updated = await prisma.$transaction(async (db) => {
    await db.$queryRaw`SELECT id FROM public.coaches WHERE id = ${appointment.coachId} FOR UPDATE`;
    await db.$queryRaw`SELECT id FROM public.appointments WHERE id = ${id} FOR UPDATE`;
    const current = await db.appointment.findUniqueOrThrow({ where: { id } });
    if (["CANCELLED", "COMPLETED"].includes(current.status)) {
      throw ApiError.badRequest("Cannot reschedule a cancelled or completed appointment");
    }
    if (isOwner && userRole === "USER" && current.membershipId) {
      const plan = await db.membership.findUnique({ where: { id: current.membershipId } });
      if (plan && plan.endsAt <= new Date(scheduledAt)) throw ApiError.badRequest("Your plan ends before this date. Choose an earlier time.");
    }
    // Coaches and admins can move bookings outside client-facing availability.
    await assertNoConflict(appointment.coachId, scheduledAt, requestedDuration, id, {
      checkAvailability: isOwner && !isCoachOnAppointment && userRole !== "ADMIN", db
    });
    return appointmentRepository.updateSchedule(id, {
      scheduledAt: new Date(scheduledAt), durationMinutes: requestedDuration, resetReminder: moved
    }, db);
  });
  await meetingService.rescheduleMeeting(updated);
  if (updated.status === "CONFIRMED" && moved) {
    await scheduleAppointmentReminder(updated).catch((err) =>
      logger.warn(`[appointments] BullMQ reminder scheduling failed after reschedule: ${err.message}`)
    );
  }

  // Tell everyone on the session except whoever changed it, saying what actually changed.
  // Best-effort: a notification failure never undoes the change.
  const resized = updated.durationMinutes !== appointment.durationMinutes;
  const recipients = moved || resized ? [updated.userId, updated.coach?.userId].filter((recipient) => recipient && recipient !== userId) : [];
  for (const recipient of recipients) {
    const otherParticipantName = recipient === updated.userId
      ? updated.coach?.user?.fullName || "your coach"
      : updated.user?.fullName || "your client";
    await notificationService
      .notify(
        recipient,
        "APPOINTMENT_CHANGED",
        moved ? "Session rescheduled" : "Session updated",
        moved
          ? `Session with ${otherParticipantName} ("${updated.title}") moved from ${formatIst(appointment.scheduledAt)} to ${formatIst(updated.scheduledAt)}${resized ? ` and now runs ${updated.durationMinutes} minutes` : ""}.`
          : `Session with ${otherParticipantName} ("${updated.title}") on ${formatIst(updated.scheduledAt)} changed from ${appointment.durationMinutes} to ${updated.durationMinutes} minutes.`,
        { data: { appointmentId: updated.id, previousScheduledAt: appointment.scheduledAt.toISOString(), scheduledAt: updated.scheduledAt.toISOString(), previousDurationMinutes: appointment.durationMinutes, durationMinutes: updated.durationMinutes } }
      )
      .catch((err) => logger.warn(`[appointments] reschedule notice failed: ${err.message}`));
  }
  return updated;
}

async function updateDetails(userId, userRole, id, { title, notes }) {
  const appointment = await appointmentRepository.findById(id);
  if (!appointment) throw ApiError.notFound("Appointment not found");

  const isOwner = appointment.userId === userId;
  const isCoachOnAppointment = await isCoachCurrentlyAssigned(userId, userRole, appointment);
  if (!isOwner && !isCoachOnAppointment && userRole !== "ADMIN") {
    throw ApiError.forbidden("You cannot modify this appointment");
  }

  return appointmentRepository.updateDetails(id, { title, notes });
}

async function remove(userId, userRole, id) {
  const appointment = await appointmentRepository.findById(id);
  if (!appointment) throw ApiError.notFound("Appointment not found");

  const isOwner = appointment.userId === userId;
  const isCoachOnAppointment = await isCoachCurrentlyAssigned(userId, userRole, appointment);
  if (!isOwner && !isCoachOnAppointment && userRole !== "ADMIN") {
    throw ApiError.forbidden("You cannot delete this appointment");
  }
  const isResolved = appointment.status === "CANCELLED" || appointment.status === "COMPLETED";
  const isPast = new Date(appointment.scheduledAt).getTime() < Date.now();
  if (!isResolved && !isPast) {
    throw ApiError.badRequest("Only cancelled, completed, or past appointments can be deleted");
  }

  await meetingService.cancelMeeting(appointment.meetingEventId);
  await appointmentRepository.remove(id);
}

/**
 * A user's coach was swapped or removed: cancel their upcoming sessions with the old
 * coach (clearing any meeting link) and tell both people. Past/completed sessions stay
 * as history. Their chat with that coach drops out of the Chats tab on its own, because
 * chats are listed only for coaches the user is assigned to or has an active session with.
 */
async function releaseUpcomingSessions(userId, coachId, reason = "your coach was changed") {
  // Close chat access first so the old coach is blocked even if later calendar
  // or notification cleanup encounters an external service failure.
  await chatRepository.closeRoomForUser(userId, coachId);
  const upcoming = await appointmentRepository.upcomingForUserWithCoach(userId, coachId);
  for (const appt of upcoming) {
    await appointmentRepository.updateStatus(appt.id, "CANCELLED");
    if (appt.meetingEventId) await meetingService.cancelMeeting(appt.meetingEventId);
    if (appt.meetingLink || appt.meetingEventId) {
      await appointmentRepository.updateMeeting(appt.id, { meetingLink: null, meetingProvider: null, meetingEventId: null });
    }
    const when = formatIst(appt.scheduledAt);
    await notificationService
      .notify(userId, "SYSTEM", "Session cancelled", `Your session "${appt.title}" on ${when} with ${appt.coach?.user?.fullName || "your coach"} was cancelled because ${reason}.`, {
        data: { appointmentId: appt.id }
      })
      .catch((err) => logger.warn(`[appointments] notify user failed: ${err.message}`));
    if (appt.coach?.userId) {
      await notificationService
        .notify(appt.coach.userId, "SYSTEM", "Session cancelled", `"${appt.title}" on ${when} with ${appt.user?.fullName || "a client"} was cancelled because the client was reassigned.`, {
          data: { appointmentId: appt.id }
        })
        .catch((err) => logger.warn(`[appointments] notify coach failed: ${err.message}`));
    }
  }
  // Take the chat with that coach off the user's list (history is kept for if they return).
  return upcoming.length;
}

// ── Coach-scheduled sessions ──────────────────────────────

/** The clients a coach can schedule sessions with: the same rule `scheduleSessions` enforces. */
async function schedulableClients(coachUserId) {
  const coach = await coachRepository.findByUserId(coachUserId);
  if (!coach) throw ApiError.forbidden("Coach profile not found for this account");

  const ids = await userRepository.listClientIdsOfCoach(coach.id);
  const users = ids.length ? await userRepository.listClientsLiteByIds(ids) : [];
  return {
    clients: users.map(({ assignedCoachId, ...user }) => ({ ...user, assigned: assignedCoachId === coach.id })),
    // The head coach can also schedule with any other client, found through the client search.
    canScheduleAnyone: false
  };
}

/**
 * Lets a coach put one session — or a weekly series of up to 12 — on a
 * client's calendar. Sessions are created CONFIRMED. Each one gets its own
 * Google Meet link when the platform account is connected, unless the coach
 * supplies a link of their own. Slots that clash with existing bookings are
 * skipped and reported back rather than failing the whole series.
 */
async function scheduleSessions(coachUserId, { userId, coachId, title, scheduledAt, durationMinutes = 45, notes, repeatWeeks = 0, meetingLink }) {
  const caller = await coachRepository.findByUserId(coachUserId);
  if (!caller) throw ApiError.forbidden("Coach profile not found for this account");

  if (coachId && coachId !== caller.id) throw ApiError.forbidden("You can only schedule sessions as yourself");
  const coach = caller;

  const client = await userRepository.findById(userId);
  if (!client || client.role !== "USER") throw ApiError.notFound("Client not found");

  // Coaches can schedule only for active clients currently assigned to them.
  if (client.assignedCoachId !== coach.id || !client.isActive) {
    throw ApiError.forbidden("You can only schedule sessions with your own clients");
  }

  const generateMeet = !meetingLink && (await meetingService.isConnected());
  const created = [];
  const skipped = [];

  for (let week = 0; week <= repeatWeeks; week += 1) {
    const when = new Date(new Date(scheduledAt).getTime() + week * 7 * 24 * 60 * 60 * 1000);
    if (when.getTime() < Date.now()) {
      skipped.push({ scheduledAt: when, reason: "That time has already passed" });
      continue;
    }

    try {
      let appointment = await prisma.$transaction(async (db) => {
        await db.$queryRaw`SELECT id FROM public.coaches WHERE id = ${coach.id} FOR UPDATE`;
        await assertNoConflict(coach.id, when, durationMinutes, undefined, { checkAvailability: false, db });
        const membershipId = await membershipService.takeSession(userId, when, db);
        return appointmentRepository.create({
          userId, coachId: coach.id, title, scheduledAt: when, durationMinutes, notes, status: "CONFIRMED", membershipId,
          ...(meetingLink ? { meetingLink, meetingProvider: "MANUAL" } : {})
        }, db);
      });

      if (generateMeet) {
        try {
          const meeting = await meetingService.createMeetLink(appointment);
          appointment = await appointmentRepository.updateMeeting(appointment.id, { ...meeting, meetingProvider: "GOOGLE_MEET" });
        } catch (err) {
          logger.warn(`[meet] Link for scheduled session ${appointment.id} failed: ${err.message}`);
        }
      }
      created.push(appointment);
    } catch (err) {
      skipped.push({ scheduledAt: when, reason: err.message });
    }
  }

  if (created.length) {
    await notificationService.notify(
      userId,
      "APPOINTMENT_REMINDER",
      created.length > 1 ? `${created.length} sessions scheduled` : "Session scheduled",
      `${coach.user?.fullName || "Your coach"} scheduled "${title}" starting ${formatIst(created[0].scheduledAt)}.`,
      { data: { appointmentId: created[0].id } }
    );
    await activityFeed.record(userId, "APPOINTMENT_BOOKED", `${coach.user?.fullName || "Your coach"} scheduled ${title}`);
  }

  return { created, skipped };
}

module.exports = {
  create,
  list,
  getById,
  updateStatus,
  reschedule,
  updateDetails,
  remove,
  setMeetingLink,
  generateMeetingLink,
  schedulableClients,
  scheduleSessions,
  releaseUpcomingSessions
};
