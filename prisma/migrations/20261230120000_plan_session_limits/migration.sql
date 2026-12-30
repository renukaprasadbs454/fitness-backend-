-- Existing packages and memberships keep unlimited sessions (NULL).
ALTER TABLE "public"."packages"
  ADD COLUMN "session_count" INTEGER CHECK ("session_count" > 0);
ALTER TABLE "public"."memberships"
  ADD COLUMN "session_count" INTEGER CHECK ("session_count" > 0),
  ADD COLUMN "sessions_used" INTEGER NOT NULL DEFAULT 0 CHECK ("sessions_used" >= 0);
ALTER TABLE "public"."appointments"
  ADD COLUMN "membership_id" TEXT REFERENCES "public"."memberships"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "appointments_membership_id_idx" ON "public"."appointments" ("membership_id");
