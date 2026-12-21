import { loadLocalEnvironmentFile } from '../lib/environmentFile';

const arg = (name: string) => { const index = process.argv.indexOf(name); return index >= 0 ? process.argv[index + 1] ?? '' : ''; };
async function main() {
  loadLocalEnvironmentFile('.env.local');
  loadLocalEnvironmentFile('.env');
  // Dynamic imports occur after loading explicit environment configuration.
  const { validateRuntimeEnvironment } = await import('../lib/appEnvironment');
  const runtime = validateRuntimeEnvironment();
  if (arg('--environment') !== 'production' || runtime.appEnvironment !== 'production' || !process.argv.includes('--apply')) {
    throw new Error('Pass --environment production and --apply against the verified production target.');
  }
  const from = arg('--from');
  const through = arg('--through');
  if (!!from !== !!through) throw new Error('Provide both --from and --through for a bounded backfill.');
  const { runToastReportingSync } = await import('../lib/toastReporting/sync');
  const { prisma } = await import('../lib/prisma');
  try {
    const receipt = await runToastReportingSync({ mode: from ? 'backfill' : 'hourly', from: from || undefined,
      through: through || undefined, venueKey: arg('--venue') || undefined, timeBudgetMs: 30 * 60_000 });
    console.log(JSON.stringify(receipt));
    if (receipt.errors) process.exitCode = 1;
  } finally { await prisma.$disconnect(); }
}
main().catch(() => { console.error('Toast reporting failed; verify environment, bounded dates, and the sanitized synchronization status.'); process.exitCode = 1; });
