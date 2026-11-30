"use client";

import { useCallback, useEffect, useState } from "react";

type Crop = "top" | "below-title" | "center" | "bottom";
const CROPS: Array<{ id: Crop; label: string; pos: string }> = [
  { id: "top", label: "Top", pos: "50% 0%" },
  { id: "below-title", label: "Below title", pos: "50% 70%" },
  { id: "center", label: "Center", pos: "50% 50%" },
  { id: "bottom", label: "Bottom", pos: "50% 100%" },
];
interface Candidate {
  memberId: string;
  name: string;
  discordId: string | null;
  how: "x" | "social" | "name" | "fuzzy";
  currentPfp: { kind: "composed" | "static" | "dough" | "default"; url: string };
  hasThisImage: boolean;
}
interface Row {
  name: string;
  handle: string;
  tweetId: string;
  imageUrl: string;
  defaultCrop: Crop;
  redraw: boolean;
  candidates: Candidate[];
}

const HOW: Record<Candidate["how"], string> = { x: "linked X account", social: "X handle on profile", name: "same name", fuzzy: "suggestion only" };
const KIND: Record<Candidate["currentPfp"]["kind"], string> = { composed: "Has own PFP", static: "Has a static PFP", dough: "Dough ball", default: "Default" };

async function api(url: string, init?: RequestInit) {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

function RowCard({ row }: { row: Row }) {
  const exact = row.candidates.filter((c) => c.how !== "fuzzy");
  const [memberId, setMemberId] = useState(exact[0]?.memberId ?? "");
  const [crop, setCrop] = useState<Crop>(row.defaultCrop);
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const picked = row.candidates.find((c) => c.memberId === memberId);
  const hasOwn = picked?.currentPfp.kind === "composed" && !picked.hasThisImage;

  const set = async () => {
    if (!memberId) return;
    const label = picked ? `${picked.name} (${memberId})` : memberId;
    if (!window.confirm(`Set ${label}'s PFP to the "${row.name}" thread image?`)) return;
    setBusy(true);
    setStatus(null);
    try {
      await api("/api/admin/pfp-thread", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tweetId: row.tweetId, memberId, crop, replace }),
      });
      setStatus({ ok: true, text: "PFP set." });
    } catch (e) {
      setStatus({ ok: false, text: e instanceof Error ? e.message : "Failed" });
    } finally {
      setBusy(false);
    }
  };

  if (row.redraw) {
    const q = exact[0]?.memberId ?? row.name;
    return (
      <li className="grid gap-3 rounded-[16px] border border-foreground/15 p-3 md:grid-cols-[auto_1fr]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={row.imageUrl} alt="" loading="lazy" className="aspect-square w-32 rounded object-cover" style={{ objectPosition: "50% 0%" }} />
        <div className="grid content-start gap-2">
          <p className="m-0 font-semibold">
            {row.name} <span className="font-normal text-foreground/60">@{row.handle}</span>
          </p>
          <p className="m-0 text-sm text-foreground/70">This image shows a weapon, so it is not imported.</p>
          <p className="m-0 flex flex-wrap items-center gap-3">
            <span className="rounded-full border border-foreground/30 px-3 py-1 text-sm font-semibold">Redraw gun-free</span>
            <a href={`/admin/pfp-members?q=${encodeURIComponent(q)}`} className="text-sm underline">Draw it in PFP members</a>
          </p>
        </div>
      </li>
    );
  }

  return (
    <li className="grid gap-3 rounded-[16px] border border-foreground/15 p-3 md:grid-cols-[auto_1fr]">
      <div className="grid gap-2">
        <div className="grid grid-cols-4 gap-1">
          {CROPS.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setCrop(c.id)}
              aria-pressed={crop === c.id}
              aria-label={`${row.name}: ${c.label} crop`}
              className={`overflow-hidden rounded border-2 ${crop === c.id ? "border-tomato" : "border-transparent"}`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={row.imageUrl} alt="" loading="lazy" className="aspect-square w-20 object-cover" style={{ objectPosition: c.pos }} />
              <span className="block text-[11px]">{c.label}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="grid content-start gap-2">
        <p className="m-0 font-semibold">
          {row.name} <span className="font-normal text-foreground/60">@{row.handle}</span>
        </p>
        <label className="grid gap-1 text-sm">
          Member
          <select value={row.candidates.some((c) => c.memberId === memberId) ? memberId : ""} onChange={(e) => setMemberId(e.target.value)} className="rounded border bg-background px-2 py-1">
            <option value="">{row.candidates.length ? "Pick a member" : "No match: type an id below"}</option>
            {row.candidates.map((c) => (
              <option key={c.memberId} value={c.memberId}>
                {c.name} ({c.memberId}) · {HOW[c.how]}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          Or member id
          <input value={memberId} onChange={(e) => setMemberId(e.target.value.trim())} inputMode="numeric" className="w-40 rounded border bg-background px-2 py-1" />
        </label>
        {picked && (
          <p className="m-0 flex items-center gap-2 text-sm text-foreground/70">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={picked.currentPfp.url} alt="" width={32} height={32} className="h-8 w-8 rounded-full object-cover" />
            {picked.hasThisImage ? "Already set to this image" : KIND[picked.currentPfp.kind]}
          </p>
        )}
        {hasOwn && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> Replace their own PFP
          </label>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" disabled={busy || !memberId || (hasOwn && !replace)} onClick={set} className="min-h-11 rounded-full bg-foreground px-4 text-sm font-semibold text-background disabled:opacity-50">
            {busy ? "Setting…" : "Set as PFP"}
          </button>
          {status && (
            <span role="status" className={`text-sm ${status.ok ? "text-foreground/70" : "text-tomato-readable"}`}>
              {status.text}
            </span>
          )}
        </div>
      </div>
    </li>
  );
}

export function PfpThreadAdmin() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setRows((await api("/api/admin/pfp-thread")).rows);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <p role="alert" className="text-tomato-readable">{error}</p>;
  if (!rows) return <p className="text-foreground/60">Loading…</p>;
  return (
    <ul className="m-0 grid list-none gap-3 p-0">
      {rows.map((r) => (
        <RowCard key={r.tweetId} row={r} />
      ))}
    </ul>
  );
}
