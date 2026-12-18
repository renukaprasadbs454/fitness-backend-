const { z } = require("zod");
const { workoutImageUrl } = require("./workoutImage.validator");
const libraryImageUrl = workoutImageUrl({ allowPrivate: false }).nullable().optional();

const CATEGORY_KEYS = ["WEIGHT_LOSS", "MUSCLE_GAIN", "STRENGTH", "CARDIO", "YOGA", "GENERAL_FITNESS"];
const DIFFICULTIES = ["BEGINNER", "INTERMEDIATE", "ADVANCED"];

const idParam = { params: z.object({ id: z.string().uuid() }) };

const completePlan = {
  params: idParam.params,
  body: z.object({
    exerciseReps: z.array(z.object({
      exerciseId: z.string().uuid(),
      repsCompleted: z.number().int().min(0).max(10000)
    })).max(100).optional()
  }).optional()
};

const listPlans = {
  query: z.object({
    category: z.enum(CATEGORY_KEYS).optional(),
    difficulty: z.enum(DIFFICULTIES).optional(),
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional()
  })
};

const exerciseRef = z.object({
  exerciseId: z.string().uuid(),
  sortOrder: z.number().int().min(0).optional(),
  sets: z.number().int().positive().optional(),
  reps: z.number().int().positive().optional()
});

const createPlan = {
  body: z.object({
    categoryKey: z.enum(CATEGORY_KEYS),
    title: z.string().trim().min(2).max(120),
    description: z.string().max(1000).optional(),
    durationMinutes: z.number().int().positive().max(300),
    difficulty: z.enum(DIFFICULTIES),
    accentColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/, "accentColor must be a hex color"),
    imageUrl: libraryImageUrl,
    videoUrl: z.string().url().max(2048).nullable().optional(),
    exercises: z.array(exerciseRef).optional()
  })
};

const updatePlan = {
  params: idParam.params,
  body: createPlan.body.partial()
};

const createExercise = {
  body: z.object({
    name: z.string().trim().min(2).max(120),
    description: z.string().max(1000).optional(),
    muscleGroup: z.string().max(60).optional(),
    equipment: z.string().max(120).optional(),
    imageUrl: libraryImageUrl,
    videoUrl: z.string().url().max(2048).nullable().optional(),
    caloriesPerRep: z.number().min(0).max(100).nullable().optional()
  })
};

const updateExercise = {
  params: idParam.params,
  body: createExercise.body.partial()
};

const listExercises = {
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    q: z.string().max(100).optional()
  })
};

const scheduleWorkout = {
  body: z.object({
    planId: z.string().uuid(),
    scheduledAt: z.string().datetime({ offset: true })
  })
};

const listSchedule = {
  query: z.object({
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
    status: z.enum(["SCHEDULED", "COMPLETED", "SKIPPED"]).optional()
  })
};

const updateScheduleStatus = {
  params: idParam.params,
  body: z.object({
    status: z.enum(["COMPLETED", "SKIPPED"])
  })
};

module.exports = {
  idParam,
  completePlan,
  listPlans,
  createPlan,
  updatePlan,
  createExercise,
  updateExercise,
  listExercises,
  scheduleWorkout,
  listSchedule,
  updateScheduleStatus
};
