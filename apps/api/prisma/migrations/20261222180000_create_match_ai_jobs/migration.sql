CREATE TYPE "AiJobStatus" AS ENUM ('PENDING', 'PROCESSING', 'RETRY', 'COMPLETED', 'UNAVAILABLE');

CREATE TABLE "AiJob" (
    "id" TEXT NOT NULL,
    "ballId" TEXT,
    "inningsId" TEXT,
    "status" "AiJobStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "availableAt" TIMESTAMP(3) NOT NULL,
    "leaseToken" TEXT,
    "lastError" TEXT,
    "generatedAt" TIMESTAMP(3),
    "provider" TEXT,
    "model" TEXT,
    "lines" TEXT[] DEFAULT ARRAY[]::TEXT[],
    CONSTRAINT "AiJob_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AiJob_one_subject" CHECK (num_nonnulls("ballId", "inningsId") = 1)
);

CREATE UNIQUE INDEX "AiJob_ballId_key" ON "AiJob"("ballId");
CREATE UNIQUE INDEX "AiJob_inningsId_key" ON "AiJob"("inningsId");
CREATE INDEX "AiJob_status_availableAt_createdAt_id_idx" ON "AiJob"("status", "availableAt", "createdAt", "id");
ALTER TABLE "AiJob" ADD CONSTRAINT "AiJob_ballId_fkey" FOREIGN KEY ("ballId") REFERENCES "Ball"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AiJob" ADD CONSTRAINT "AiJob_inningsId_fkey" FOREIGN KEY ("inningsId") REFERENCES "Innings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ChatAttempt" ADD COLUMN "scope" TEXT NOT NULL DEFAULT 'chat';
DROP INDEX "ChatAttempt_userId_createdAt_idx";
CREATE INDEX "ChatAttempt_userId_scope_createdAt_idx" ON "ChatAttempt"("userId", "scope", "createdAt");

CREATE FUNCTION enqueue_ball_commentary() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    EXECUTE format(
        'INSERT INTO %I."AiJob" ("id", "ballId", "createdAt", "availableAt")
         VALUES ($1, $2, $3, $3) ON CONFLICT ("ballId") DO NOTHING', TG_TABLE_SCHEMA
    ) USING 'ball:' || NEW.id, NEW.id, clock_timestamp() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$;

CREATE FUNCTION enqueue_innings_summary() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.completed THEN
        EXECUTE format(
            'INSERT INTO %I."AiJob" ("id", "inningsId", "createdAt", "availableAt")
             VALUES ($1, $2, $3, $3) ON CONFLICT ("inningsId") DO NOTHING', TG_TABLE_SCHEMA
        ) USING 'innings:' || NEW.id, NEW.id, clock_timestamp() AT TIME ZONE 'UTC';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "Ball_enqueue_commentary" AFTER INSERT ON "Ball"
FOR EACH ROW EXECUTE FUNCTION enqueue_ball_commentary();
CREATE TRIGGER "Innings_enqueue_summary" AFTER INSERT OR UPDATE OF completed ON "Innings"
FOR EACH ROW EXECUTE FUNCTION enqueue_innings_summary();

INSERT INTO "AiJob" ("id", "ballId", "createdAt", "availableAt")
SELECT 'ball:' || id, id, "createdAt", statement_timestamp() AT TIME ZONE 'UTC'
FROM "Ball" ON CONFLICT ("ballId") DO NOTHING;

INSERT INTO "AiJob" ("id", "inningsId", "createdAt", "availableAt")
SELECT 'innings:' || i.id, i.id,
    COALESCE((SELECT MAX(b."createdAt") FROM "Ball" b WHERE b."inningsId" = i.id),
             statement_timestamp() AT TIME ZONE 'UTC'),
    statement_timestamp() AT TIME ZONE 'UTC'
FROM "Innings" i WHERE i.completed ON CONFLICT ("inningsId") DO NOTHING;
