/**
 * The recap rules shared by the newsletter and the spoken call updates: which published calls may be
 * used (excluded crews, blocked terms, imported calls, stale redactions) and plain-text cleaning.
 * Pure: no database, so both callers can import it without a cycle.
 */
import { neutralizeMentions, recapCrewExcluded, redactionsNewerThanSummary } from "@/app/lib/calls/recap";
import { mentionsBlockedTerm, type PostFilter } from "@/app/lib/calls/post-filters";
import { isImportedSource } from "@/app/lib/calls/imported";

export interface CallRow {
  id: string;
  source?: string | null;
  crewId: string | null;
  crewLabel: string | null;
  eventName?: string | null;
  summary: string | null;
  actionItems: unknown;
  chapters: unknown;
  publishedAt: Date | null;
  redactionsUpdatedAt?: Date | null;
  summaryGeneratedAt?: Date | null;
  summaryEditedAt?: Date | null;
}

export interface CallSkipOptions {
  filter: PostFilter;
  importedOk: boolean;
}

/** Discord markup, mention syntax and control characters out of one line of text. */
export function plainLine(s: string): string {
  return neutralizeMentions(s)
    .replace(/<a?:\w+:\d+>/g, "")
    .replace(/<[#@][!&]?\d+>/g, "")
    .replace(/[*_~`|>]+/g, "")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Why a call is not used, or null when it may be. */
export function skipReason(row: CallRow, opts: CallSkipOptions): string | null {
  if (recapCrewExcluded(row, opts.filter)) return "excluded";
  // A crew label derived from the event name goes through the same exclusion and term checks.
  if (!row.crewLabel && row.eventName && (recapCrewExcluded({ crewId: row.crewId, crewLabel: row.eventName }, opts.filter) || mentionsBlockedTerm(row.eventName, opts.filter))) return "excluded";
  if (row.crewLabel && mentionsBlockedTerm(row.crewLabel, opts.filter)) return "excluded";
  if (isImportedSource(row.source) && !opts.importedOk) return "imported";
  if (redactionsNewerThanSummary(row)) return "stale-redactions";
  return null;
}

