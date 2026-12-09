import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ECHO_ORGANIZATION_ID } from '../lib/echoAccess';
import { runRetailPlacementShadowAfterImport } from '../lib/retailPlacementShadowImport';

test('shadow processing is disabled unless explicitly enabled', async () => {
  for (const env of [{}, { RETAIL_PLACEMENT_SHADOW_ENABLED: 'false' }]) {
    await runRetailPlacementShadowAfterImport({
      observationDate: '2026-12-08',
      env,
      logger: { log: assert.fail, error: assert.fail },
      runShadow: async () => assert.fail('disabled processing attempted a write'),
    });
  }
});

test('enabled post-import shadow processing uses only Echo and the inventory observation date', async () => {
  const calls: unknown[] = [];
  const logs: string[] = [];
  await runRetailPlacementShadowAfterImport({
    observationDate: '2026-12-08',
    env: { RETAIL_PLACEMENT_SHADOW_ENABLED: 'true' },
    logger: { log: message => logs.push(message), error: assert.fail },
    runShadow: async input => {
      calls.push(input);
      return { status: 'WAITING_FOR_INVENTORY' };
    },
  });
  assert.deepEqual(calls, [{ organizationId: ECHO_ORGANIZATION_ID, asOfDate: new Date('2026-12-08') }]);
  assert.match(logs.join('\n'), /2026-12-08 ended with status WAITING_FOR_INVENTORY/);
});

test('shadow failure emits sanitized diagnostics and lets the core import continue', async () => {
  const errors: string[] = [];
  await runRetailPlacementShadowAfterImport({
    observationDate: '2026-12-08',
    env: { RETAIL_PLACEMENT_SHADOW_ENABLED: 'true' },
    logger: { log: assert.fail, error: message => errors.push(message) },
    runShadow: async () => { throw new Error('sensitive database details'); },
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /shadow processing could not finish/);
  assert.doesNotMatch(errors[0], /sensitive database details/);
});

test('deferred and direct import paths call the optional shadow before unrelated scoring or pruning', () => {
  const deferred = readFileSync('scripts/backfill-ohlq-annual-sales.ts', 'utf8');
  const direct = readFileSync('lib/ohlqAnnualSalesWorkflow.ts', 'utf8');
  const workflow = readFileSync('.github/workflows/ohlq-annual-sales.yml', 'utf8');
  const deferredHook = deferred.indexOf('await runRetailPlacementShadowAfterImport');
  const directHook = direct.indexOf('await runRetailPlacementShadowAfterImport');
  assert.ok(deferred.indexOf('if (intelligenceOnly)') < deferredHook && deferredHook < deferred.indexOf('await pruneOhlqAnnualSalesRows'));
  assert.ok(deferredHook < deferred.indexOf('await runOpportunityIntelligenceAfterImport'));
  assert.ok(direct.indexOf('await runOhlqTenantInventoryWorkflow') < directHook && directHook < direct.indexOf('await runOpportunityIntelligenceAfterImport'));
  assert.ok(directHook < direct.indexOf('await pruneOhlqAnnualSalesRows'));
  assert.match(direct, /if \(!options\.deferIntelligence && !options\.deferRetailPlacementShadow\) \{\s+await runRetailPlacementShadowAfterImport/);
  assert.match(deferred, /deferRetailPlacementShadow: reportDate !== latestReportDate/);
  const postImportJob = workflow.slice(workflow.indexOf('- name: Refresh post-import intelligence and retention'));
  assert.match(postImportJob, /OHLQ_OBSERVATION_DATE:.*import_inputs\.outputs\.observation_date/);
  assert.match(postImportJob, /RETAIL_PLACEMENT_SHADOW_ENABLED:.*vars\.RETAIL_PLACEMENT_SHADOW_ENABLED/);
  assert.match(postImportJob, /--intelligence-only/);
});
