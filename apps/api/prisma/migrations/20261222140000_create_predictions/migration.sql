-- CreateEnum
CREATE TYPE "RunsBucket" AS ENUM ('LOW', 'MEDIUM', 'HIGH');

-- CreateEnum
CREATE TYPE "PredictionStatus" AS ENUM ('PENDING', 'SETTLED', 'CANCELLED');

-- CreateTable
CREATE TABLE "Prediction" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "matchCycleId" TEXT NOT NULL,
    "innings" INTEGER NOT NULL,
    "over" INTEGER NOT NULL,
    "bucket" "RunsBucket" NOT NULL,
    "status" "PredictionStatus" NOT NULL DEFAULT 'PENDING',
    "actualBucket" "RunsBucket",
    "actualRuns" INTEGER,
    "points" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "Prediction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Ball_inningsId_over_idx" ON "Ball"("inningsId", "over");

-- CreateIndex
CREATE UNIQUE INDEX "Prediction_userId_matchCycleId_innings_over_key" ON "Prediction"("userId", "matchCycleId", "innings", "over");

-- CreateIndex
CREATE INDEX "Prediction_matchCycleId_status_innings_over_idx" ON "Prediction"("matchCycleId", "status", "innings", "over");

-- CreateIndex
CREATE INDEX "Prediction_userId_createdAt_id_idx" ON "Prediction"("userId", "createdAt", "id");

-- AddForeignKey
ALTER TABLE "Prediction" ADD CONSTRAINT "Prediction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Prediction" ADD CONSTRAINT "Prediction_matchCycleId_fkey" FOREIGN KEY ("matchCycleId") REFERENCES "MatchCycle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
