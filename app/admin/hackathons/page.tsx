"use client";
import { useCallback, useEffect, useState } from "react";

type Sighting = { source: string; excerpt: string | null; link: string | null; spottedBy: string | null; seenAt: string };
type Candidate = {
  id: string; title: string; kind: string; url: string; needsLink: boolean; organizer: string | null; summary: string | null;
  online: boolean | null; location: string | null; startsAt: string | null; endsAt: string | null; registrationEndsAt: string | null;
  submissionEndsAt: string | null; prizeText: string | null; tags: string[]; teamMax?: number | null; confidence: string | null; createdAt: string;
  sightings: Sighting[]; similar: { id: string; title: string }[];
};
type Approved = {
  id: string; slug: string | null; title: string; url: string; startsAt: string | null; endsAt: string | null; submissionEndsAt: string | null;
  pingRoleIds: string[]; postedAt: string | null; postError: string | null; teams: { id: string; name: string; projectName: string | null; confirmed: boolean }[];
};
type Overview = {
  flags: { production: boolean; publicPages: boolean; posting: boolean; channelSet: boolean; sources: Record<string, boolean>; approverCrew: string; pingRoleAllowlist: string[] };
  queue: Candidate[]; approved: Approved[]; rejected: { id: string; title: string; url: string; reason: string | null; decidedAt: string | null }[];
  sources: { key: string; lastRunAt: string | null; lastError: string | null; cursor: string | null }[];
};
type Tab = "queue" | "approved" | "rejected" | "sources";

const dateInput = (iso: string | null) => (iso ? iso.slice(0, 10) : "");
const toIso = (v: string) => (v ? `${v}T00:00:00.000Z` : null);

