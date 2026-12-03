ALTER TABLE "Affiliate"
ADD COLUMN "ratingMode" TEXT NOT NULL DEFAULT 'MANUAL';

ALTER TABLE "Affiliate"
ADD CONSTRAINT "Affiliate_rating_mode_check"
CHECK ("ratingMode" IN ('AUTO', 'MANUAL'));
