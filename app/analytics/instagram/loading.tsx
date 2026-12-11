import { PageHeader } from '../../components/PageChrome';

export default function InstagramInsightsLoading() {
  return <div className="analytics-workspace" aria-busy="true">
    <PageHeader title="Social Media Analytics" />
    <p role="status">Loading Social Media Analytics…</p>
  </div>;
}
