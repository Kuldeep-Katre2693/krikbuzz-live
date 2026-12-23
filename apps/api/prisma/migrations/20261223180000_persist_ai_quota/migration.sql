CREATE TABLE "AiQuota" (
    "id" TEXT NOT NULL,
    "requests" TIMESTAMP(3)[] NOT NULL DEFAULT ARRAY[]::TIMESTAMP(3)[],
    "blockedUntil" TIMESTAMP(3),
    CONSTRAINT "AiQuota_pkey" PRIMARY KEY ("id")
);

INSERT INTO "AiQuota" ("id") VALUES ('groq');
