-- Community Call automation (plans/sausage-31207.md). Additive only: two nullable/defaulted columns.

-- AlterTable
ALTER TABLE "CallLiveAnnounce" ADD COLUMN "extraCityKeys" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "hostsChatQueuedAt" TIMESTAMP(3);
