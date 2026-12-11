-- One dough ball may now go to many members (defaultPfp.reuseApproved): drop the unique index on candidateId, keep a plain one for lookups and counts.

-- DropIndex
DROP INDEX "DefaultPfpAssignment_candidateId_key";

-- CreateIndex
CREATE INDEX "DefaultPfpAssignment_candidateId_idx" ON "DefaultPfpAssignment"("candidateId");
