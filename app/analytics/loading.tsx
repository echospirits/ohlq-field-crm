import { PageHeader } from '../components/PageChrome';

export default function Loading() {
  return <section className="analytics-workspace" aria-busy="true">
    <PageHeader title="Analytics" />
    <p role="status">Loading sales coverage and account activity…</p>
    <div className="dashboard-metrics" aria-hidden="true">
      {['copper', 'patina', 'blue', 'violet'].map(tone => <div className="dashboard-metric dashboard-card-skeleton" data-tone={tone} key={tone} />)}
    </div>
  </section>;
}
