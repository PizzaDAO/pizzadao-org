/**
 * Seed the "Hack with PizzaDAO" Anytime bonus mission (plans/pepperoni-60431.md; verifier hackathon_submitted in
 * app/lib/mission-verify/verifiers-activity.ts). It passes once a reviewer has confirmed a hackathon submission
 * for a team the member is on (HackathonTeam.confirmedAt).
 *
 *   node scripts/hackathons/seed-mission.ts
 *       dry run (default): prints what it would do, writes nothing.
 *   ... --apply
 *       inserts the mission INACTIVE with a reward of 0 (so nothing is paid and nothing shows to members).
 *       Idempotent: nothing is inserted when a hackathon_submitted mission already exists.
 *
 * To go live, set the bonus reward and turn it on in /admin/missions (the mission editor). Needs DATABASE_URL.
 * Run with Node 24.
 */
import { register } from 'node:module'

register('../members/alias-hooks.mjs', import.meta.url)

const TITLE = 'Hack with PizzaDAO'
const DESCRIPTION =
  'Join a PizzaDAO team for a hackathon, build a project and submit it. Checked automatically once a reviewer confirms your team\'s submission. Ask in the hackathons channel to find a team.'

async function main() {
  const apply = process.argv.includes('--apply')
  if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is not set'); process.exit(2) }
  const { prisma } = await import('../../app/lib/db.ts')
  try {
    console.log(apply ? 'Mode: --apply' : 'Mode: dry run (add --apply to write)')
    const existing = await prisma.mission.findFirst({ where: { verifierKey: 'hackathon_submitted' }, select: { id: true, level: true, index: true, isActive: true } })
    if (existing) {
      console.log(`hackathon_submitted mission already exists: id ${existing.id} (L${existing.level}.${existing.index}), active: ${existing.isActive}. Nothing to do.`)
      return
    }
    const last = await prisma.mission.findFirst({ where: { level: 0 }, orderBy: { index: 'desc' }, select: { index: true } })
    const row = {
      level: 0, index: (last?.index ?? -1) + 1, title: TITLE, description: DESCRIPTION, reward: 0, isActive: false, bonus: true, bonusReward: 0,
      verifierKey: 'hackathon_submitted', proofKind: 'NONE' as const,
    }
    console.log(`${apply ? 'Inserting' : 'Would insert'}:`, JSON.stringify(row))
    if (apply) {
      const created = await prisma.mission.create({ data: row, select: { id: true } })
      console.log(`Inserted mission ${created.id} (inactive, reward 0). Set its bonus reward and activate it in /admin/missions.`)
    }
  } finally {
    await (prisma as { $disconnect?: () => Promise<void> }).$disconnect?.()
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
