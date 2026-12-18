ALTER TYPE "public"."PaymentPurpose" ADD VALUE 'SESSION_PACK';
CREATE TYPE "public"."BookingKind" AS ENUM ('STANDARD', 'CONSULTATION', 'SESSION_CREDIT');
CREATE TYPE "public"."PromoKind" AS ENUM ('PERCENT', 'FIXED');

ALTER TABLE "public"."appointments" ADD COLUMN "booking_kind" "public"."BookingKind" NOT NULL DEFAULT 'STANDARD';
CREATE TABLE "public"."consultation_claims" (
  "phone_hash" TEXT PRIMARY KEY,
  "appointment_id" TEXT UNIQUE REFERENCES "public"."appointments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "public"."promo_codes" (
  "id" TEXT PRIMARY KEY,
  "code" TEXT NOT NULL UNIQUE,
  "kind" "public"."PromoKind" NOT NULL,
  "value" INTEGER NOT NULL,
  "applies_to" "public"."PaymentPurpose"[],
  "starts_at" TIMESTAMP(3),
  "expires_at" TIMESTAMP(3),
  "max_uses" INTEGER,
  "per_user_limit" INTEGER,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE "public"."payments"
  ADD COLUMN "checkout_key" TEXT,
  ADD COLUMN "provider_link_id" TEXT UNIQUE,
  ADD COLUMN "provider_method" TEXT,
  ADD COLUMN "checkout_url" TEXT,
  ADD COLUMN "expires_at" TIMESTAMP(3),
  ADD COLUMN "promo_id" TEXT REFERENCES "public"."promo_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD COLUMN "amount_refunded" DECIMAL(10,2) NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX "payments_user_id_checkout_key_key" ON "public"."payments" ("user_id", "checkout_key");
CREATE INDEX "payments_promo_id_status_idx" ON "public"."payments" ("promo_id", "status");

CREATE TABLE "public"."session_packs" (
  "size" INTEGER PRIMARY KEY CHECK ("size" IN (12,24,36)),
  "price" DECIMAL(10,2) NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "updated_at" TIMESTAMP(3) NOT NULL
);
CREATE TABLE "public"."session_credits" (
  "id" TEXT PRIMARY KEY,
  "user_id" TEXT NOT NULL REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "payment_id" TEXT NOT NULL REFERENCES "public"."payments"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "appointment_id" TEXT UNIQUE REFERENCES "public"."appointments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "used_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "session_credits_user_id_used_at_idx" ON "public"."session_credits" ("user_id", "used_at");
CREATE INDEX "session_credits_payment_id_idx" ON "public"."session_credits" ("payment_id");
