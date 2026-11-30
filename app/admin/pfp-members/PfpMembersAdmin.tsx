"use client";

import { useCallback, useEffect, useState } from "react";

interface Portrait { id: string; url: string; variant: number; createdAt: string }
interface Member { memberId: string; name: string; discordId: string | null; hasOwnPfp: boolean; currentUrl: string; portraits: Portrait[] }
interface Call { id: string; label: string }

async function api(url: string, init?: RequestInit) {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}
const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

function MemberRow({ m }: { m: Member }) {
  const [portraits, setPortraits] = useState<Portrait[]>(m.portraits);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [current, setCurrent] = useState(m.currentUrl);
  const [own, setOwn] = useState(m.hasOwnPfp);

  const draw = async () => {
    setBusy("draw");
    setMsg(null);
    try {
      const r = await api("/api/admin/pfp-members/portrait", post({ memberId: m.memberId }));
      setPortraits((p) => [{ id: r.portraitId, url: r.url, variant: r.variant, createdAt: new Date().toISOString() }, ...p]);
      setMsg({ ok: true, text: `Drawn (${r.remainingVariants} more allowed).` });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed" });
    } finally {
      setBusy(null);
    }
  };
  const setPfp = async (p: Portrait) => {
    if (own && !window.confirm(`${m.name} already has their own PFP. Replace it with this portrait?`)) return;
    setBusy(p.id);
    setMsg(null);
    try {
      const r = await api("/api/admin/pfp-members/set", post({ memberId: m.memberId, portraitId: p.id, replace: own }));
      setCurrent(r.composedUrl);
      setOwn(true);
      setMsg({ ok: true, text: "PFP set." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed" });
    } finally {
      setBusy(null);
    }
  };

  return (
    <li className="grid gap-2 rounded-[16px] border border-foreground/15 p-3">
      <div className="flex flex-wrap items-center gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={current} alt="" width={48} height={48} className="h-12 w-12 rounded-full bg-[#E8C48E] object-cover" />
        <div className="min-w-0 flex-1">
          <p className="m-0 font-semibold break-words">{m.name} <span className="font-normal text-foreground/60">#{m.memberId}</span></p>
          <p className="m-0 text-sm text-foreground/60">{m.hasOwnPfp ? "Has their own PFP" : "No PFP of their own"}</p>
        </div>
        <button type="button" disabled={busy !== null} onClick={draw} className="min-h-11 rounded-full bg-foreground px-4 text-sm font-semibold text-background disabled:opacity-50">
          {busy === "draw" ? "Drawing (up to a minute)…" : "Draw portrait"}
        </button>
      </div>
      {portraits.length > 0 && (
        <ul className="m-0 flex list-none flex-wrap gap-3 p-0">
          {portraits.map((p) => (
            <li key={p.id} className="grid gap-1">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.url} alt={`Portrait ${p.variant + 1} for ${m.name}`} loading="lazy" className="h-28 w-28 rounded-lg object-cover" />
              <button type="button" disabled={busy !== null} onClick={() => setPfp(p)} className="min-h-9 rounded-full border border-foreground/30 px-3 text-xs font-semibold disabled:opacity-50">
                {busy === p.id ? "Setting…" : "Set as PFP"}
              </button>
            </li>
          ))}
        </ul>
      )}
      {msg && <p role="status" className={`m-0 text-sm ${msg.ok ? "text-foreground/70" : "text-tomato-readable"}`}>{msg.text}</p>}
    </li>
  );
}

export function PfpMembersAdmin({ initialQuery = "" }: { initialQuery?: string }) {
  const [calls, setCalls] = useState<Call[]>([]);
  const [callId, setCallId] = useState("");
  const [days, setDays] = useState("");
  const [q, setQ] = useState(initialQuery);
  const [members, setMembers] = useState<Member[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (f: { callId: string; days: string; q: string }) => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (f.callId) qs.set("callId", f.callId);
      if (f.days) qs.set("days", f.days);
      if (f.q) qs.set("q", f.q);
      const r = await api(`/api/admin/pfp-members?${qs}`);
      setCalls(r.calls);
      setMembers(r.members);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }, []);

  // First load fills the call list; it defaults to the most recent call.
  useEffect(() => {
    void (async () => {
      try {
        const r = await api("/api/admin/pfp-members");
        setCalls(r.calls);
        const first = initialQuery ? "" : (r.calls[0]?.id ?? "");
        setCallId(first);
        if (initialQuery) await load({ callId: "", days: "", q: initialQuery });
        else if (first) await load({ callId: first, days: "", q: "" });
        else setMembers([]);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load");
      }
    })();
  }, [load, initialQuery]);

  return (
    <div className="grid gap-4">
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void load({ callId, days, q });
        }}
      >
        <label className="grid gap-1 text-sm">
          Attended call
          <select value={callId} onChange={(e) => { setCallId(e.target.value); setDays(""); }} className="rounded border bg-background px-2 py-1">
            <option value="">Any</option>
            {calls.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          or on a call in the last N days
          <input value={days} inputMode="numeric" onChange={(e) => { setDays(e.target.value.replace(/\D/g, "")); if (e.target.value) setCallId(""); }} className="w-24 rounded border bg-background px-2 py-1" />
        </label>
        <label className="grid gap-1 text-sm">
          or search a name or id
          <input value={q} onChange={(e) => setQ(e.target.value)} className="w-52 rounded border bg-background px-2 py-1" />
        </label>
        <button type="submit" disabled={loading} className="min-h-11 rounded-full border border-foreground/30 px-4 text-sm font-semibold disabled:opacity-50">
          {loading ? "Loading…" : "Show members"}
        </button>
      </form>
      {error && <p role="alert" className="text-tomato-readable">{error}</p>}
      {members && members.length === 0 && !loading && <p className="text-foreground/60">No members without their own PFP for this filter.</p>}
      {members && (
        <ul className="m-0 grid list-none gap-3 p-0">
          {members.map((m) => <MemberRow key={m.memberId} m={m} />)}
        </ul>
      )}
    </div>
  );
}
