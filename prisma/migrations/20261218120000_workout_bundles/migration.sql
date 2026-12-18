CREATE TABLE "public"."workout_bundle_assignments" (
    "id" TEXT NOT NULL,
    "sender_id" TEXT NOT NULL,
    "request_id" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "start_date" VARCHAR(10) NOT NULL,
    "entries" JSONB NOT NULL,
    "recipient_count" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "workout_bundle_assignments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "workout_bundle_assignments_sender_id_request_id_key"
    ON "public"."workout_bundle_assignments"("sender_id", "request_id");

CREATE INDEX "workout_bundle_assignments_sender_id_created_at_idx"
    ON "public"."workout_bundle_assignments"("sender_id", "created_at");

ALTER TABLE "public"."workout_bundle_assignments" ADD CONSTRAINT "workout_bundle_assignments_sender_id_fkey"
    FOREIGN KEY ("sender_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
