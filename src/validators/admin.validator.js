const { z } = require("zod");
const { usernameSchema } = require("./user.validator");

const idParam = { params: z.object({ id: z.string().uuid() }) };

const listUsers = {
  query: z.object({
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(100).optional().default(20),
    search: z.string().trim().max(150).optional(),
    role: z.enum(["USER", "COACH", "ADMIN"]).optional(),
    isActive: z.coerce.boolean().optional(),
    sortBy: z.enum(["createdAt", "fullName", "username", "lastLoginAt"]).optional().default("createdAt"),
    sortOrder: z.enum(["asc", "desc"]).optional().default("desc")
  })
};

const updateUser = {
  params: idParam.params,
  body: z.object({
    fullName: z.string().trim().min(2).max(120).optional(),
    email: z.string().email().optional(),
    username: usernameSchema.optional(),
    phone: z.string().trim().min(7).max(20).optional()
  })
};

const createUser = {
  body: z.object({
    fullName: z.string().trim().min(2).max(100),
    email: z.string().trim().toLowerCase().email(),
    phone: z.string().trim().min(7).max(20).optional(),
    role: z.enum(["USER", "COACH"]).optional().default("USER"),
    password: z.string().min(8).max(128).optional() // omit to auto-generate
  })
};

const changeRole = {
  params: idParam.params,
  body: z.object({ role: z.enum(["USER", "COACH", "ADMIN"]) })
};

const assignCoach = {
  params: idParam.params,
  body: z.object({ coachId: z.string().uuid().nullable() }) // null = unassign
};

const resetPassword = {
  params: idParam.params,
  body: z.object({
    newPassword: z.string().min(8).max(128).optional() // omit to auto-generate
  })
};

const listCoachesAdmin = {
  query: z.object({
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(100).optional().default(20),
    search: z.string().trim().max(150).optional(),
    sortBy: z.enum(["createdAt", "experienceYears"]).optional().default("createdAt"),
    sortOrder: z.enum(["asc", "desc"]).optional().default("desc")
  })
};

const createCoach = {
  body: z
    .object({
      userId: z.string().uuid().optional(),
      fullName: z.string().trim().min(2).max(100).optional(),
      email: z.string().trim().toLowerCase().email().optional(),
      password: z.string().min(6).max(128).optional(),
      phone: z.string().trim().min(7).max(20).optional().nullable(),
      bio: z.string().trim().max(2000).optional(),
      specialties: z
        .union([
          z.array(z.string().trim().min(1)),
          z.string().transform((val) => val.split(",").map((s) => s.trim()).filter(Boolean))
        ])
        .optional(),
      experienceYears: z.coerce.number().int().min(0).max(60).optional(),
      isAcceptingClients: z.boolean().optional()
    })
    .refine((data) => data.userId || (data.fullName && data.email), {
      message: "Either userId or (fullName and email) must be provided"
    })
};

const updateCoach = {
  params: idParam.params,
  body: z.object({
    bio: z.string().trim().max(2000).optional(),
    specialties: z
      .union([
        z.array(z.string().trim().min(1)),
        z.string().transform((val) => val.split(",").map((s) => s.trim()).filter(Boolean))
      ])
      .optional(),
    experienceYears: z.coerce.number().int().min(0).max(60).optional(),
    isAcceptingClients: z.boolean().optional()
  })
};

const updateCoachCredentials = {
  params: idParam.params,
  body: z.object({
    email: z.string().trim().toLowerCase().email().optional(),
    password: z.string().min(6).max(128).optional(),
    fullName: z.string().trim().min(2).max(100).optional(),
    phone: z.string().trim().min(7).max(20).optional().nullable()
  })
};

const listAuditLogs = {
  query: z.object({
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(100).optional().default(20),
    targetType: z.enum(["USER", "COACH"]).optional(),
    targetId: z.string().uuid().optional()
  })
};

const listPayments = {
  query: z.object({
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(100).optional().default(20),
    status: z.enum(["PENDING", "SUCCESS", "FAILED", "REFUNDED"]).optional(),
    purpose: z.enum(["COACH_SESSION", "SUBSCRIPTION", "SESSION_PACK", "CUSTOM_WORKOUT_PLAN", "OTHER"]).optional()
  })
};

const broadcastAnnouncement = {
  body: z.object({
    title: z.string().trim().min(2).max(150),
    body: z.string().trim().min(2).max(1000),
    role: z.enum(["USER", "COACH"]).optional()
  })
};

const sendCustomNotification = {
  body: z.object({
    target: z.enum(["ALL", "USERS", "COACHES", "SPECIFIC"]).optional().default("ALL"),
    userId: z.string().uuid().optional(),
    userEmail: z.string().trim().email().optional(),
    title: z.string().trim().min(1).max(150),
    body: z.string().trim().min(1).max(1000),
    type: z.enum([
      "ANNOUNCEMENT",
      "SYSTEM",
      "WORKOUT_REMINDER",
      "WORKOUT_ASSIGNED",
      "APPOINTMENT_REMINDER",
      "APPOINTMENT_CHANGED",
      "COACH_MESSAGE"
    ]).optional().default("ANNOUNCEMENT"),
    data: z.record(z.any()).optional().default({})
  })
};

module.exports = {
  idParam,
  listUsers,
  updateUser,
  createUser,
  changeRole,
  assignCoach,
  resetPassword,
  listCoachesAdmin,
  createCoach,
  updateCoach,
  updateCoachCredentials,
  listAuditLogs,
  listPayments,
  broadcastAnnouncement,
  sendCustomNotification
};
