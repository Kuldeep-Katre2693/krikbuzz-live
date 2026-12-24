CREATE TABLE "PushSubscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "endpoint" VARCHAR(2048) NOT NULL,
    "p256dh" VARCHAR(87) NOT NULL,
    "auth" VARCHAR(22) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    CONSTRAINT "PushSubscription_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PushSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PushSubscription_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "PushSubscription_endpoint_key" ON "PushSubscription"("endpoint");
CREATE INDEX "PushSubscription_matchId_createdAt_idx" ON "PushSubscription"("matchId", "createdAt");
CREATE INDEX "PushSubscription_userId_idx" ON "PushSubscription"("userId");

CREATE TABLE "WicketPush" (
    "ballId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "WicketPush_pkey" PRIMARY KEY ("ballId"),
    CONSTRAINT "WicketPush_ballId_fkey" FOREIGN KEY ("ballId") REFERENCES "Ball"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "WicketPush_expiresAt_idx" ON "WicketPush"("expiresAt");

CREATE TABLE "WicketPushDelivery" (
    "ballId" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "availableAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "leaseToken" TEXT,
    CONSTRAINT "WicketPushDelivery_pkey" PRIMARY KEY ("ballId", "subscriptionId"),
    CONSTRAINT "WicketPushDelivery_ballId_fkey" FOREIGN KEY ("ballId") REFERENCES "Ball"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "WicketPushDelivery_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "PushSubscription"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "WicketPushDelivery_availableAt_idx" ON "WicketPushDelivery"("availableAt");
CREATE INDEX "WicketPushDelivery_expiresAt_idx" ON "WicketPushDelivery"("expiresAt");
CREATE INDEX "WicketPushDelivery_subscriptionId_idx" ON "WicketPushDelivery"("subscriptionId");
