import { requireUser } from '../../lib/auth';
import { requireFeatureForUser } from '../../lib/organizations';
import { PageHeader } from '../components/PageChrome';
import { CalculatorWorkspace } from './CalculatorWorkspace';
import './calculators.css';

export const metadata = { title: 'Spirits calculators' };

export default async function ProductionCalculatorsPage() {
  await requireFeatureForUser(await requireUser(), 'CORE_CRM');
  return <>
    <PageHeader title="Spirits calculators" />
    <CalculatorWorkspace />
  </>;
}
