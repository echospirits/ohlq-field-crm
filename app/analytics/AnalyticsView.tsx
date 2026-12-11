import Link from 'next/link';
import { EmptyState, SectionHeading } from '../components/PageChrome';
import { LiveFilterForm } from '../components/LiveFilterForm';
import { AnalyticsFilters } from './Filters';
import { DashboardBreakdown, DashboardMetrics, dashboardNumber, type DashboardMetric } from './AnalyticsDashboard';
import { AnalyticsTrendChart } from './AnalyticsTrendChart';
import { analyticsHref, analyticsRules, groupLabels, type AnalyticsResult, type Filters, type Product } from '../../lib/analytics/model';
import './analytics.css';

export type AnalyticsViewData = AnalyticsResult & { purchaseOutcomes?: ReturnType<typeof import('../../lib/analytics/outcomes').purchaseOutcomes>; availableProducts: Product[]; markets: string[] };
const number = (value: number | null) => value === null ? 'Unavailable' : value.toLocaleString();
export function AnalyticsView({ result: r, filters: f }: { result: AnalyticsViewData; filters: Filters }) {
  const accountLink = (group: string, patch: Partial<Filters> = {}) => analyticsHref(f, { view: 'accounts', group, page: 1, q: '', ...patch });
  const metric = (label: string, value: number | null, group?: string, note?: string): DashboardMetric => ({
    label, value: dashboardNumber(value), note, href: group && value !== null ? accountLink(group) : undefined,
  });
  const pageCount = Math.max(1, Math.ceil(r.filtered.length / 40));
  const page = Math.min(f.page, pageCount);
  const visible = r.filtered.slice((page - 1) * 40, page * 40);
  const bucketSize = Math.max(1, Math.ceil(r.trend.length / 12));
  const trend = Array.from({ length: Math.ceil(r.trend.length / bucketSize) }, (_, index) => {
    const days = r.trend.slice(index * bucketSize, (index + 1) * bucketSize);
    return {
      start: days[0].date,
      end: days[days.length - 1].date,
      quantity: days.some(day => day.quantity === null) ? null : days.reduce((sum, day) => sum + (day.quantity ?? 0), 0),
    };
  });
  const channelMix = r.channels.map(channel => ({
    label: `${channel.market} ${channel.channel === 'retail' ? 'Retail' : 'Restaurants'}`,
    value: channel.quantity,
    note: channel.days.at(-1) ? `Data through ${channel.days.at(-1)}` : 'No retained data',
  }));
  const visitOutcomes = [
    { label: 'Purchased after visit', value: r.groupCounts.after },
    { label: 'No purchase within 30 days', value: r.groupCounts.without },
    { label: 'Outcome not yet known', value: r.groupCounts.pending },
  ];

  return <div className="analytics-page">
    <AnalyticsFilters filters={f} products={r.availableProducts} markets={r.markets} />
    <div className="analytics-coverage" role="status">
      <strong>{r.currentCoverage.complete ? 'Complete sales coverage' : r.currentCoverage.covered ? 'Partial sales coverage' : 'Sales coverage unavailable'}</strong>
      <span>{r.currentCoverage.covered} of {r.currentCoverage.expected} days covered by every selected source. {r.currentCoverage.complete ? '' : 'Observed totals may understate the selected period.'}</span>
      {f.comparison !== 'none' && !r.canCompare ? <span>Comparison requires complete, equal-length coverage in both periods.</span> : null}
    </div>
    {r.warnings.map(warning => <p className="analytics-warning" key={warning}>{warning}</p>)}
    {f.view === 'sales' ? <>
      <DashboardMetrics label="Sales summary" metrics={[
        metric('Bottles observed', r.quantity, undefined, r.previousQuantity !== null && r.quantity !== null
          ? `${new Intl.NumberFormat('en-US', { signDisplay: 'exceptZero' }).format(r.quantity - r.previousQuantity)} vs. ${f.comparison === 'year' ? 'prior year' : 'previous period'} (${number(r.previousQuantity)})`
          : 'Net bottles, including corrections'),
        metric('Purchasing accounts', r.groupCounts.purchasing, 'purchasing', 'Linked accounts with a positive purchase'),
        metric('First observed purchases', r.groupCounts.new, 'new', 'First known in retained history'),
        metric('Lapsed buyers', r.groupCounts.lapsed, 'lapsed', `Purchased in ${analyticsRules.lapseDays} days, with none in the last ${analyticsRules.recentPurchaseDays}`),
      ]} />
      <div className="dashboard-panels">
        <AnalyticsTrendChart title="Sales trend" description="Observed bottles by period. Gaps indicate unavailable coverage."
          periods={trend} series={[{ label: 'Bottles', values: trend.map(bucket => bucket.quantity) }]} />
        <DashboardBreakdown title="Sales by channel" items={channelMix} totalLabel="bottles" share={r.currentCoverage.complete && r.currentCoverage.comparable} />
      </div>
      <section className="card"><SectionHeading title="Sales by product" description="Linked purchasing accounts · selected period" actions={<a className="button secondary" href={analyticsHref(f, { group: 'all', q: '', page: 1 }, '/analytics/export') + '&report=products'}>Export products CSV</a>} />
        <nav className="analytics-pagination" aria-label="Sort products"><Link href={analyticsHref(f, { sort: 'quantity' })}>Sort by bottles</Link><Link href={analyticsHref(f, { sort: 'name' })}>Sort by name</Link></nav>
        <div className="analytics-table table-scroll" role="region" aria-label="Analytics comparison" tabIndex={0}><table className="comparison-table"><thead><tr><th>Product</th><th scope="col" className="numeric">Bottles observed</th><th scope="col" className="numeric">Purchasing accounts</th></tr></thead><tbody>{r.products.map(p => <tr key={p.key}><td data-label="Product"><Link href={accountLink('purchasing', { product: p.key })}>{p.name}</Link><small>{p.code} · {p.market}</small></td><td className="numeric" data-label="Bottles observed">{number(p.quantity)}</td><td className="numeric" data-label="Purchasing accounts">{p.accounts === null ? 'Unavailable' : <Link href={accountLink('purchasing', { product: p.key })}>{number(p.accounts)} accounts ↗</Link>}</td></tr>)}</tbody></table></div>
        {!r.products.length ? <EmptyState title="No matching products" description="Clear the product or market filter, or review your Organization products." action={<Link href="/analytics">Clear filters</Link>} /> : null}
      </section>
      {r.quantity !== null ? <section className="card"><SectionHeading title="Product distribution" />
        <DashboardMetrics label="Product distribution" metrics={[
          metric('One product purchased', r.groupCounts.single, 'single'),
          metric('Multiple products purchased', r.groupCounts.multiple, 'multiple'),
        ]} />
        <p className="muted">Uses the current product selection. Retail accounts and restaurant buyers are distinct account types.</p>
      </section> : null}
    </> : null}
    {f.view === 'accounts' ? <>
      <DashboardMetrics label="Account performance summary" metrics={[
        metric('Purchasing accounts', r.groupCounts.purchasing, 'purchasing'),
        metric('Growing accounts', r.groupCounts.growing, 'growing', 'More bottles than in the comparison period'),
        metric('Declining accounts', r.groupCounts.declining, 'declining', 'Fewer bottles than in the comparison period'),
        metric('Purchasing with no recent visit', r.groupCounts.untouched, 'untouched', `No visit in ${analyticsRules.recentVisitDays} days`),
      ]} />
      <div className="dashboard-panels">
        <DashboardBreakdown title="Top accounts by observed bottles" totalLabel="bottles" share={false}
          items={r.filtered.filter(account => account.quantity !== null)
            .sort((left, right) => (right.quantity ?? 0) - (left.quantity ?? 0)).slice(0, 5)
            .map(account => ({ key: account.key, label: account.name, value: account.quantity }))} />
        <DashboardBreakdown title="Products purchased per account" totalLabel="purchasing accounts" items={[
          { label: 'One product', value: r.groupCounts.single },
          { label: 'Multiple products', value: r.groupCounts.multiple },
        ]} />
      </div>
    </> : null}
    {f.view === 'activity' ? <>
      <DashboardMetrics label="CRM activity summary" metrics={[
        metric('Visits logged', r.visits),
        metric('Accounts visited', r.visitedAccounts),
        metric('Visit follow-ups completed', r.followups),
        metric('Opportunities created', r.opportunitiesCreated),
        metric('Opportunities completed', r.opportunitiesCompleted),
      ]} />
      <div className="dashboard-panels">
        <section className="card dashboard-panel">
          <SectionHeading title="Sales following visits" description="Same-day purchases are excluded because sales have no transaction time. The report shows timing and cannot establish causation." />
          <DashboardMetrics label="Visit outcomes" metrics={[
            metric(visitOutcomes[0].label, visitOutcomes[0].value, 'after', 'Within 30 days, through the selected end date'),
            metric(visitOutcomes[1].label, visitOutcomes[1].value, 'without', 'Fully observed follow-up windows'),
            metric(visitOutcomes[2].label, visitOutcomes[2].value, 'pending', 'Open window or incomplete sales history'),
          ]} />
        </section>
        <DashboardBreakdown title="Visit outcome mix" items={visitOutcomes} totalLabel="accounts" />
      </div>
    </> : null}
    {f.view !== 'sales' ? <section className="card">
      <SectionHeading title={f.view === 'activity' ? 'Account activity & performance' : 'Sales by account'} count={r.filtered.length} description="Open work: current · activity: selected period" actions={<a className="button secondary" href={analyticsHref(f, {}, '/analytics/export')}>Export current results</a>} />
      <LiveFilterForm className="analytics-filter-grid" label="Filter account results" key={`${f.group}:${f.sort}:${f.q}`}><input type="hidden" name="page" value="1" /><label>Find an account<input type="search" name="q" defaultValue={f.q} placeholder="Name, city or ID" /></label><label>Account group<select name="group" defaultValue={f.group}>{Object.entries(groupLabels).map(([key, label]) => <option key={key} value={key} disabled={r.groupCounts[key] === null}>{label}{r.groupCounts[key] === null ? ' — unavailable' : ` (${r.groupCounts[key]})`}</option>)}</select></label><label>Sort<select name="sort" defaultValue={f.sort}><option value="quantity">Most bottles</option><option value="name">Account name</option><option value="change">Largest increase</option><option value="visits">Most visits</option></select></label></LiveFilterForm>
      {r.groupCounts[f.group] === null ? <p className="analytics-warning">This group needs more retained sales coverage. Choose another account group.</p> : null}
      {visible.length ? <div className="analytics-table table-scroll" role="region" aria-label="Analytics comparison" tabIndex={0}><table className="comparison-table"><thead><tr><th>Account</th><th scope="col" className="numeric">Bottles</th><th scope="col" className="numeric">Change</th><th scope="col" className="numeric">Products</th><th>Visits / open work</th><th>Following visit</th></tr></thead><tbody>{visible.map(a => <tr key={a.key}><td data-label="Account"><Link href={a.href}>{a.name} ↗</Link><small>{a.city ? `${a.city} · ` : ''}{a.market} · {a.channel}</small></td><td className="numeric" data-label="Bottles">{number(a.quantity)}</td><td className="numeric" data-label="Change">{number(a.change)}</td><td className="numeric" data-label="Products">{a.quantity === null ? 'Unavailable' : a.products.length}</td><td data-label="Visits / open work">{a.visits} visits · {a.openWork} open</td><td data-label="Following visit">{a.afterVisit ? <>{a.afterVisit}<small>{a.daysToPurchase} days · {a.purchaseKind}</small></> : a.groups.includes('without') ? 'No purchase in 30 days' : a.visits ? 'Not yet known' : 'No visit in period'}</td></tr>)}</tbody></table></div> : <EmptyState title="No matching accounts" description={r.currentCoverage.covered ? 'No accounts match this group and search. Try another group or clear the search.' : 'Sales history is unavailable for this selection. CRM activity may still be available; try All accounts or a recent date range.'} action={<Link href={analyticsHref(f, { group: 'all', q: '', page: 1 })}>Clear account filters</Link>} />}
      <nav className="analytics-pagination" aria-label="Account results pages">{page > 1 ? <Link href={analyticsHref(f, { page: page - 1 })}>← Previous</Link> : null}<span>Page {page} of {pageCount} · {r.filtered.length} results</span>{page < pageCount ? <Link href={analyticsHref(f, { page: page + 1 })}>Next →</Link> : null}</nav>
    </section> : null}
    {r.purchaseOutcomes ? <PurchaseContinuity outcomes={r.purchaseOutcomes} filters={f} /> : null}
    <details className="card analytics-definitions"><summary>Sources, definitions & limitations</summary>
      {r.coverage.length ? <ul>{r.coverage.map(source => <li key={`${source.market}:${source.channel}`}>
        {source.market} {source.channel} · {source.days.at(-1) ? `retained data through ${source.days.at(-1)}` : 'no retained data in this window'}
      </li>)}</ul> : null}
      <p>Ohio imports are daily sales despite the Annual Sales report name. Revenue is unavailable. Net bottles retain corrections; positive purchase observations determine distribution. Observed totals include each source’s available days; coverage counts days when every selected source is present. Retail restaurant totals are never added to account restaurant sales.</p>
      <p>History retention is unchanged. Last 7 Days, Last 30 Days and Last 12 Months end yesterday; to-date presets include today, which may not yet be imported. First observed purchases refer only to the retained observation window. Lapsed buyers require complete {analyticsRules.lapseDays}-day coverage, a purchase in that window and none in the last {analyticsRules.recentPurchaseDays} days. No recent visit means none in {analyticsRules.recentVisitDays} days.</p>
      <p>Visits and follow-ups are account-level, not product-specific. Product filters select subsequent sales. Follow-ups completed counts tasks originating as visit follow-ups; opportunities completed counts resolved or converted opportunities. Communication reach is unavailable.</p>
      <p>A purchase following any selected visit within {analyticsRules.followingVisitDays} days places the account in Purchased after visit. Otherwise, every selected visit needs a complete 30-day observation window to classify no subsequent purchase. The first observed qualifying relationship supplies days-to-purchase. Sales dates and CRM calendar dates use the source market timezone (Ohio: Eastern).</p>
      <p>All Markets combines only sources with comparable quantity units. Unsupported sources and missing import days are disclosed. Counts exclude ambiguous or unlinked sales identities. Exports include all filtered results, not just the visible page.</p>
      <Link href="/admin/data-status">View Data Status</Link>
    </details>
  </div>;
}


