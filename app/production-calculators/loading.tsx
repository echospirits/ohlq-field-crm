import { PageHeader } from '../components/PageChrome';

export default function Loading() {
  return <div role="status" aria-busy="true">
    <PageHeader title="Spirits calculators" />
    <p>Loading calculators…</p>
  </div>;
}
