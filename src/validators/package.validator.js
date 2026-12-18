const { z } = require("zod");

const idParam = { params: z.object({ id: z.string().uuid() }) };
const price = z.number().positive().max(1000000).refine(
  (amount) => Math.abs(amount * 100 - Math.round(amount * 100)) < 0.000001,
  "Use at most two decimal places"
);
const access = z.object({
  chat: z.boolean().optional(),
  workouts: z.boolean().optional(),
  nutrition: z.boolean().optional(),
  coachBooking: z.boolean().optional(),
  customWorkoutLimit: z.number().int().min(0).max(1000).nullable().optional()
}).strict();

const packageBody = z.object({
  name: z.string().trim().min(2).max(80),
  tagline: z.string().trim().max(150).nullable().optional(),
  description: z.string().trim().max(1500).nullable().optional(),
  durationMonths: z.number().int().min(1).max(60),
  durationDays: z.number().int().min(1).max(1825).nullable().optional(),
  price,
  originalPrice: price,
  features: z.array(z.string().trim().min(1).max(120)).max(12).optional(),
  badge: z.string().trim().max(30).nullable().optional(),
  isActive: z.boolean().optional(),
  trialDays: z.union([z.literal(0), z.literal(7)]).optional(),
  access: access.optional(),
  sortOrder: z.number().int().min(0).max(1000).optional()
});

const createPackage = { body: packageBody };
const updatePackage = { params: idParam.params, body: packageBody.partial() };

const checkout = {
  params: idParam.params,
  body: z.object({ method: z.enum(["CARD", "UPI", "NETBANKING", "WALLET"]) })
};

const grantTrial = { body: z.object({ userId: z.string().uuid(), packageId: z.string().uuid() }) };
const listMemberships = { query: z.object({
  page: z.coerce.number().int().min(1).max(10000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  status: z.enum(["ACTIVE", "EXPIRED", "REVOKED", "SCHEDULED"]).optional()
}) };

module.exports = { idParam, createPackage, updatePackage, checkout, grantTrial, listMemberships };
