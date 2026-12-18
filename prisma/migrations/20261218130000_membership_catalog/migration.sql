ALTER TABLE "public"."packages"
  ADD COLUMN "description" TEXT,
  ADD COLUMN "duration_days" INTEGER,
  ADD COLUMN "archived_at" TIMESTAMP(3),
  ADD COLUMN "trial_days" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "access" JSONB NOT NULL DEFAULT '{}';

ALTER TABLE "public"."payments" ADD COLUMN "package_quote" JSONB;

CREATE TYPE "public"."MembershipSource" AS ENUM ('TRIAL', 'PAYMENT');

CREATE TABLE "public"."memberships" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "package_id" TEXT NOT NULL,
  "payment_id" TEXT,
  "source" "public"."MembershipSource" NOT NULL,
  "starts_at" TIMESTAMP(3) NOT NULL,
  "ends_at" TIMESTAMP(3) NOT NULL,
  "revoked_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "memberships_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "memberships_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "memberships_package_id_fkey"
    FOREIGN KEY ("package_id") REFERENCES "public"."packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "memberships_payment_id_fkey"
    FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "memberships_payment_id_key" ON "public"."memberships" ("payment_id");
CREATE UNIQUE INDEX "memberships_one_trial_per_user"
  ON "public"."memberships" ("user_id") WHERE "source" = 'TRIAL';
CREATE INDEX "memberships_user_id_ends_at_idx" ON "public"."memberships" ("user_id", "ends_at");
CREATE INDEX "memberships_ends_at_idx" ON "public"."memberships" ("ends_at");
