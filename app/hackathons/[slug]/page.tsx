import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { EditorialMasthead, EditorialPage, paperCard, pillInk } from "@/app/ui/shared/Editorial";
import { prisma } from "@/app/lib/db";
import { toggleEnabled } from "@/app/lib/settings/toggles";
import { publicHackathonWhere, toPublicHackathon } from "@/app/lib/hackathons/view";
import { teamsAvailable } from "@/app/lib/hackathons/teams";
import { dayText } from "../format";
import TeamsPanel from "./TeamsPanel";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };

async function find(slug: string) {
  if (!/^[a-z0-9-]{1,80}$/.test(slug)) return null;
  if (!(await toggleEnabled("hackathons.enabled"))) return null;
  const row = await prisma.hackathon.findFirst({ where: { ...publicHackathonWhere, slug } }).catch(() => null);
  return row ? toPublicHackathon(row) : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const h = await find((await params).slug);
  if (!h) return {};
  return { title: h.title, description: h.summary ?? undefined };
}

export default async function HackathonPage({ params }: Props) {
  const h = await find((await params).slug);
  if (!h) notFound();
  const [t, locale, teamsOn] = await Promise.all([getTranslations("hackathons"), getLocale(), teamsAvailable()]);
  const rows: Array<[string, string | null]> = [
    [t("starts"), dayText(h.startsAt, locale)],
    [t("ends"), dayText(h.endsAt, locale)],
    [t("registrationCloses"), dayText(h.registrationEndsAt, locale)],
    [t("submissionsClose"), dayText(h.submissionEndsAt, locale)],
    [t("where"), h.online ? t("online") : h.location],
    [t("prize"), h.prizeText],
  ];
  return (
    <EditorialPage>
      <EditorialMasthead overline={t("overline")} title={h.title} dek={h.organizer ? t("by", { organizer: h.organizer }) : undefined} />
      {h.summary && <p className="max-w-2xl">{h.summary}</p>}
      <dl className={`${paperCard} grid gap-3 p-5 sm:grid-cols-2`}>
        {rows
          .filter(([, v]) => !!v)
          .map(([label, v]) => (
            <div key={label}>
              <dt className="text-sm text-foreground/70">{label}</dt>
              <dd className="m-0 font-semibold">{v}</dd>
            </div>
          ))}
      </dl>
      <p className="mt-6 flex flex-wrap gap-3">
        <a href={h.url} target="_blank" rel="noopener noreferrer" className={pillInk}>
          {t("eventPage")}
        </a>
        <Link href="/hackathons" className="min-h-11 inline-flex items-center">
          {t("back")}
        </Link>
      </p>
      {teamsOn && <TeamsPanel slug={h.slug} />}
    </EditorialPage>
  );
}
