// Operator-only. The default preview is offline. Do not log file contents,
// paths, database errors or parser exceptions that could contain merchant data.
import { readFileSync, statSync } from 'node:fs';
import { getSafeDatabaseTarget, validateRuntimeEnvironment } from '../lib/appEnvironment';
import { ECHO_ORGANIZATION_ID } from '../lib/echoAccess';
import { checkImportTarget, checkReplacement, reconcileGroupon } from '../lib/experiences/grouponImport';
import { schema } from '../lib/experiences/model';

function read(path: string) {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw new Error();
  return readFileSync(path, 'utf8');
}
async function run(args: string[]) {
  const [payments, redemptions, controls, action] = args;
  if (!(args.length === 3 || (args.length === 4 && action))) {
    throw new Error();
  }
  const ledger = reconcileGroupon(read(payments), read(redemptions), JSON.parse(read(controls)));
  const value = JSON.stringify(ledger);
  if (!action) {
    process.stdout.write(value + '\n');
    return;
  }
  const runtime = validateRuntimeEnvironment();
  checkImportTarget(action, runtime.appEnvironment, getSafeDatabaseTarget(), runtime.baseUrl);
  const { prisma } = await import('../lib/prisma');
  try {
    const row = await prisma.experienceSnapshot.findUniqueOrThrow({
      where: { organizationId: ECHO_ORGANIZATION_ID },
    });
    const existing = schema.parse(row.payload);
    if (existing.today !== row.reportDay.toISOString().slice(0, 10)) throw new Error();
    checkReplacement(existing.groupon, ledger);
    const updated = await prisma.$executeRaw`
      UPDATE public."ExperienceSnapshot"
         SET "payload" = jsonb_set("payload", '{groupon}', ${value}::jsonb, true)
       WHERE "organizationId" = ${ECHO_ORGANIZATION_ID}
         AND "generatedAt" = ${row.generatedAt} AND "payload" = ${JSON.stringify(row.payload)}::jsonb
    `;
    if (updated !== 1) throw new Error();
    console.log('Groupon totals saved in ' + runtime.appEnvironment + ' through ' + ledger.through);
  } finally {
    await prisma.$disconnect();
  }
}

run(process.argv.slice(2)).catch(() => {
  console.error(
    'Import stopped. Check exports, statement controls and database target. See docs/product/experiences.md.',
  );
  process.exitCode = 1;
});
