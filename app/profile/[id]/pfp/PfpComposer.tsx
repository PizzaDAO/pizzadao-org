"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type Kind = "background" | "outfit" | "frame" | "accessory" | "badge";
type BaseKind = "static" | "discord" | "upload" | "mafia" | "restyle";
type OriginalBase = { kind: Exclude<BaseKind, "restyle">; url?: string | null };
interface Asset {
  id: number; name: string; kind: Kind; imageUrl: string; thumbUrl: string | null;
  defaultTransform: { x: number; y: number; scale: number; rotation: number } | null;
  unlocked: boolean; hint: string | null;
}
interface State {
  level: number;
  allowedBaseKinds: BaseKind[];
  memberName?: string;
  access: { allowed: boolean; minLevel: number; completed: number };
  // Locked state only: the missions still to finish, and the dough-ball review link (null = hidden).
  remaining?: { id: number; title: string; level: number; href?: string; pending?: boolean; rejected?: boolean }[];
  review?: { href: string; canVote: boolean; minLevel: number } | null;
  bases: { static: string | null; discord: string | null; mafia: string | null };
  current: { baseKind: BaseKind; baseUrl: string; composedUrl: string; layers: Layer[]; original: OriginalBase | null } | null;
  assets: Asset[];
  outfitOverlay: boolean;
  restyle: { enabled: boolean; perUnlock: number; dailyRemaining: number; blocked: string | null; usedByOutfit: Record<string, number> };
}
interface Layer { assetId: number; x: number; y: number; scale: number; rotation: number }

const KINDS: { kind: Kind; label: string }[] = [
  { kind: "background", label: "Backgrounds" },
  { kind: "outfit", label: "Outfits" },
  { kind: "frame", label: "Frames" },
  { kind: "accessory", label: "Accessories (up to 3)" },
  { kind: "badge", label: "Badges" },
];
const LIMIT: Record<Kind, number> = { background: 1, outfit: 1, frame: 1, accessory: 3, badge: 1 };
const LEFT_SHOWN = 10;
const FULL: Omit<Layer, "assetId"> = { x: 0.5, y: 0.5, scale: 1, rotation: 0 };

