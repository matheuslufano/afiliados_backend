ALTER TABLE "Affiliate"
  ADD COLUMN "coverUrl" TEXT,
  ADD COLUMN "coverCredit" TEXT,
  ADD COLUMN "coverSourceUrl" TEXT,
  ADD COLUMN "contractNotes" TEXT,
  ADD COLUMN "contractValue" DECIMAL(12, 2),
  ADD COLUMN "rating" DOUBLE PRECISION,
  ADD COLUMN "socialNetworks" JSONB;

ALTER TABLE "Affiliate"
  ADD CONSTRAINT "Affiliate_rating_range_check"
  CHECK ("rating" IS NULL OR ("rating" >= 0 AND "rating" <= 5));

ALTER TABLE "Affiliate"
  ADD CONSTRAINT "Affiliate_contract_value_nonnegative_check"
  CHECK ("contractValue" IS NULL OR "contractValue" >= 0);
