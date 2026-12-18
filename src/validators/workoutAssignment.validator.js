const { z } = require("zod");
const { workoutImageUrl } = require("./workoutImage.validator");

const CATEGORY_KEYS = ["WEIGHT_LOSS", "MUSCLE_GAIN", "STRENGTH", "CARDIO", "YOGA", "GENERAL_FITNESS"];
const DIFFICULTIES = ["BEGINNER", "INTERMEDIATE", "ADVANCED"];

const idParam = { params: z.object({ id: z.string().uuid("Invalid assignment id") }) };

const userIdParam = { params: z.object({ userId: z.string().uuid("Invalid user id") }) };

const searchUsers = {
  query: z.object({ search: z.string().trim().min(1).max(120).optional() })
};

const assignWorkoutPlan = {
  params: userIdParam.params,
  body: z.object({
    planId: z.string().uuid("Invalid workout plan id"),
    note: z.string().trim().max(500).optional(),
    scheduledAt: z.string().datetime({ offset: true }).optional(),
    asCoachUserId: z.string().uuid("Invalid coach id").optional()
  })
};

const assignCustomWorkoutExercise = z.object({
  name: z.string().trim().min(1).max(120),
  muscleGroup: z.string().max(60).optional(),
  equipment: z.string().max(120).optional(),
  imageUrl: workoutImageUrl().nullable().optional(),
  videoUrl: z.string().url().max(2048).nullable().optional(),
  sets: z.number().int().positive().max(50).optional(),
  reps: z.number().int().positive().max(200).optional()
});

const assignCustomWorkout = {
  params: userIdParam.params,
  body: z.object({
    title: z.string().trim().min(2).max(120),
    description: z.string().max(1000).optional(),
    durationMinutes: z.number().int().positive().max(300).optional(),
    difficulty: z.enum(DIFFICULTIES),
    categoryKey: z.enum(CATEGORY_KEYS),
    accentColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Choose a valid accent color").optional(),
    imageUrl: workoutImageUrl().nullable().optional(),
    videoUrl: z.string().url().max(2048).optional(),
    isAvailable: z.boolean().optional(),
    scheduledAt: z.string().datetime({ offset: true }).nullable().optional(),
    scheduleType: z.enum(["ONCE", "DAILY", "WEEKLY"]).optional(),
    scheduleDays: z.array(z.enum(["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"])).max(7).optional(),
    exercises: z.array(assignCustomWorkoutExercise).max(50).optional(),
    asCoachUserId: z.string().uuid("Invalid coach id").optional()
  })
};

const updateCustomAssignment = {
  params: idParam.params,
  body: z
    .object({
      title: z.string().trim().min(2).max(120),
      description: z.string().max(1000).nullable(),
      durationMinutes: z.number().int().positive().max(300).nullable(),
      difficulty: z.enum(DIFFICULTIES),
      categoryKey: z.enum(CATEGORY_KEYS),
      accentColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
      imageUrl: workoutImageUrl().nullable(),
      videoUrl: z.string().url().max(2048).nullable(),
      isAvailable: z.boolean(),
      scheduledAt: z.string().datetime({ offset: true }).nullable(),
      scheduleType: z.enum(["ONCE", "DAILY", "WEEKLY"]),
      scheduleDays: z.array(z.enum(["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"])).max(7),
      // When present the exercise list is replaced wholesale.
      exercises: z.array(assignCustomWorkoutExercise).min(1).max(50)
    })
    .partial()
};

const copyCustomAssignment = {
  params: idParam.params,
  body: updateCustomAssignment.body.extend({
    userId: z.string().uuid("Invalid user id")
  })
};

const listMyAssignedWorkouts = {
  query: z.object({
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional()
  })
};

const bundleEntry = z.object({
  kind: z.enum(["PLAN", "CUSTOM"]),
  workoutId: z.string().uuid(),
  dayOffset: z.number().int().min(0).max(83),
  timezoneOffset: z.number().int().min(-840).max(720),
  note: z.string().trim().max(500).optional()
});

const assignBundle = {
  body: z.object({
    requestId: z.string().uuid(),
    title: z.string().trim().min(2).max(120),
    startDate: z.iso.date(),
    recipientIds: z.array(z.string().uuid()).min(1).max(20),
    entries: z.array(bundleEntry).min(1).max(84)
  }).superRefine(({ entries, recipientIds }, ctx) => {
    if (new Set(recipientIds).size !== recipientIds.length) {
      ctx.addIssue({ code: "custom", path: ["recipientIds"], message: "Choose each client once" });
    }
    const slots = entries.map(({ kind, workoutId, dayOffset }) => [kind, workoutId, dayOffset].join(":"));
    if (new Set(slots).size !== slots.length) {
      ctx.addIssue({ code: "custom", path: ["entries"], message: "The same workout appears twice on one day" });
    }
    if (entries.length * recipientIds.length > 300) {
      ctx.addIssue({ code: "custom", path: ["entries"], message: "Send at most 300 scheduled workouts at a time" });
    }
  })
};

const updateAssignedWorkoutPlan = {
  params: idParam.params,
  body: z.object({
    note: z.string().trim().max(500).nullable().optional(),
    scheduledAt: z.string().datetime({ offset: true }).nullable().optional()
  })
};

module.exports = {
  idParam,
  userIdParam,
  searchUsers,
  assignWorkoutPlan,
  assignCustomWorkout,
  updateCustomAssignment,
  copyCustomAssignment,
  listMyAssignedWorkouts,
  assignBundle,
  updateAssignedWorkoutPlan
};
