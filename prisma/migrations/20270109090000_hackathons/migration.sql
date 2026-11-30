-- Hackathon tracker (plans/pepperoni-60431.md). Additive only: new enums and tables, no change to existing ones.

-- CreateEnum
CREATE TYPE "HackathonStatus" AS ENUM ('CANDIDATE', 'APPROVED', 'REJECTED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "HackathonKind" AS ENUM ('HACKATHON', 'GRANT', 'BOUNTY', 'OTHER');

-- CreateEnum
CREATE TYPE "HackathonSource" AS ENUM ('DISCORD', 'CALL', 'TELEGRAM', 'RSS', 'ETHGLOBAL', 'DEVFOLIO', 'MANUAL', 'MEMBER');

-- CreateEnum
CREATE TYPE "HackathonTeamStatus" AS ENUM ('FORMING', 'ACTIVE', 'SUBMITTED', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "Hackathon" (
    "id" TEXT NOT NULL,
    "slug" VARCHAR(80),
    "status" "HackathonStatus" NOT NULL DEFAULT 'CANDIDATE',
    "kind" "HackathonKind" NOT NULL DEFAULT 'HACKATHON',
    "title" VARCHAR(160) NOT NULL,
    "organizer" VARCHAR(120),
    "url" VARCHAR(500) NOT NULL,
    "urlKey" VARCHAR(300) NOT NULL,
    "summary" VARCHAR(1000),
    "online" BOOLEAN,
    "location" VARCHAR(120),
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "registrationEndsAt" TIMESTAMP(3),
    "submissionEndsAt" TIMESTAMP(3),
    "prizeText" VARCHAR(200),
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "aiConfidence" VARCHAR(8),
    "pingRoleIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "rejectReason" VARCHAR(200),
    "mergedIntoId" TEXT,
    "postChannelId" TEXT,
    "postMessageId" TEXT,
    "postThreadId" TEXT,
    "postClaimedAt" TIMESTAMP(3),
    "postedAt" TIMESTAMP(3),
    "postHash" VARCHAR(64),
    "postError" VARCHAR(300),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Hackathon_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HackathonSighting" (
    "id" TEXT NOT NULL,
    "hackathonId" TEXT,
    "source" "HackathonSource" NOT NULL,
    "sourceRef" VARCHAR(200) NOT NULL,
    "sourceUrl" VARCHAR(500),
    "excerpt" VARCHAR(400),
    "byDiscordId" TEXT,
    "extracted" JSONB,
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HackathonSighting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HackathonEvent" (
    "id" SERIAL NOT NULL,
    "hackathonId" TEXT,
    "teamId" TEXT,
    "actor" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "via" TEXT NOT NULL,
    "data" JSONB,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HackathonEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HackathonSourceState" (
    "key" TEXT NOT NULL,
    "cursor" TEXT,
    "lastRunAt" TIMESTAMP(3),
    "lastError" VARCHAR(300),
    "stats" JSONB,

    CONSTRAINT "HackathonSourceState_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "HackathonTeam" (
    "id" TEXT NOT NULL,
    "hackathonId" TEXT NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "captainDiscordId" TEXT NOT NULL,
    "status" "HackathonTeamStatus" NOT NULL DEFAULT 'FORMING',
    "projectName" VARCHAR(120),
    "repoUrl" VARCHAR(500),
    "demoUrl" VARCHAR(500),
    "submissionUrl" VARCHAR(500),
    "submittedAt" TIMESTAMP(3),
    "confirmedBy" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "result" VARCHAR(200),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HackathonTeam_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HackathonTeamMember" (
    "teamId" TEXT NOT NULL,
    "discordId" TEXT NOT NULL,
    "hackathonId" TEXT NOT NULL,
    "role" VARCHAR(40),
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leftAt" TIMESTAMP(3),

    CONSTRAINT "HackathonTeamMember_pkey" PRIMARY KEY ("teamId","discordId")
);

-- CreateIndex
CREATE UNIQUE INDEX "Hackathon_slug_key" ON "Hackathon"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "Hackathon_urlKey_key" ON "Hackathon"("urlKey");

-- CreateIndex
CREATE INDEX "Hackathon_status_submissionEndsAt_idx" ON "Hackathon"("status", "submissionEndsAt");

-- CreateIndex
CREATE INDEX "HackathonSighting_hackathonId_idx" ON "HackathonSighting"("hackathonId");

-- CreateIndex
CREATE UNIQUE INDEX "HackathonSighting_source_sourceRef_key" ON "HackathonSighting"("source", "sourceRef");

-- CreateIndex
CREATE INDEX "HackathonEvent_hackathonId_at_idx" ON "HackathonEvent"("hackathonId", "at");

-- CreateIndex
CREATE INDEX "HackathonEvent_teamId_at_idx" ON "HackathonEvent"("teamId", "at");

-- CreateIndex
CREATE INDEX "HackathonTeam_hackathonId_status_idx" ON "HackathonTeam"("hackathonId", "status");

-- CreateIndex
CREATE INDEX "HackathonTeamMember_discordId_idx" ON "HackathonTeamMember"("discordId");

-- AddForeignKey
ALTER TABLE "HackathonSighting" ADD CONSTRAINT "HackathonSighting_hackathonId_fkey" FOREIGN KEY ("hackathonId") REFERENCES "Hackathon"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HackathonTeam" ADD CONSTRAINT "HackathonTeam_hackathonId_fkey" FOREIGN KEY ("hackathonId") REFERENCES "Hackathon"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HackathonTeamMember" ADD CONSTRAINT "HackathonTeamMember_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "HackathonTeam"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A member is on at most one live team per hackathon (same trick as the buddy pair index).
CREATE UNIQUE INDEX "HackathonTeamMember_hackathonId_discordId_live_key" ON "HackathonTeamMember"("hackathonId", "discordId") WHERE "status" IN ('ACTIVE', 'REQUESTED');
