#!/usr/bin/env node
/**
 * Chapters-only backfill for call recordings whose chapter timestamps were wrong (the model used to
 * convert [mm:ss] to milliseconds itself). DRY RUN BY DEFAULT.
 *
 * For each PUBLISHED or IN_REVIEW recording with a transcript, asks the model for fresh chapters
 * (start as the "mm:ss" string, parsed in code and clamped to the call duration) and writes ONLY the
 * `chapters` column. Title, summary, action items, status, summaryEditedAt, publishedAt and
 * recapRefreshAt are never touched, and nothing is sent (no review-card sync, recap or follow-up).
 *
 * Skipped: recordings with a Discord review card or task-proposal card that is unresolved or was
 * resolved in the last 3 days (the card sweeps re-render when updatedAt changes), and recordings a
 * reviewer edited (summaryEditedAt set) unless --include-edited.
 *
 * Writes are guarded by updatedAt (updateMany) under the per-call `action-keys:<id>` advisory lock.
 * Output shows chapter counts and first/last start per call, never transcript text.
 *
 * Usage:
 *   node scripts/calls/backfill-chapters.mjs                                   # dry run (calls the model)
 *   node scripts/calls/backfill-chapters.mjs --id <recordingId>                # one call
 *   node scripts/calls/backfill-chapters.mjs --apply --backup <file.json>      # write; backup of old chapters required
 *   Options: --limit N, --include-edited,
 *   --show-titles (print old and new chapter titles per call: summary-level text, not transcript; keep the output local)
 *
 * Needs DATABASE_URL and AI Gateway credentials (AI_GATEWAY_API_KEY locally).
 */
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { ensureTsRuntime, importApp } from "../unbelievaboat/run-ts.mjs";
import { parseArgs, die, loadDotenv } from "../unbelievaboat/args.mjs";

ensureTsRuntime(import.meta.url);
loadDotenv(createRequire(import.meta.url));

const args = parseArgs(process.argv.slice(2), { booleans: ["apply", "help", "include-edited", "show-titles"] });
if (args.help) {
  console.log(readFileSync(new URL(import.meta.url), "utf8").split("*/")[0]);
  process.exit(0);
}
if (!process.env.DATABASE_URL) die("DATABASE_URL is not set");
const apply = !!args.apply;
const backupFile = typeof args.backup === "string" ? args.backup : "";
if (apply && !backupFile) die("--apply needs --backup <file>");
if (apply && existsSync(backupFile)) die(`backup file already exists: ${backupFile}`);
const only = typeof args.id === "string" ? args.id : undefined;
const limit = args.limit === undefined ? Infinity : Number(args.limit);
if (!(limit >= 1)) die("--limit must be a positive number");

const { prisma } = await importApp("app/lib/db.ts");
const { visibleSegments } = await importApp("app/lib/calls/recordings.ts");
const { buildSpeakerNames, generateCallChapters } = await importApp("app/lib/calls/summarize.ts");
const { describeChapters, isLiveCard } = await importApp("app/lib/calls/chapters.ts");

const recs = await prisma.callRecording.findMany({
  where: { status: { in: ["PUBLISHED", "IN_REVIEW"] }, ...(only ? { id: only } : {}) },
  orderBy: { startedAt: "asc" },
  select: {
    id: true, status: true, durationSec: true, transcriptLanguage: true, transcript: true, chapters: true, updatedAt: true, summaryEditedAt: true,
    redactedSpeakerIds: true, redactedSegmentIds: true, speakers: { select: { discordId: true, displayName: true } },
    reviewCard: { select: { messageId: true, resolvedAt: true } },
  },
});
const ids = recs.map((r) => r.id);
const props = await prisma.crewTaskProposal.findMany({
  where: { recordingId: { in: ids } },
  select: { recordingId: true, card: { select: { messageId: true, resolvedAt: true } } },
});
const risky = new Set();
for (const r of recs) if (isLiveCard(r.reviewCard)) risky.add(r.id);
for (const p of props) if (isLiveCard(p.card)) risky.add(p.recordingId);

console.log(`${apply ? "APPLY" : "DRY RUN"}: ${recs.length} recording(s)`);
const plan = [];
let skipped = 0, failed = 0;
for (const r of recs) {
  if (plan.length >= limit) break;
  const skip = risky.has(r.id) ? "live Discord card" : r.summaryEditedAt && !args["include-edited"] ? "edited by a reviewer" : !Array.isArray(r.transcript) ? "no transcript" : null;
  if (skip) { skipped++; console.log(`SKIP ${r.id} ${r.status}: ${skip}`); continue; }
  const segments = visibleSegments(r.transcript, r.redactedSpeakerIds, r.redactedSegmentIds);
  if (!segments.length) { skipped++; console.log(`SKIP ${r.id} ${r.status}: no visible transcript`); continue; }
  try {
    const next = await generateCallChapters(segments, buildSpeakerNames(r.speakers, segments), { durationMs: r.durationSec > 0 ? r.durationSec * 1000 : null, language: r.transcriptLanguage });
    plan.push({ r, next });
    console.log(`${r.id} ${r.status}: old ${describeChapters(r.chapters)} -> new ${describeChapters(next)}`);
    if (args["show-titles"]) {
      const list = (label, cs) => (Array.isArray(cs) ? cs : []).forEach((c) => console.log(`    ${label} ${c?.startMs} ${c?.title}`));
      list("old", r.chapters);
      list("new", next);
    }
  } catch (err) {
    failed++;
    console.log(`FAIL ${r.id}: ${(err instanceof Error ? err.message : String(err)).slice(0, 150)}`);
  }
}
console.log(`planned ${plan.length}, skipped ${skipped}, failed ${failed}`);

if (apply && plan.length) {
  writeFileSync(backupFile, JSON.stringify(plan.map(({ r }) => ({ id: r.id, chapters: r.chapters })), null, 1));
  console.log(`backup written: ${backupFile}`);
  let written = 0;
  for (const { r, next } of plan) {
    try {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"action-keys:" + r.id}))`;
        const res = await tx.callRecording.updateMany({ where: { id: r.id, updatedAt: r.updatedAt }, data: { chapters: next } });
        if (res.count !== 1) throw new Error("row changed since read");
      });
      written++;
    } catch (err) {
      console.log(`NOT WRITTEN ${r.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log(`rows written: ${written}`);
}
await prisma.$disconnect();
