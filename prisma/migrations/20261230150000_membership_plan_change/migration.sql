-- Records how each paid plan relates to the client's previous one, for the admin log.
ALTER TABLE "public"."memberships"
  ADD COLUMN "plan_change" TEXT,
  ADD COLUMN "previous_plan" TEXT;
CREATE INDEX "memberships_plan_change_idx" ON "public"."memberships" ("plan_change");
