import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { EditorialMasthead, EditorialPage, paperCard } from "@/app/ui/shared/Editorial";
import { prisma } from "@/app/lib/db";
import { toggleEnabled } from "@/app/lib/settings/toggles";
import { isUpcoming, publicHackathonWhere, sortUpcoming, toPublicHackathon, type PublicHackathon } from "@/app/lib/hackathons/view";
import { dayText } from "./format";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("hackathons");
  return { title: t("metaTitle"), description: t("metaDescription") };
}

async function load(): Promise<PublicHackathon[]> {
  const rows = await prisma.hackathon.findMany({ where: publicHackathonWhere, orderBy: { createdAt: "desc" }, take: 200 });
  return rows.map(toPublicHackathon);
}

function Card({ h, locale, t }: { h: PublicHackathon; locale: string; t: Awaited<ReturnType<typeof getTranslations>> }) {
  const start = dayText(h.startsAt, locale);
  const end = dayText(h.endsAt, locale);
  const submit = dayText(h.submissionEndsAt, locale);
  return (
    <li className={`${paperCard} p-5`}>
      <h3 className="font-display text-xl font-bold m-0">
        <Link href={`/hackathons/${h.slug}`} className="no-underline hover:underline">
          {h.title}
        </Link>
      </h3>
      {h.organizer && <p className="m-0 mt-1 text-sm text-foreground/70">{t("by", { organizer: h.organizer })}</p>}
      {h.summary && <p className="mt-3 mb-0 text-sm">{h.summary}</p>}
      <p className="mt-3 mb-0 text-sm text-foreground/80">
        {start && end ? t("dateRange", { start, end }) : (start ?? end ?? t("datesTba"))}
        {h.online ? ` · ${t("online")}` : h.location ? ` · ${h.location}` : ""}
        {h.prizeText ? ` · ${h.prizeText}` : ""}
      </p>
      {submit && <p className="mt-1 mb-0 text-sm font-semibold">{t("submitBy", { date: submit })}</p>}
    </li>
  );
}

export default async function HackathonsPage() {
  if (!(await toggleEnabled("hackathons.enabled"))) notFound();
  const [t, locale] = await Promise.all([getTranslations("hackathons"), getLocale()]);
  let all: PublicHackathon[] = [];
  let failed = false;
  try {
    all = await load();
  } catch {
    failed = true;
  }
  const now = new Date();
  const upcoming = sortUpcoming(all.filter((h) => isUpcoming(h, now)));
  const past = all.filter((h) => !isUpcoming(h, now)).slice(0, 30);
  return (
    <EditorialPage>
      <EditorialMasthead overline={t("overline")} title={t("title")} dek={t("dek")} />
      {failed && <p role="alert">{t("unavailable")}</p>}
      <section aria-labelledby="hk-upcoming">
        <h2 id="hk-upcoming" className="font-display text-2xl font-bold">
          {t("upcoming")}
        </h2>
        {upcoming.length === 0 && !failed ? (
          <p>{t("none")}</p>
        ) : (
          <ul className="grid gap-4 p-0 list-none sm:grid-cols-2">
            {upcoming.map((h) => (
              <Card key={h.slug} h={h} locale={locale} t={t} />
            ))}
          </ul>
        )}
      </section>
      {past.length > 0 && (
        <section aria-labelledby="hk-past" className="mt-10">
          <h2 id="hk-past" className="font-display text-2xl font-bold">
            {t("past")}
          </h2>
          <ul className="grid gap-4 p-0 list-none sm:grid-cols-2">
            {past.map((h) => (
              <Card key={h.slug} h={h} locale={locale} t={t} />
            ))}
          </ul>
        </section>
      )}
    </EditorialPage>
  );
}
