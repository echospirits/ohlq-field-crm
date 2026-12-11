import { PageHeader } from '../../components/PageChrome';

export default function FacebookAnalyticsLoading() {
  return <div className="analytics-workspace" aria-busy="true">
    <PageHeader title="Social Media Analytics" />
    <p role="status">Loading Facebook analytics…</p>
  </div>;
}