export default function HackathonsAdminPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab>("queue");
  const [addUrl, setAddUrl] = useState("");
  const [runOut, setRunOut] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/admin/hackathons", { cache: "no-store" });
      if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? "Log in with an account on the hackathon review crew (or an administrator) to use this page." : "The hackathon list is unavailable. Please retry.");
      setData((await r.json()) as Overview);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function act(body: Record<string, unknown>, done: (res: Record<string, unknown>) => string): Promise<boolean> {
    setBusy(true);
    setNotice("");
    try {
      const r = await fetch("/api/admin/hackathons", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const res = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      setNotice(r.ok ? done(res) : String(res.error ?? "That did not work."));
      await load();
      return r.ok;
    } finally {
      setBusy(false);
    }
  }

  const postNote = (res: Record<string, unknown>) => {
    const p = res.post as { ok?: boolean; mode?: string; why?: string; reason?: string; rendered?: { content?: string } } | null | undefined;
    if (!p) return "";
    if (!p.ok) return ` Posting failed: ${p.reason}.`;
    if (p.mode === "dry-run") return ` Not posted (${p.why}). Recorded as a dry run:\n${p.rendered?.content ?? ""}`;
    return " Posted to Discord.";
  };

  async function runSources() {
    setBusy(true);
    setRunOut("");
    try {
      const r = await fetch("/api/admin/hackathons", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "runSources" }) });
      const res = (await r.json().catch(() => ({}))) as { results?: Array<{ key: string; ok: boolean; seen: number; matched: number; queued: number; error?: string; notes?: string[]; wouldQueue?: { title: string; url: string }[] }>; error?: string };
      if (!r.ok) return setRunOut(res.error ?? "The dry run failed.");
      setRunOut((res.results ?? []).map((x) => `${x.key}: ${x.ok ? "ok" : "failed"}, saw ${x.seen}, matched ${x.matched}, would queue ${x.queued}${x.error ? ` (${x.error})` : ""}${x.notes?.length ? ` [${x.notes.join("; ")}]` : ""}${(x.wouldQueue ?? []).map((w) => `\n   - ${w.title} ${w.url}`).join("")}`).join("\n") || "No source is switched on.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-5xl px-5 py-10">
      <h1 className="font-display text-4xl font-bold">Hackathons</h1>
      <p className="my-4">Hackathons found by the sources (and added by hand) wait here. Nothing is shown publicly or posted to Discord until you approve it.</p>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p role="status">Loading…</p>}
      {notice && <p role="status" className="my-3 whitespace-pre-wrap font-semibold">{notice}</p>}
      {data && (
        <>
          <p className="text-sm">
            Public pages: {data.flags.publicPages ? "on" : "off"}. Discord posting: {data.flags.posting && data.flags.production ? "on" : "off (dry run)"}
            {data.flags.posting && !data.flags.channelSet ? ", but no hackathons channel is set" : ""}. Reviewers: admins and the {data.flags.approverCrew} crew. Edit switches in /admin/settings (Hackathon tracker).
          </p>
          <form className="my-4 flex flex-wrap gap-2" onSubmit={async (e) => { e.preventDefault(); if (await act({ action: "add", url: addUrl }, () => "Added to the queue.")) setAddUrl(""); }}>
            <label className="sr-only" htmlFor="hk-add">Event link</label>
            <input id="hk-add" value={addUrl} onChange={(e) => setAddUrl(e.target.value)} placeholder="https://… link to a hackathon" className="min-h-11 min-w-0 flex-1 rounded border px-3" />
            <button type="submit" disabled={busy || !addUrl} className="min-h-11 rounded border px-4 font-semibold">Add by link</button>
          </form>
          <div role="tablist" className="my-4 flex flex-wrap gap-2">
            {(["queue", "approved", "rejected", "sources"] as Tab[]).map((t) => (
              <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`min-h-11 rounded border px-4 ${tab === t ? "font-bold underline" : ""}`}>
                {t === "queue" ? `Queue (${data.queue.length})` : t === "approved" ? `Approved (${data.approved.length})` : t === "rejected" ? "Rejected" : "Sources"}
              </button>
            ))}
          </div>

          {tab === "queue" && (data.queue.length === 0 ? <p>The queue is empty.</p> : data.queue.map((c) => <CandidateCard key={c.id} c={c} data={data} busy={busy} act={act} postNote={postNote} />))}

          {tab === "approved" && (data.approved.length === 0 ? <p>Nothing approved yet.</p> : data.approved.map((a) => <ApprovedCard key={a.id} a={a} busy={busy} act={act} />))}

          {tab === "rejected" && (
            <ul className="list-none p-0">
              {data.rejected.map((r) => (
                <li key={r.id} className="my-2"><a href={r.url || undefined} className="underline">{r.title}</a> {r.reason ? `(${r.reason})` : ""}</li>
              ))}
              {data.rejected.length === 0 && <li>None.</li>}
            </ul>
          )}

          {tab === "sources" && (
            <div>
              <ul className="list-none p-0">
                {Object.entries(data.flags.sources).map(([k, on]) => <li key={k}>{k}: {on ? "on" : "off"}</li>)}
              </ul>
              <table className="my-4 w-full text-left text-sm">
                <thead><tr><th>Source</th><th>Last run</th><th>Last error</th></tr></thead>
                <tbody>
                  {data.sources.map((s) => <tr key={s.key}><td>{s.key}</td><td>{s.lastRunAt ? new Date(s.lastRunAt).toLocaleString() : "never"}</td><td>{s.lastError ?? ""}</td></tr>)}
                </tbody>
              </table>
              <button disabled={busy} onClick={runSources} className="min-h-11 rounded border px-4 font-semibold">Run now (dry run: reads, writes nothing)</button>
              {runOut && <pre className="mt-3 whitespace-pre-wrap text-sm">{runOut}</pre>}
            </div>
          )}
        </>
      )}
    </main>
  );
}

type Act = (body: Record<string, unknown>, done: (res: Record<string, unknown>) => string) => Promise<boolean>;

