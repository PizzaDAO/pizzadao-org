-- Metalhead call-updates notices (plans/garlic-48812.md, phase 3). Additive only: one table.

-- CreateTable
CREATE TABLE "CallUpdatesNotice" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "crewId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "messageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CallUpdatesNotice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CallUpdatesNotice_kind_eventId_startsAt_key" ON "CallUpdatesNotice"("kind", "eventId", "startsAt");

-- CreateIndex
CREATE INDEX "CallUpdatesNotice_crewId_startsAt_idx" ON "CallUpdatesNotice"("crewId", "startsAt");
