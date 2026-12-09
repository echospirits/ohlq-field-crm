import { parseBooleanEnvironmentValue } from './appEnvironment';
import { ECHO_ORGANIZATION_ID } from './echoAccess';
import { normalizeOhlqLoadDates } from './ohlqLoadDates';

type ShadowRunner = (input: { organizationId: string; asOfDate: Date }) => Promise<{ status: string }>;
const shadowEnabledKey = 'RETAIL_PLACEMENT_SHADOW_ENABLED';

/**
 * Keep optional shadow processing separate from the receipts and status of the
 * required OHLQ import. An enabled run checks its own persisted source coverage.
 */
export async function runRetailPlacementShadowAfterImport({
  observationDate,
  env = process.env,
  logger = console,
  runShadow,
}: {
  observationDate: string;
  env?: Record<string, string | undefined>;
  logger?: Pick<Console, 'log' | 'error'>;
  runShadow?: ShadowRunner;
}) {
  try {
    if (parseBooleanEnvironmentValue(env[shadowEnabledKey], shadowEnabledKey) !== true) return;
    const [date] = normalizeOhlqLoadDates([observationDate]);
    const run = runShadow ?? (await import('./retailPlacementShadow')).runRetailPlacementShadow;
    const result = await run({ organizationId: ECHO_ORGANIZATION_ID, asOfDate: new Date(`${date}T00:00:00.000Z`) });
    logger.log(`Retail Placement shadow processing for ${date} ended with status ${result.status}.`);
  } catch {
    // Prisma and provider errors can include credentials or connection details.
    logger.error('Retail Placement shadow processing could not finish. Check the shadow configuration and persisted sources.');
  }
}