function CandidateCard({ c, data, busy, act, postNote }: { c: Candidate; data: Overview; busy: boolean; act: Act; postNote: (r: Record<string, unknown>) => string }) {
  const [f, setF] = useState({ title: c.title, url: c.url, kind: c.kind, organizer: c.organizer ?? "", prizeText: c.prizeText ?? "", location: c.location ?? "", startsAt: dateInput(c.startsAt), endsAt: dateInput(c.endsAt), registrationEndsAt: dateInput(c.registrationEndsAt), submissionEndsAt: dateInput(c.submissionEndsAt), teamMax: c.teamMax ? String(c.teamMax) : "" });
  const [roles, setRoles] = useState<string[]>([]);
  const [deadlineUnknown, setDeadlineUnknown] = useState(false);
  const [postNow, setPostNow] = useState(false);
  const [reason, setReason] = useState("");
  const [mergeInto, setMergeInto] = useState("");
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const patch = () => ({ title: f.title, url: f.url, kind: f.kind, organizer: f.organizer || null, prizeText: f.prizeText || null, location: f.location || null, startsAt: toIso(f.startsAt), endsAt: toIso(f.endsAt), registrationEndsAt: toIso(f.registrationEndsAt), submissionEndsAt: toIso(f.submissionEndsAt), teamMax: f.teamMax ? Number(f.teamMax) : null });
  const field = "min-h-11 w-full rounded border px-2";
  const mergeTargets = [...data.queue, ...data.approved].filter((o) => o.id !== c.id);
  return (
    <article className="my-6 rounded border p-4">
      <h2 className="text-xl font-bold">{c.title}</h2>
      <p className="text-sm">
        {c.kind}{c.confidence ? ` · AI confidence ${c.confidence}` : ""}{c.needsLink ? " · needs a link" : ""} · found {new Date(c.createdAt).toLocaleDateString()}
      </p>
      {c.summary && <p>{c.summary}</p>}
      {c.sightings.length > 0 && (
        <ul className="my-2 list-disc pl-5 text-sm">
          {c.sightings.map((s, i) => (
            <li key={i}>
              {s.source}{s.spottedBy ? ` (spotted by ${s.spottedBy})` : ""}: {s.excerpt ?? ""} {s.link && <a href={s.link} target="_blank" rel="noopener noreferrer" className="underline">source</a>}
            </li>
          ))}
        </ul>
      )}
      {c.similar.length > 0 && <p className="text-sm font-semibold">Looks like: {c.similar.map((s) => s.title).join(", ")} (use Merge below)</p>}
      <div className="my-3 grid gap-3 sm:grid-cols-2">
        <label>Title<input className={field} value={f.title} onChange={set("title")} /></label>
        <label>Event link<input className={field} value={f.url} onChange={set("url")} placeholder="https://" /></label>
        <label>Kind<select className={field} value={f.kind} onChange={set("kind")}>{["HACKATHON", "GRANT", "BOUNTY", "OTHER"].map((k) => <option key={k}>{k}</option>)}</select></label>
        <label>Organizer<input className={field} value={f.organizer} onChange={set("organizer")} /></label>
        <label>Starts<input type="date" className={field} value={f.startsAt} onChange={set("startsAt")} /></label>
        <label>Ends<input type="date" className={field} value={f.endsAt} onChange={set("endsAt")} /></label>
        <label>Registration closes<input type="date" className={field} value={f.registrationEndsAt} onChange={set("registrationEndsAt")} /></label>
        <label>Submissions close<input type="date" className={field} value={f.submissionEndsAt} onChange={set("submissionEndsAt")} /></label>
        <label>Prize<input className={field} value={f.prizeText} onChange={set("prizeText")} /></label>
        <label>Location<input className={field} value={f.location} onChange={set("location")} /></label>
        <label>Team size cap (empty: the setting)<input type="number" min={1} max={20} className={field} value={f.teamMax} onChange={set("teamMax")} /></label>
      </div>
      <button disabled={busy} className="min-h-11 rounded border px-4 font-semibold" onClick={() => act({ action: "edit", id: c.id, patch: patch() }, () => "Saved.")}>Save changes</button>

      <fieldset className="my-4 rounded border p-3">
        <legend className="px-1 font-semibold">Approve</legend>
        {data.flags.pingRoleAllowlist.length > 0 ? (
          <div className="mb-2 text-sm">Tag these roles on the Discord post:{" "}
            {data.flags.pingRoleAllowlist.map((r) => (
              <label key={r} className="mr-3"><input type="checkbox" checked={roles.includes(r)} onChange={(e) => setRoles(e.target.checked ? [...roles, r] : roles.filter((x) => x !== r))} /> role {r}</label>
            ))}
          </div>
        ) : <p className="text-sm">No roles are allowed to be tagged (set the allowlist in settings): the post will tag nobody.</p>}
        <label className="mr-4 text-sm"><input type="checkbox" checked={deadlineUnknown} onChange={(e) => setDeadlineUnknown(e.target.checked)} /> The submission deadline is not known</label>
        <label className="text-sm"><input type="checkbox" checked={postNow} onChange={(e) => setPostNow(e.target.checked)} /> Post to Discord now (a dry run while posting is off)</label>
        <div className="mt-2">
          <button disabled={busy || c.needsLink && !f.url} className="min-h-11 rounded border px-4 font-semibold" onClick={async () => {
            if (!(await act({ action: "edit", id: c.id, patch: patch() }, () => ""))) return;
            await act({ action: "approve", id: c.id, pingRoleIds: roles, deadlineUnknown, postNow }, (r) => `Approved (${String(r.slug)}).${postNote(r)}`);
          }}>Save and approve</button>
        </div>
      </fieldset>

      <div className="flex flex-wrap gap-3">
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional)" aria-label="Reject reason" className="min-h-11 rounded border px-2" />
        <button disabled={busy} className="min-h-11 rounded border px-4" onClick={() => act({ action: "reject", id: c.id, reason }, () => "Rejected.")}>Reject</button>
        <select value={mergeInto} onChange={(e) => setMergeInto(e.target.value)} aria-label="Merge into" className="min-h-11 rounded border px-2">
          <option value="">Merge into…</option>
          {mergeTargets.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
        </select>
        <button disabled={busy || !mergeInto} className="min-h-11 rounded border px-4" onClick={() => act({ action: "merge", id: c.id, intoId: mergeInto }, () => "Merged.")}>Merge</button>
      </div>
    </article>
  );
}

