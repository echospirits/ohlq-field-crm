import { prisma } from "../../lib/prisma";
import { operationsReport } from "../../lib/crm/operationsReport";
import { SectionHeading } from "../components/PageChrome";
import { DashboardBreakdown, DashboardMetrics } from "./AnalyticsDashboard";
export async function RelationshipReport({
  organizationId,
  start,
  end,
}: {
  organizationId: string;
  start: string;
  end: string;
}) {
  const r = await prisma.$transaction(
    (db) => operationsReport(db, organizationId, start, end),
    { isolationLevel: "RepeatableRead", timeout: 30000 },
  );
  const money = (v: number) =>
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0,
    }).format(v);
  return (
    <section className="relationship-report" aria-label="Relationship execution and Pipeline estimates">
      <SectionHeading title="Relationship execution & Pipeline estimates"
        description={`Execution across all accounts and products · ${start}–${end} UTC. Pipeline and territories show their current state. Sales filters do not apply.`}
        actions={<a className="button secondary" href={`/analytics/export?report=relationships&preset=custom&start=${start}&end=${end}`}>
          Export relationship report CSV
        </a>}
      />
      {r.truncated ? <p className="analytics-warning" role="status">Partial snapshot: first 5,000 status-bearing accounts.</p> : null}
      <DashboardMetrics label="Pipeline estimates" metrics={[
        { label: 'Open Pipeline accounts', value: r.forecast.accounts.toLocaleString('en-US') },
        { label: 'Estimated value', value: money(r.forecast.unweighted) },
        { label: 'Probability-weighted estimate', value: money(r.forecast.weighted) },
      ]} />
      <p>
        {r.forecast.valued} accounts have revenue estimates;{" "}
        {r.forecast.missingProbability} valued accounts have no probability and
        contribute no weighted estimate. These estimates are not observed
        revenue. Historical revenue forecast accuracy is unavailable because
        imported sales contain bottle quantities.
      </p>
      <div className="dashboard-panels">
        <section className="card dashboard-panel" aria-label="Execution by staff member">
          <header className="dashboard-panel-heading"><h2>Execution by staff member</h2></header>
          {r.staff.length ? (
            <div className="table-scroll" role="region" aria-label="Execution by staff member" tabIndex={0}>
              <table className="comparison-table">
                <thead>
                  <tr>
                    <th scope="col">Member</th>
                    <th scope="col" className="numeric">Physical visits</th>
                    <th scope="col" className="numeric">Team interactions</th>
                    <th scope="col" className="numeric">Completed Worklist</th>
                  </tr>
                </thead>
                <tbody>
                  {r.staff.map((s, i) => (
                    <tr key={i}>
                      <th scope="row">{s.name}</th>
                      <td className="numeric">{s.visits}</td>
                      <td className="numeric">{s.communications}</td>
                      <td className="numeric">{s.completed}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>No recorded execution in this date range.</p>
          )}
          <p className="field-note">Activity counts measure execution. The Sales following visits report shows observed purchase outcomes.</p>
        </section>
        <DashboardBreakdown title="Open Pipeline by territory" totalLabel="open accounts" items={r.territories.map(territory => ({
          label: territory.name, value: territory.accounts, note: `${money(territory.weighted)} weighted`,
        }))} />
      </div>
    </section>
  );
}
