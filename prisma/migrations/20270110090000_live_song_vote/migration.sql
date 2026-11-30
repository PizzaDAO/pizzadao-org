-- Live song vote (plans/ricotta-93158.md). Additive only: nullable columns and one constant default, no table rewrite.

-- AlterTable
ALTER TABLE "CallLivePoll" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'general',
ADD COLUMN "songIds" JSONB,
ADD COLUMN "trackSeq" INTEGER,
ADD COLUMN "tieBreakIndex" INTEGER,
ADD COLUMN "pushedIndex" INTEGER,
ADD COLUMN "closesAt" TIMESTAMP(3),
ADD COLUMN "winnerIndex" INTEGER,
ADD COLUMN "outcome" TEXT,
ADD COLUMN "discordChannelId" TEXT,
ADD COLUMN "discordMessageId" TEXT;

-- CreateIndex
CREATE INDEX "CallLivePoll_sessionId_kind_status_idx" ON "CallLivePoll"("sessionId", "kind", "status");
