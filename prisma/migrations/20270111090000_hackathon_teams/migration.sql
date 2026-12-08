-- Hackathon team forming (plans/done/pepperoni-60431.md, phase P4). Additive only: one new table and new
-- nullable / defaulted columns on the hackathon tables of 20270109090000_hackathons (apply that one first).

-- AlterTable
ALTER TABLE "Hackathon" ADD COLUMN     "postDirty" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "postRefreshToken" VARCHAR(32),
ADD COLUMN     "postRefreshUntil" TIMESTAMP(3),
ADD COLUMN     "teamMax" INTEGER;

-- AlterTable
ALTER TABLE "HackathonTeam" ADD COLUMN     "lookingFor" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "open" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "pitch" VARCHAR(500),
ADD COLUMN     "threadChannelId" TEXT,
ADD COLUMN     "threadClaimedAt" TIMESTAMP(3),
ADD COLUMN     "threadError" VARCHAR(300),
ADD COLUMN     "threadId" TEXT;

-- CreateTable
CREATE TABLE "HackathonInterest" (
    "hackathonId" TEXT NOT NULL,
    "discordId" TEXT NOT NULL,
    "lookingForTeam" BOOLEAN NOT NULL DEFAULT true,
    "skills" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "note" VARCHAR(200),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HackathonInterest_pkey" PRIMARY KEY ("hackathonId","discordId")
);

-- CreateIndex
CREATE INDEX "HackathonInterest_discordId_idx" ON "HackathonInterest"("discordId");

-- AddForeignKey
ALTER TABLE "HackathonInterest" ADD CONSTRAINT "HackathonInterest_hackathonId_fkey" FOREIGN KEY ("hackathonId") REFERENCES "Hackathon"("id") ON DELETE CASCADE ON UPDATE CASCADE;
