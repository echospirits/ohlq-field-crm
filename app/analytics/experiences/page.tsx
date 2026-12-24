import '../analytics.css';
import './experiences.css';
import { notFound } from 'next/navigation';
import { requireEchoAdminSession } from '../../../lib/auth';
import { requireFeatureForUser } from '../../../lib/organizations';
import { latestExperienceReport } from '../../../lib/experiences/service';
import { ExperienceReport } from './ExperienceReport';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const metadata = { title: 'Experiences' };

export default async function ExperiencesPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string | string[] }>;
}) {
  const { user } = await requireEchoAdminSession();
  if (user.role !== 'ADMIN') notFound();
  const { organizationId } = await requireFeatureForUser(user, 'ANALYTICS');
  const { period } = await searchParams;
  const data = await latestExperienceReport(organizationId);
  return <ExperienceReport data={data} period={period === 'mtd' || period === 'ytd' ? period : 'last'} />;
}
