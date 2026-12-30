-- The color clients see on each plan, chosen by an admin.
ALTER TABLE "public"."packages"
  ADD COLUMN "color" TEXT NOT NULL DEFAULT '#2563EB' CHECK ("color" ~ '^#[0-9A-Fa-f]{6}$');
