import { SalesAccountType } from '@prisma/client';
import { SubmitButton } from '../components/SubmitButton';
import { TargetAccountControl } from '../components/TargetAccountControl';
import { updateAgencyOpportunity } from './actions';

export function AgencyOpportunitySecondaryActions({ agencyId, isTargeting, returnTo, opportunityId }: {
  agencyId: string;
  isTargeting: boolean;
  returnTo: string;
  opportunityId?: string | null;
}) {
  if (isTargeting && !opportunityId) return null;

  return <details className="compact-details intelligence-more-actions"><summary>More actions</summary>
    <div className="intelligence-secondary-actions">
      <TargetAccountControl accountType={SalesAccountType.AGENCY} externalAccountId={agencyId} isTargeting={isTargeting} returnTo={returnTo} />
      {opportunityId ? <>
        <form action={updateAgencyOpportunity}><input name="id" type="hidden" value={opportunityId}/><SubmitButton className="secondary compact-btn" name="action" value="snooze">Snooze 14d</SubmitButton></form>
        <details className="agency-focus-dismiss"><summary>Dismiss recommendation</summary><form action={updateAgencyOpportunity}><input name="id" type="hidden" value={opportunityId}/><select aria-label="Dismissal reason" name="reason" defaultValue="Not a fit"><option>Not a fit</option><option>Already handled</option><option>Wrong timing</option><option>Bad or missing data</option><option>Other</option></select><SubmitButton className="danger compact-btn" name="action" value="dismiss">Dismiss</SubmitButton></form></details>
      </> : null}
    </div>
  </details>;
}