function ApprovedCard({ a, busy, act }: { a: Approved; busy: boolean; act: Act }) {
  const [open, setOpen] = useState(false);
  const [s, setS] = useState({ teamName: "", members: "", projectName: "", submissionUrl: "", repoUrl: "", demoUrl: "", result: "" });
  const set = (k: keyof typeof s) => (e: { target: { value: string } }) => setS({ ...s, [k]: e.target.value });
  const field = "min-h-11 w-full rounded border px-2";
  const uncertain = a.postError?.startsWith("uncertain:");
  return (
    <article className="my-6 rounded border p-4">
      <h2 className="text-xl font-bold">{a.slug ? <a className="underline" href={`/hackathons/${a.slug}`}>{a.title}</a> : a.title}</h2>
      <p className="text-sm">{a.postedAt ? `Posted ${new Date(a.postedAt).toLocaleDateString()}` : "Not posted"}{a.postError ? ` · ${a.postError}` : ""}{a.submissionEndsAt ? ` · submissions close ${a.submissionEndsAt.slice(0, 10)}` : ""}</p>
      <div className="flex flex-wrap gap-3 my-2">
        {!a.postedAt && !uncertain && <button disabled={busy} className="min-h-11 rounded border px-4" onClick={() => act({ action: "post", id: a.id }, (r) => (r.mode === "dry-run" ? `Not posted (${String(r.why)}). Recorded as a dry run:\n${(r.rendered as { content?: string } | undefined)?.content ?? ""}` : r.ok ? "Posted to Discord." : `Posting failed: ${String(r.reason)}`))}>Post to Discord</button>}
        {uncertain && (
          <>
            <button disabled={busy} className="min-h-11 rounded border px-4" onClick={() => act({ action: "resolvePost", id: a.id, reset: true }, () => "Cleared: you can post again (check Discord first).")}>I checked: nothing was posted</button>
            <button disabled={busy} className="min-h-11 rounded border px-4" onClick={() => { const id = window.prompt("Id of the message that was posted"); if (id) void act({ action: "resolvePost", id: a.id, messageId: id }, () => "Recorded."); }}>It was posted: enter its id</button>
          </>
        )}
        <button disabled={busy} className="min-h-11 rounded border px-4" onClick={() => act({ action: "reject", id: a.id, reason: "withdrawn after approval" }, () => "Moved to rejected.")}>Withdraw</button>
      </div>
      {a.teams.length > 0 && <ul className="text-sm">{a.teams.map((t) => <li key={t.id}>{t.name}: {t.projectName ?? "no project"} {t.confirmed ? "(confirmed)" : ""}</li>)}</ul>}
      <button className="min-h-11 underline" onClick={() => setOpen(!open)}>{open ? "Hide" : "Confirm a team's submission (counts for the Hack with PizzaDAO mission)"}</button>
      {open && (
        <div className="grid gap-3 sm:grid-cols-2">
          <label>Team name<input className={field} value={s.teamName} onChange={set("teamName")} /></label>
          <label>Project name<input className={field} value={s.projectName} onChange={set("projectName")} /></label>
          <label className="sm:col-span-2">Team members (Discord ids, one per line, the captain first)<textarea className={field} rows={3} value={s.members} onChange={set("members")} /></label>
          <label>Submission link<input className={field} value={s.submissionUrl} onChange={set("submissionUrl")} placeholder="https://" /></label>
          <label>Repo link (optional)<input className={field} value={s.repoUrl} onChange={set("repoUrl")} placeholder="https://" /></label>
          <label>Demo link (optional)<input className={field} value={s.demoUrl} onChange={set("demoUrl")} placeholder="https://" /></label>
          <label>Result (optional)<input className={field} value={s.result} onChange={set("result")} /></label>
          <div><button disabled={busy} className="min-h-11 rounded border px-4 font-semibold" onClick={() => act({ action: "confirmSubmission", hackathonId: a.id, teamName: s.teamName, projectName: s.projectName, memberDiscordIds: s.members.split(/\s+/).filter(Boolean), submissionUrl: s.submissionUrl, repoUrl: s.repoUrl, demoUrl: s.demoUrl, result: s.result }, () => "Submission confirmed.")}>Confirm submission</button></div>
        </div>
      )}
    </article>
  );
}