async function api(url: string, init?: RequestInit) {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

export function PfpComposer({ memberId }: { memberId: string }) {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [baseKind, setBaseKind] = useState<BaseKind>("static");
  const [uploadUrl, setUploadUrl] = useState<string | null>(null);
  const [layers, setLayers] = useState<Layer[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [savedUrl, setSavedUrl] = useState<string | null>(null);
  const [tab, setTab] = useState<"layers" | "dress">("layers");
  const [restyleUrl, setRestyleUrl] = useState<string | null>(null);
  const [original, setOriginal] = useState<OriginalBase | null>(null);
  const [candidate, setCandidate] = useState<{ url: string; from: OriginalBase; outfitId: number } | null>(null);
  const [generating, setGenerating] = useState<number | null>(null);
  // "Redraw portrait": the server picks the next unused variant; draws count against the member's 5 a day.
  const [redrawsLeft, setRedrawsLeft] = useState<number | null>(null);
  const [redrawLeft, setRedrawLeft] = useState<number | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<number | null>(null);

  const load = useCallback(async () => {
    try {
      const s: State = await api("/api/pfp/compose");
      setState(s);
      const allowed = s.allowedBaseKinds ?? ["mafia", "restyle"];
      const first = (["mafia", "static", "discord"] as const).find((k) => allowed.includes(k)) ?? "mafia";
      if (s.current) {
        // A saved picture built on a base that is no longer allowed stays as saved, but editing starts
        // from an allowed base.
        if (allowed.includes(s.current.baseKind)) {
          setBaseKind(s.current.baseKind);
          if (s.current.baseKind === "upload") setUploadUrl(s.current.baseUrl);
          if (s.current.baseKind === "restyle") {
            setRestyleUrl(s.current.baseUrl);
            setOriginal(s.current.original);
          }
        } else setBaseKind(first);
        setLayers(s.current.layers);
        setSavedUrl(s.current.composedUrl);
      } else setBaseKind(first);
    } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (!state) return <p className="text-foreground/60">{error ?? "Loading..."}</p>;

  async function removeSaved() {
    if (!window.confirm("Remove your saved PFP and go back to the original picture?")) return;
    setBusy(true); setError(null);
    try { await api("/api/pfp/compose", { method: "DELETE", headers: { "content-type": "application/json" }, body: "{}" }); setLayers([]); setSavedUrl(null); await load(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  async function generatePortrait(redraw = false) {
    const name = state?.memberName?.trim();
    if (!name) { setError("We could not find your mafia name. Set it on your profile first."); return; }
    setBusy(true); setError(null);
    try {
      const res = await fetch("/api/mafia-portrait", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(redraw ? { name, variant: 1, redraw: true } : { name, variant: 0 }),
      });
      if (res.status === 409 && redraw) { setRedrawsLeft(0); throw new Error("You have used all your redraws for this name."); }
      if (res.status === 429) throw new Error("You have used today's portraits. Try again tomorrow.");
      if (!res.ok) throw new Error("Portrait generation is not available right now. Try again later.");
      if (redraw) {
        const body = (await res.json().catch(() => null)) as { remaining?: number; redrawsLeft?: number } | null;
        setRedrawLeft(typeof body?.remaining === "number" ? body.remaining : null);
        setRedrawsLeft(typeof body?.redrawsLeft === "number" ? body.redrawsLeft : null);
      }
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  if (state.access && !state.access.allowed) {
    const { minLevel, completed } = state.access;
    const remaining = state.remaining ?? [];
    return (
      <section className="grid gap-3 rounded-[24px] border p-6 text-center" data-testid="pfp-locked">
        {state.current?.composedUrl && (
          <div className="mx-auto grid gap-2 justify-items-center" data-testid="pfp-locked-saved">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={state.current.composedUrl} alt="Your saved PFP" className="h-32 w-32 rounded-full border object-cover" />
            <button type="button" disabled={busy} onClick={removeSaved} className="text-sm underline">Remove</button>
            {error && <p role="alert" className="m-0 text-sm">{error}</p>}
          </div>
        )}
        <h2 className="m-0 text-2xl font-bold">Reach level {minLevel} to make your PFP</h2>
        <p className="m-0 text-foreground/70">You have completed level {completed} so far.</p>
        <div className="mx-auto h-2 w-full max-w-xs overflow-hidden rounded bg-foreground/10" role="progressbar" aria-valuemin={0} aria-valuemax={minLevel} aria-valuenow={Math.min(completed, minLevel)}>
          <div className="h-full bg-foreground" style={{ width: `${Math.min(100, (completed / Math.max(1, minLevel)) * 100)}%` }} />
        </div>
        {remaining.length > 0 ? (
          <div className="mx-auto grid w-full max-w-md gap-2 text-left" data-testid="pfp-whats-left">
            <h3 className="m-0 text-lg font-bold">What&apos;s left</h3>
            <ul className="m-0 grid list-none gap-1 p-0">
              {remaining.slice(0, LEFT_SHOWN).map((m) => (
                <li key={m.id} className="flex items-baseline gap-2">
                  <span aria-label={m.pending ? "Awaiting review" : m.rejected ? "Needs another try" : "Not done yet"} role="img">{m.pending ? "⏳" : m.rejected ? "↻" : "☐"}</span>
                  <a href={m.href ?? "/missions"} className="underline">{m.title}</a>
                  <span className="text-sm text-foreground/60">
                    Level {m.level}{m.pending ? " · awaiting review" : m.rejected ? " · needs another try" : ""}
                  </span>
                </li>
              ))}
            </ul>
            {remaining.length > LEFT_SHOWN && (
              <a href="/missions" className="text-sm underline">and {remaining.length - LEFT_SHOWN} more</a>
            )}
          </div>
        ) : (
          <p className="m-0 text-foreground/70">Finish the level {Math.min(minLevel, completed + 1)} missions to keep going.</p>
        )}
        <a href="/missions" className="mx-auto rounded border px-4 py-2 font-semibold underline">Go to missions</a>
        {state.review && (
          <p className="m-0 text-sm text-foreground/70" data-testid="pfp-locked-review">
            {state.review.canVote ? (
              <>While you work on it, <a href={state.review.href} className="underline">help pick the dough-ball look for new members</a>.</>
            ) : (
              `Once you reach level ${state.review.minLevel} you can vote on the dough-ball looks too.`
            )}
          </p>
        )}
      </section>
    );
  }
  const allowedKinds = state.allowedBaseKinds ?? ["mafia", "restyle"];

  const byId = new Map(state.assets.map((a) => [a.id, a]));
  const baseSrc = baseKind === "upload" ? uploadUrl : baseKind === "restyle" ? restyleUrl : state.bases[baseKind];
  // The picture a dress-up starts from: the original under a current dress-up, else the chosen base.
  const startBase: OriginalBase | null = baseKind === "restyle" ? original : { kind: baseKind, url: baseKind === "upload" ? uploadUrl : undefined };
  const startSrc = !startBase ? null : startBase.kind === "upload" ? startBase.url ?? null : state.bases[startBase.kind];
  const used = (kind: Kind) => layers.filter((l) => byId.get(l.assetId)?.kind === kind);

  function toggle(a: Asset) {
    if (!a.unlocked) return;
    setLayers((cur) => {
      if (cur.some((l) => l.assetId === a.id)) return cur.filter((l) => l.assetId !== a.id);
      const same = cur.filter((l) => byId.get(l.assetId)?.kind === a.kind);
      const rest = same.length >= LIMIT[a.kind] ? cur.filter((l) => l !== same[0]) : cur;
      return [...rest, { assetId: a.id, ...(movable(a.kind) ? { ...FULL, ...(a.defaultTransform ?? {}) } : FULL) }];
    });
    if (movable(a.kind)) setSelected(a.id);
  }

  function patch(id: number, p: Partial<Layer>) {
    setLayers((cur) => cur.map((l) => (l.assetId === id ? { ...l, ...p } : l)));
  }

  function onPointerMove(e: React.PointerEvent) {
    if (drag.current === null || !stage.current) return;
    const r = stage.current.getBoundingClientRect();
    patch(drag.current, {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    });
  }

  async function uploadBase(file: File) {
    setBusy(true); setError(null);
    try {
      const fd = new FormData();
      fd.set("file", file);
      const r = await api("/api/pfp/compose/upload", { method: "POST", body: fd });
      setUploadUrl(r.url); pickBase("upload");
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  async function save() {
    setBusy(true); setError(null);
    try {
      const r = await api("/api/pfp/compose", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          base: { kind: baseKind, url: baseKind === "upload" ? uploadUrl : baseKind === "restyle" ? restyleUrl : undefined },
          ...(baseKind === "restyle" ? { original } : {}),
          layers,
        }),
      });
      setSavedUrl(r.composedUrl);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  function pickBase(k: Exclude<BaseKind, "restyle">) {
    setBaseKind(k); setRestyleUrl(null); setOriginal(null); setCandidate(null);
  }

  async function dressUp(outfitId: number) {
    if (!startBase) return;
    setGenerating(outfitId); setError(null); setCandidate(null);
    try {
      const r = await api("/api/pfp/restyle", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ outfitId, base: { kind: startBase.kind, url: startBase.url ?? undefined } }),
      });
      setCandidate({ url: r.url, from: startBase, outfitId });
      setState((cur) => cur && {
        ...cur,
        restyle: { ...cur.restyle, dailyRemaining: r.dailyRemaining, usedByOutfit: { ...cur.restyle.usedByOutfit, [outfitId]: cur.restyle.perUnlock - r.outfitRemaining } },
      });
    } catch (e) { setError((e as Error).message); } finally { setGenerating(null); }
  }

  function useCandidate() {
    if (!candidate) return;
    setRestyleUrl(candidate.url); setOriginal(candidate.from); setBaseKind("restyle"); setCandidate(null);
  }

  function undoDressUp() {
    if (!original) return;
    setBaseKind(original.kind);
    if (original.kind === "upload") setUploadUrl(original.url ?? null);
    setRestyleUrl(null); setOriginal(null); setCandidate(null);
  }

  async function reset() {
    if (!window.confirm("Go back to your original picture?")) return;
    setBusy(true); setError(null);
    try { await api("/api/pfp/compose", { method: "DELETE", headers: { "content-type": "application/json" }, body: "{}" }); setLayers([]); setSavedUrl(null); await load(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const ordered = [...layers].sort((a, b) => order(byId.get(a.assetId)?.kind) - order(byId.get(b.assetId)?.kind));
  const sel = layers.find((l) => l.assetId === selected && movable(byId.get(l.assetId)?.kind));

  return (
    <div className="grid gap-5 md:grid-cols-[minmax(0,320px)_1fr]">
      <div className="grid gap-3 content-start">
        {/* Preview: background, base, accessories, frame, badge. Drag an outfit or accessory to move it. */}
        <div
          ref={stage}
          className="relative aspect-square w-full max-w-[320px] overflow-hidden rounded-[24px] border bg-foreground/5 touch-none"
          onPointerMove={onPointerMove}
          onPointerUp={() => { drag.current = null; }}
          onPointerLeave={() => { drag.current = null; }}
        >
          {ordered.filter((l) => byId.get(l.assetId)?.kind === "background").map((l) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={l.assetId} src={byId.get(l.assetId)!.imageUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
          ))}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {baseSrc && <img src={baseSrc} alt="Your picture" className="absolute inset-0 h-full w-full object-cover" />}
          {ordered.filter((l) => byId.get(l.assetId)?.kind !== "background").map((l) => {
            const a = byId.get(l.assetId)!;
            if (!movable(a.kind)) {
              // eslint-disable-next-line @next/next/no-img-element
              return <img key={l.assetId} src={a.imageUrl} alt="" className="pointer-events-none absolute inset-0 h-full w-full object-cover" />;
            }
            return (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={l.assetId}
                src={a.imageUrl}
                alt={a.name}
                draggable={false}
                onPointerDown={(e) => { (e.target as Element).setPointerCapture?.(e.pointerId); drag.current = l.assetId; setSelected(l.assetId); }}
                className="absolute cursor-grab select-none"
                style={{
                  left: `${l.x * 100}%`, top: `${l.y * 100}%`, width: `${l.scale * 100}%`, height: `${l.scale * 100}%`,
                  transform: `translate(-50%, -50%) rotate(${l.rotation}deg)`,
                  outline: l.assetId === selected ? "2px dashed hsl(var(--tomato))" : undefined,
                }}
              />
            );
          })}
        </div>

        {sel && (
          <div className="grid gap-2 text-sm">
            <label className="grid gap-1">Size
              <input type="range" min={0.2} max={2} step={0.02} value={sel.scale} onChange={(e) => patch(sel.assetId, { scale: Number(e.target.value) })} />
            </label>
            <label className="grid gap-1">Rotate
              <input type="range" min={-180} max={180} step={1} value={sel.rotation} onChange={(e) => patch(sel.assetId, { rotation: Number(e.target.value) })} />
            </label>
          </div>
        )}

        <div className="flex gap-2 flex-wrap">
          <button type="button" disabled={busy || !baseSrc} onClick={save} className="rounded border px-4 py-2 font-semibold disabled:opacity-50">
            {busy ? "Working..." : "Save"}
          </button>
          {savedUrl && <a href={`/api/pfp/${encodeURIComponent(memberId)}/download`} download="pizzadao-pfp.png" className="rounded border px-4 py-2 no-underline">Download</a>}
          {state.current && <button type="button" disabled={busy} onClick={reset} className="px-2 py-2 text-sm underline">Reset</button>}
        </div>
        {savedUrl && <p className="m-0 text-sm text-foreground/70">Saved. It shows across PizzaDAO. To use it on Discord: User Settings → Profiles → Change Avatar.</p>}
        {error && <p role="alert" className="m-0 rounded border border-tomato p-2 text-sm">{error}</p>}
      </div>

      <div className="grid gap-4 content-start">
        <section className="grid gap-2">
          <h2 className="m-0 text-lg font-bold">Base picture</h2>
          <div className="flex gap-2 flex-wrap">
            {([["static", "Current"], ["discord", "Discord"], ["mafia", "Mafia portrait"]] as const).filter(([k]) => allowedKinds.includes(k)).map(([k, label]) => (
              <button key={k} type="button" disabled={!state.bases[k]} onClick={() => pickBase(k)}
                aria-pressed={baseKind === k} className={`rounded border px-3 py-1 text-sm disabled:opacity-40 ${baseKind === k ? "font-bold border-foreground" : ""}`}>
                {label}
              </button>
            ))}
            {allowedKinds.includes("upload") && <label className="rounded border px-3 py-1 text-sm cursor-pointer">
              Upload
              <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" disabled={busy}
                onChange={(e) => e.target.files?.[0] && uploadBase(e.target.files[0])} />
            </label>}
          </div>
          {allowedKinds.includes("mafia") && state.bases.mafia && (
            <p className="m-0 text-sm" data-testid="pfp-redraw">
              <button type="button" disabled={busy || redrawsLeft === 0} onClick={() => generatePortrait(true)} className="font-semibold underline disabled:opacity-50">
                {busy ? "Drawing..." : "Redraw portrait"}
              </button>{" "}
              <span className="text-foreground/60">
                {redrawsLeft === 0 ? "No more redraws for this name." : redrawLeft !== null ? `${redrawLeft} left today.` : "Uses one of your 5 portraits a day."}
              </span>
            </p>
          )}
          {allowedKinds.includes("mafia") && !state.bases.mafia && (
            <p className="m-0 rounded border p-3 text-sm" data-testid="pfp-no-portrait">
              Your PFP starts from your AI mafia portrait, and you do not have one yet.{" "}
              <button type="button" disabled={busy} onClick={() => generatePortrait()} className="font-semibold underline disabled:opacity-50">
                {busy ? "Drawing..." : "Generate your mafia portrait"}
              </button>
            </p>
          )}
        </section>

        <div role="tablist" className="flex gap-2">
          {([["layers", "Layers"], ["dress", "Dress up"]] as const).map(([t, label]) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
              className={`rounded border px-3 py-1 text-sm ${tab === t ? "font-bold border-foreground" : ""}`}>{label}</button>
          ))}
        </div>

        {tab === "dress" && (
          <section className="grid gap-3">
            <h2 className="m-0 text-lg font-bold">Dress up</h2>
            {!state.restyle.enabled ? (
              <p className="m-0 text-foreground/60">Dress up is not available yet. Check back soon.</p>
            ) : (
              <>
                <p className="m-0 text-sm text-foreground/70">
                  Redraws your picture wearing an outfit you have unlocked. {state.restyle.dailyRemaining} {state.restyle.dailyRemaining === 1 ? "try" : "tries"} left today.
                  {state.restyle.blocked ? ` ${state.restyle.blocked}` : ""}
                </p>
                <p className="m-0 text-xs text-foreground/60">
                  Your picture is sent to OpenAI to generate the outfit. A try that fails does not use up your tries.
                </p>
                {generating !== null && <p role="status" className="m-0 text-sm">Dressing you up... this takes about a minute.</p>}
                <ul className="m-0 p-0 list-none grid grid-cols-3 sm:grid-cols-4 gap-2">
                  {state.assets.filter((a) => a.kind === "outfit").map((a) => {
                    const left = Math.max(0, state.restyle.perUnlock - (state.restyle.usedByOutfit[a.id] ?? 0));
                    const can = a.unlocked && left > 0 && state.restyle.dailyRemaining > 0 && !state.restyle.blocked && generating === null && !!startBase;
                    return (
                      <li key={a.id}>
                        <button type="button" disabled={!can} onClick={() => dressUp(a.id)} title={a.unlocked ? a.name : a.hint ?? "Locked"}
                          className={`w-full rounded-lg border p-1 text-left ${a.unlocked ? "" : "opacity-45 cursor-not-allowed"}`}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={a.thumbUrl ?? a.imageUrl} alt="" className={`aspect-square w-full rounded object-contain bg-foreground/5 ${a.unlocked ? "" : "grayscale"}`} />
                          <span className="block truncate text-xs mt-1">{a.name}</span>
                          <span className="block text-[11px] leading-tight text-foreground/70">
                            {a.unlocked ? `${left} ${left === 1 ? "try" : "tries"} left` : a.hint}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {candidate && (
                  <div className="grid gap-2">
                    <div className="grid grid-cols-2 gap-2">
                      <figure className="m-0 grid gap-1 text-xs text-center">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        {startSrc && <img src={startSrc} alt="Before" className="aspect-square w-full rounded-lg object-cover" />}
                        Before
                      </figure>
                      <figure className="m-0 grid gap-1 text-xs text-center">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={candidate.url} alt="After" className="aspect-square w-full rounded-lg object-cover" />
                        After
                      </figure>
                    </div>
                    <div className="flex gap-2">
                      <button type="button" onClick={useCandidate} className="rounded border px-4 py-2 font-semibold">Use this</button>
                      <button type="button" onClick={() => setCandidate(null)} className="px-2 py-2 text-sm underline">Discard</button>
                    </div>
                  </div>
                )}
                {baseKind === "restyle" && (
                  <button type="button" onClick={undoDressUp} className="justify-self-start rounded border px-3 py-1 text-sm">Undo dress up</button>
                )}
                <p className="m-0 text-xs text-foreground/60">Press Save to keep it. Frames, accessories and badges are added on top.</p>
              </>
            )}
          </section>
        )}

        {tab === "layers" && KINDS.filter((k) => k.kind !== "outfit" || state.outfitOverlay).map(({ kind, label }) => {
          const list = state.assets.filter((a) => a.kind === kind);
          if (list.length === 0) return null;
          return (
            <section key={kind} className="grid gap-2">
              <h2 className="m-0 text-lg font-bold">{label} <span className="text-sm font-normal text-foreground/50">{used(kind).length}/{LIMIT[kind]}</span></h2>
              <ul className="m-0 p-0 list-none grid grid-cols-3 sm:grid-cols-4 gap-2">
                {list.map((a) => {
                  const on = layers.some((l) => l.assetId === a.id);
                  return (
                    <li key={a.id}>
                      <button type="button" disabled={!a.unlocked} onClick={() => toggle(a)} aria-pressed={on}
                        title={a.unlocked ? a.name : a.hint ?? "Locked"}
                        className={`w-full rounded-lg border p-1 text-left ${on ? "border-foreground ring-2 ring-foreground/40" : ""} ${a.unlocked ? "" : "opacity-45 cursor-not-allowed"}`}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={a.thumbUrl ?? a.imageUrl} alt="" className={`aspect-square w-full rounded object-cover bg-foreground/5 ${a.unlocked ? "" : "grayscale"}`} />
                        <span className="block truncate text-xs mt-1">{a.name}</span>
                        {!a.unlocked && <span className="block text-[11px] leading-tight text-foreground/70">{a.hint}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
        {state.assets.length === 0 && <p className="m-0 text-foreground/60">Nothing to unlock yet. Check back soon.</p>}
      </div>
    </div>
  );
}

function movable(kind: Kind | undefined): boolean {
  return kind === "accessory" || kind === "outfit";
}

function order(kind: Kind | undefined): number {
  return ["background", "outfit", "accessory", "frame", "badge"].indexOf(kind ?? "accessory");
}
