"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { paperCard, pillInk, pillOutline } from "@/app/ui/shared/Editorial";
import { loginHrefFrom } from "@/app/lib/login-return";
import type { TeamsView } from "@/app/lib/hackathons/team-web";

const SKILLS = ["builder", "designer", "pm", "marketing", "any"] as const;
const field = "w-full rounded-md border border-[hsl(var(--rule-warm)/0.65)] bg-background px-3 py-2 text-base";

function Chip({ label, on, onClick }: { label: string; on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`min-h-11 px-3 rounded-full text-sm font-semibold border cursor-pointer ${on ? "bg-foreground text-background border-foreground" : "bg-card border-[hsl(var(--rule-warm)/0.65)]"}`}
    >
      {label}
    </button>
  );
}

/** Team forming on a hackathon page: "I'm in", the teams, and the forms. Shown only while teams are on. */
export default function TeamsPanel({ slug }: { slug: string }) {
  const t = useTranslations("hackathons.teams");
  const [view, setView] = useState<TeamsView | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [skills, setSkills] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: "", pitch: "", open: true, lookingFor: [] as string[] });

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/hackathons/${slug}/teams`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const v = (await res.json()) as TeamsView;
      setView(v);
      setFailed(false);
      if (v.me?.interest) {
        setSkills(v.me.interest.skills);
        setNote(v.me.interest.note ?? "");
      }
    } catch {
      setFailed(true);
    }
  }, [slug]);

  useEffect(() => {
    void load();
  }, [load]);

  const call = async (url: string, method: string, body?: unknown) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) setError(data.error ?? t("failed"));
      await load();
      return res.ok;
    } catch {
      setError(t("failed"));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const teamAction = (id: string, action: string, extra: Record<string, unknown> = {}) => call(`/api/hackathons/${slug}/teams/${id}`, "POST", { action, ...extra });
  const toggle = (list: string[], s: string) => (list.includes(s) ? list.filter((x) => x !== s) : [...list, s]);

  if (failed) return <p role="alert">{t("unavailable")}</p>;
  if (!view) return <p className="text-sm text-foreground/70">{t("loading")}</p>;

  const me = view.me;
  const onTeam = !!me?.teamId;
  const skillLabel = (s: string) => t(`skill.${s}`);

  return (
    <section aria-labelledby="hk-teams" className="mt-10 grid gap-6">
      <h2 id="hk-teams" className="font-display text-2xl font-bold m-0">
        {t("title")}
      </h2>
      {error && (
        <p role="alert" className="m-0 font-semibold text-tomato-deep">
          {error}
        </p>
      )}

      {!view.signedIn ? (
        <p className="m-0">
          <Link href={loginHrefFrom(`/hackathons/${slug}`)} className={pillInk}>
            {t("logIn")}
          </Link>
        </p>
      ) : !view.open ? (
        <p className="m-0">{t("closed")}</p>
      ) : !view.member ? (
        <p className="m-0">
          <Link href="/join" className={pillInk}>
            {t("joinFirst")}
          </Link>
        </p>
      ) : (
        <div className={`${paperCard} p-5 grid gap-3`}>
          <p className="m-0 font-semibold">{me?.interest ? (me.interest.lookingForTeam ? t("youLooking") : t("youIn")) : t("areYouIn")}</p>
          <div className="flex flex-wrap gap-2" role="group" aria-label={t("skills")}>
            {SKILLS.map((s) => (
              <Chip key={s} label={skillLabel(s)} on={skills.includes(s)} onClick={() => setSkills(toggle(skills, s))} />
            ))}
          </div>
          <label className="grid gap-1 text-sm">
            {t("note")}
            <input className={field} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-3">
            <button type="button" disabled={busy} className={pillInk} onClick={() => call(`/api/hackathons/${slug}/interest`, "POST", { lookingForTeam: false, skills, note })}>
              {t("imIn")}
            </button>
            {!onTeam && (
              <button type="button" disabled={busy} className={pillOutline} onClick={() => call(`/api/hackathons/${slug}/interest`, "POST", { lookingForTeam: true, skills, note })}>
                {t("lookingForTeam")}
              </button>
            )}
            {me?.interest && (
              <button type="button" disabled={busy} className={pillOutline} onClick={() => call(`/api/hackathons/${slug}/interest`, "DELETE")}>
                {t("notIn")}
              </button>
            )}
          </div>
        </div>
      )}

      <div className="grid gap-4">
        <h3 className="font-display text-xl font-bold m-0">{t("teamsHeading", { count: view.teams.length })}</h3>
        {view.teams.length === 0 && <p className="m-0">{t("noTeams")}</p>}
        <ul className="grid gap-4 p-0 m-0 list-none sm:grid-cols-2">
          {view.teams.map((team) => {
            const mine = me?.teamId === team.id;
            const captain = me?.captainOf === team.id;
            const taking = team.status === "FORMING" || team.status === "ACTIVE";
            return (
              <li key={team.id} className={`${paperCard} p-5 grid gap-2`}>
                <p className="m-0 font-display text-lg font-bold">{team.name}</p>
                {team.pitch && <p className="m-0 text-sm">{team.pitch}</p>}
                <p className="m-0 text-sm text-foreground/75">
                  {t("size", { count: team.size })} · {team.open ? t("openTeam") : t("approvalTeam")}
                  {team.status === "SUBMITTED" ? ` · ${t("submitted")}` : ""}
                </p>
                {team.lookingFor.length > 0 && <p className="m-0 text-sm">{t("needs", { skills: team.lookingFor.map(skillLabel).join(", ") })}</p>}
                {team.members && (
                  <ul className="m-0 p-0 list-none flex flex-wrap gap-x-3 gap-y-1 text-sm">
                    {team.members.map((m, k) => (
                      <li key={m.discordId ?? `${m.memberId}-${k}`} className="flex items-center gap-2">
                        {m.memberId ? <Link href={`/profile/${m.memberId}`}>{m.name}</Link> : m.name}
                        {m.captain && <span className="text-foreground/70">({t("captain")})</span>}
                        {captain && !m.captain && m.discordId && (
                          <>
                            <button type="button" disabled={busy} className="underline text-xs min-h-11" onClick={() => teamAction(team.id, "transfer", { discordId: m.discordId })}>
                              {t("makeCaptain")}
                            </button>
                            <button type="button" disabled={busy} className="underline text-xs min-h-11" onClick={() => teamAction(team.id, "remove", { discordId: m.discordId })}>
                              {t("remove")}
                            </button>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {captain && team.requests && team.requests.length > 0 && (
                  <div className="grid gap-2">
                    <p className="m-0 text-sm font-semibold">{t("requests")}</p>
                    {team.requests.map((r) => (
                      <div key={r.discordId} className="flex flex-wrap items-center gap-2 text-sm">
                        <span>{r.name}</span>
                        <button type="button" disabled={busy} className={pillInk} onClick={() => teamAction(team.id, "accept", { discordId: r.discordId })}>
                          {t("accept")}
                        </button>
                        <button type="button" disabled={busy} className={pillOutline} onClick={() => teamAction(team.id, "decline", { discordId: r.discordId })}>
                          {t("decline")}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {view.member && view.open && (
                  <div className="flex flex-wrap gap-2">
                    {mine ? (
                      <button type="button" disabled={busy} className={pillOutline} onClick={() => teamAction(team.id, "leave")}>
                        {me?.status === "REQUESTED" ? t("cancelRequest") : t("leave")}
                      </button>
                    ) : (
                      taking &&
                      !onTeam && (
                        <button type="button" disabled={busy} className={pillInk} onClick={() => teamAction(team.id, "join")}>
                          {team.open ? t("join") : t("askToJoin")}
                        </button>
                      )
                    )}
                    {captain && (
                      <>
                        <button type="button" disabled={busy} className={pillOutline} onClick={() => teamAction(team.id, "settings", { open: !team.open })}>
                          {team.open ? t("makeApproval") : t("makeOpen")}
                        </button>
                        <button type="button" disabled={busy} className={pillOutline} onClick={() => window.confirm(t("withdrawConfirm")) && teamAction(team.id, "withdraw")}>
                          {t("withdraw")}
                        </button>
                      </>
                    )}
                  </div>
                )}
                {mine && me?.status === "REQUESTED" && <p className="m-0 text-sm">{t("waiting")}</p>}
              </li>
            );
          })}
        </ul>
      </div>

      {view.member && view.open && !onTeam && (
        <div className={`${paperCard} p-5 grid gap-3`}>
          {!creating ? (
            <p className="m-0">
              <button type="button" className={pillInk} onClick={() => setCreating(true)}>
                {t("startTeam")}
              </button>
            </p>
          ) : (
            <form
              className="grid gap-3"
              onSubmit={async (e) => {
                e.preventDefault();
                if (await call(`/api/hackathons/${slug}/teams`, "POST", form)) {
                  setCreating(false);
                  setForm({ name: "", pitch: "", open: true, lookingFor: [] });
                }
              }}
            >
              <label className="grid gap-1 text-sm">
                {t("teamName")}
                <input className={field} required minLength={2} maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </label>
              <label className="grid gap-1 text-sm">
                {t("pitch")}
                <textarea className={field} rows={3} maxLength={500} value={form.pitch} onChange={(e) => setForm({ ...form, pitch: e.target.value })} />
              </label>
              <div className="grid gap-1 text-sm">
                {t("lookingForSkills")}
                <div className="flex flex-wrap gap-2">
                  {SKILLS.map((s) => (
                    <Chip key={s} label={skillLabel(s)} on={form.lookingFor.includes(s)} onClick={() => setForm({ ...form, lookingFor: toggle(form.lookingFor, s) })} />
                  ))}
                </div>
              </div>
              <label className="flex items-center gap-2 text-sm min-h-11">
                <input type="checkbox" checked={form.open} onChange={(e) => setForm({ ...form, open: e.target.checked })} />
                {t("anyoneCanJoin")}
              </label>
              <div className="flex flex-wrap gap-3">
                <button type="submit" disabled={busy} className={pillInk}>
                  {t("create")}
                </button>
                <button type="button" className={pillOutline} onClick={() => setCreating(false)}>
                  {t("cancel")}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {view.looking && view.looking.length > 0 && (
        <div className="grid gap-3">
          <h3 className="font-display text-xl font-bold m-0">{t("lookingHeading")}</h3>
          <ul className="grid gap-3 p-0 m-0 list-none sm:grid-cols-2">
            {view.looking.map((h, k) => (
              <li key={`${h.memberId ?? "m"}-${k}`} className={`${paperCard} p-4 text-sm grid gap-1`}>
                <span className="font-semibold">{h.memberId ? <Link href={`/profile/${h.memberId}`}>{h.name}</Link> : h.name}</span>
                {h.skills.length > 0 && <span>{h.skills.map(skillLabel).join(", ")}</span>}
                {h.note && <span className="text-foreground/75">{h.note}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
