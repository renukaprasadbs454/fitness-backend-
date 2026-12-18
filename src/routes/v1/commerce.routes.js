const router = require("express").Router();
const { rateLimit } = require("express-rate-limit");
const { z } = require("zod");
const { authenticate } = require("../../middlewares/auth.middleware");
const { requireRole } = require("../../middlewares/role.middleware");
const validate = require("../../middlewares/validate.middleware");
const asyncHandler = require("../../utils/asyncHandler");
const ApiResponse = require("../../utils/ApiResponse");
const ApiError = require("../../utils/ApiError");
const catalog = require("../../services/commerceCatalog.service");
const checkout = require("../../services/checkout.service");
const consultation = require("../../services/consultation.service");
const razorpay = require("../../services/razorpay.service");

const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_-]{2,23}$/);
const packSize = z.union([z.literal(12), z.literal(24), z.literal(36)]);
const amountPaise = z.number().int().min(100).max(100000000);
const startFields = { requestId: z.string().uuid(), expectedAmountPaise: amountPaise };
const membershipProduct = z.object({ type: z.literal("MEMBERSHIP"), packageId: z.string().uuid(), promoCode: code.optional() });
const packProduct = z.object({ type: z.literal("SESSION_PACK"), packSize, promoCode: code.optional() });
const quoteBody = z.discriminatedUnion("type", [membershipProduct, packProduct]);
const checkoutBody = z.discriminatedUnion("type", [membershipProduct.extend(startFields), packProduct.extend(startFields)]);
const idParams = z.object({ id: z.string().uuid() });
const promoBody = z.object({
  code,
  kind: z.enum(["PERCENT", "FIXED"]),
  value: z.number().int().min(1).max(100000000),
  appliesTo: z.array(z.enum(["SUBSCRIPTION", "SESSION_PACK"])).min(1).max(2),
  startsAt: z.iso.datetime({ offset: true }).nullable(),
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
  maxUses: z.number().int().positive().max(1000000).nullable(),
  perUserLimit: z.number().int().positive().max(1000).nullable(),
  isActive: z.boolean()
}).superRefine(({ kind, value, appliesTo }, context) => {
  if (kind === "PERCENT" && value > 99) context.addIssue({ code: "custom", path: ["value"], message: "Percentage must be 1 through 99." });
  if (new Set(appliesTo).size !== appliesTo.length) context.addIssue({ code: "custom", path: ["appliesTo"], message: "Choose each product type once." });
});

const client = [authenticate, requireRole("USER")];
const admin = [authenticate, requireRole("ADMIN")];
const otpRate = (limit) => rateLimit({
  windowMs: 10 * 60 * 1000, limit, keyGenerator: (req) => req.user.id,
  message: { success: false, message: "Too many verification attempts. Try again later." }
});
const respond = (message, fn, status = 200) => asyncHandler(async (req, res) =>
  ApiResponse.success(res, status, message, await fn(req))
);

router.get("/catalog", ...client, respond("Options retrieved", (req) => catalog.getCatalog(req.user.id)));
router.post("/quote", ...client, validate({ body: quoteBody }), respond("Quote calculated", (req) => catalog.getQuote(req.user.id, req.body)));
router.post("/checkouts", ...client, validate({ body: checkoutBody }), respond("Checkout prepared", (req) => checkout.start(req.user.id, req.body), 201));
router.get("/checkouts", ...client, respond("Checkouts retrieved", (req) => checkout.list(req.user.id)));
router.get("/checkouts/:id", ...client, validate({ params: idParams }), respond("Checkout retrieved", (req) => checkout.get(req.user.id, req.params.id)));
router.post("/consultations/verify/start", ...client, otpRate(4), validate({ body: z.object({ phone: z.string().trim().min(8).max(32) }) }),
  respond("Verification started", (req) => consultation.start(req.user.id, req.body.phone)));
router.post("/consultations/verify/check", ...client, otpRate(10), validate({ body: z.object({
  challenge: z.string().min(1).max(1200), code: z.string().trim().regex(/^\d{4,10}$/)
}) }), respond("Phone verified", (req) => consultation.check(req.user.id, req.body.challenge, req.body.code)));

router.get("/admin", ...admin, respond("Commerce options retrieved", catalog.adminCatalog));
router.put("/admin/packs/:size", ...admin, validate({
  params: z.object({ size: z.string().transform(Number).pipe(packSize) }),
  body: z.object({ amountPaise, isActive: z.boolean() })
}), respond("Session pack saved", (req) => catalog.setPack(req.user.id, req.params.size, req.body)));
router.post("/admin/promos", ...admin, validate({ body: promoBody }),
  respond("Promo code created", (req) => catalog.savePromo(req.user.id, req.body), 201));
router.put("/admin/promos/:id", ...admin, validate({ params: idParams, body: promoBody }),
  respond("Promo code updated", (req) => catalog.savePromo(req.user.id, req.body, req.params.id)));

router.post("/razorpay/webhook", asyncHandler(async (req, res) => {
  if (!razorpay.verifyWebhook(req.rawBody, req.get("x-razorpay-signature"))) throw ApiError.unauthorized("Invalid webhook signature.");
  await checkout.webhook(req.body);
  return ApiResponse.success(res, 200, "Webhook processed");
}));

module.exports = router;
