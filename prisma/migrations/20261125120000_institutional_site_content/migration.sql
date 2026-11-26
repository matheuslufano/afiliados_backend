CREATE TABLE "InstitutionalSiteContent" (
    "scope" TEXT NOT NULL DEFAULT 'institutional',
    "draft" JSONB NOT NULL DEFAULT '{}',
    "revision" INTEGER NOT NULL DEFAULT 0,
    "publishedSnapshot" JSONB,
    "publishedRevision" INTEGER,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InstitutionalSiteContent_pkey" PRIMARY KEY ("scope")
);