function PurchaseContinuity({ outcomes, filters }: {
  outcomes: NonNullable<AnalyticsViewData['purchaseOutcomes']>;
  filters: Filters;
}) {
  const coveredValue = (value: number) => outcomes.coveredAccounts ? value : null;
  return <section className="analytics-continuity" aria-label="Purchasing continuity and repeat observations">
    <SectionHeading title="Purchasing continuity & repeat observations"
      description={`${outcomes.coveredAccounts.toLocaleString('en-US')} linked accounts with complete coverage. Product, market, channel and dates apply across account groups.`}
      actions={<a className="button secondary" href={analyticsHref(filters, {}, '/analytics/export') + '&report=continuity'}>
        Export purchasing continuity CSV
      </a>}
    />
    <div className="dashboard-panels">
      <DashboardMetrics label="Purchasing continuity" metrics={[
        { label: 'Buyer retention', value: outcomes.retentionPercent === null ? 'Unavailable' : `${dashboardNumber(outcomes.retentionPercent)}%`,
          note: `${outcomes.retained} of ${outcomes.priorBuyers} previous-period buyers purchased in this period` },
        { label: 'First-to-repeat within 30 days', value: dashboardNumber(coveredValue(outcomes.repeated)),
          note: `${outcomes.cohort} fully observed first-purchase cohorts · ${outcomes.pending} still unknown` },
        { label: 'Returns after a 30-day gap', value: dashboardNumber(coveredValue(outcomes.recovered)) },
        { label: 'New account-product observations', value: dashboardNumber(coveredValue(outcomes.adoptions)) },
        { label: 'Mean observed purchase gap', value: outcomes.meanObservedCadenceDays === null
          ? 'Unavailable' : `${dashboardNumber(outcomes.meanObservedCadenceDays)} days` },
        { label: 'Positive bottles per purchase day', value: dashboardNumber(outcomes.averagePositiveBottlesPerPurchaseDay) },
      ]} />
      <DashboardBreakdown title="First-purchase outcomes" totalLabel="accounts" items={[
        { label: 'Repeat within 30 days', value: coveredValue(outcomes.repeated) },
        { label: 'No repeat within 30 days', value: coveredValue(outcomes.cohort - outcomes.repeated) },
        { label: 'Outcome still unknown', value: coveredValue(outcomes.pending) },
      ]} />
    </div>
    <details className="compact-details">
      <summary>Purchasing observation definitions and limits</summary>
      <p className="field-note">Daily reports cannot identify individual orders. First and new refer to retained history. Multiple items on one day are one purchase-day observation. Returns after a gap establish timing. Positive quantities exclude corrections for these metrics. The main sales totals include corrections. Incomplete coverage excludes affected accounts or intervals.</p>
    </details>
  </section>;
}
