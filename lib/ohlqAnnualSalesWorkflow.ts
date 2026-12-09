import os from 'os';
import path from 'path';
import { OhlqReportDataSource } from '@prisma/client';
import {
  importOhlqAnnualSalesByWholesaleCsv,
  importOhlqAnnualSalesCsv,
} from './ohlqAnnualSalesImport';
import { OHLQ_PERMANENT_SALES_VENDOR_ID, pruneOhlqAnnualSalesRows } from './ohlqAnnualSalesRetention';
import { runAgencyMarketIntelligenceAfterImport } from './agencyMarketIntelligenceService';
import { runOpportunityIntelligenceAfterImport } from './opportunityEngine';
import { runOhlqTenantInventoryWorkflow } from './ohlqTenantInventoryWorkflow';
import { runRetailPlacementShadowAfterImport } from './retailPlacementShadowImport';
import { toOhlqDateOnlyUtc } from './ohlqDataStatus';
import {
  downloadOhlqSharedSalesReports,
  getOhlqAgencyInventoryObservationDate,
  getOhlqAnnualSalesReportDate,
  type OhlqAnnualSalesDownloadOptions,
} from './ohlqAnnualSalesReport';
import {
  OHLQ_DATA_SOURCE_CONFIGS,
  recordOhlqReportRunCompleted,
  recordOhlqReportRunErrored,
  recordOhlqReportRunStarted,
} from './ohlqDataStatus';
import { getTenantConfig } from './tenantConfig';
import { reconcileAccountSalesStatusAfterImport } from './accountSalesStatus';
import { markWholesaleAssessmentSourceFailure } from './wholesaleAssessmentService';
import { retryOhlqSourceRead } from './ohlqSourceReadRetry';

type Logger = Pick<Console, 'error' | 'log'>;

export type OhlqAnnualSalesWorkflowOptions = {
  downloadOptions?: OhlqAnnualSalesDownloadOptions;
  logger?: Logger;
  reportDate?: string;
  deferIntelligence?: boolean;
  deferRetailPlacementShadow?: boolean;
};

const defaultDownloadOptions = (): OhlqAnnualSalesDownloadOptions => ({
  debugDir: path.join(os.tmpdir(), 'ohlq-playwright'),
  downloadDir: path.join(os.tmpdir(), 'ohlq-downloads'),
  headless: true,
  returnBuffer: true,
  useServerlessChromium: process.env.VERCEL === '1',
});

const sourceOrder = OHLQ_DATA_SOURCE_CONFIGS.map((config) => config.source).filter(
  (source) => source !== OhlqReportDataSource.AGENCY_INVENTORY_REPORT,
);

const safeMarkErrored = async ({
  completedSources,
  error,
  logger,
  reportDates,
}: {
  completedSources: Set<OhlqReportDataSource>;
  error: unknown;
  logger: Logger;
  reportDates: Map<OhlqReportDataSource, string>;
}) => {
  const pendingSources = sourceOrder.filter((source) => !completedSources.has(source));

  await Promise.all(
    pendingSources.map((source) =>
      recordOhlqReportRunErrored({ error, reportDate: reportDates.get(source)!, source }).catch((statusError) => {
        logger.error(`Unable to record OHLQ import error status for ${source}:`, statusError);
      }),
    ),
  );
  if (pendingSources.includes(OhlqReportDataSource.ANNUAL_SALES_SUMMARY_BY_WHOLESALE)) {
    await markWholesaleAssessmentSourceFailure({ reportDate: toOhlqDateOnlyUtc(reportDates.get(OhlqReportDataSource.ANNUAL_SALES_SUMMARY_BY_WHOLESALE)!) })
      .catch(statusError => logger.error('Unable to record wholesale assessment source freshness:', statusError));
  }
};

export async function runOhlqAnnualSalesWorkflow(options: OhlqAnnualSalesWorkflowOptions = {}) {
  const logger = options.logger ?? console;
  const tenantConfig = getTenantConfig();
  const reportDate = getOhlqAnnualSalesReportDate(options.reportDate).iso;
  const reportDates = new Map<OhlqReportDataSource, string>([
    [OhlqReportDataSource.ANNUAL_SALES_SUMMARY, reportDate],
    [OhlqReportDataSource.ANNUAL_SALES_SUMMARY_BY_WHOLESALE, reportDate],
  ]);
  const startedAt = Date.now();
  const completedSources = new Set<OhlqReportDataSource>();

  try {
    const starts = await Promise.allSettled(
      sourceOrder.map((source) => recordOhlqReportRunStarted({ reportDate: reportDates.get(source)!, source })),
    );
    const failedStart = starts.find((result) => result.status === 'rejected');
    if (failedStart?.status === 'rejected') throw failedStart.reason;
    const {
      annualSalesSummary: annualSalesDownload,
      annualSalesSummaryByWholesale: wholesaleDownload,
    } =
      await retryOhlqSourceRead(() => downloadOhlqSharedSalesReports({
        ...defaultDownloadOptions(),
        ...options.downloadOptions,
        logger,
        reportDate,
        returnBuffer: true,
      }));

    if (!annualSalesDownload.csvBuffer) {
      throw new Error('Annual Sales Summary CSV download completed, but no CSV buffer was returned for import.');
    }

    const native = annualSalesDownload.summaryNativeExport;
    if (process.env.APP_ENV === 'production' && (!native || native.scope !== 'COMPLETE_STATEWIDE')) {
      throw new Error('Production annual sales import requires validated statewide source evidence.');
    }
    const annualSalesImport = await importOhlqAnnualSalesCsv({
      evidence: process.env.APP_ENV === 'production' && native ? {
        native, requestReference: 'daily:' + (process.env.GITHUB_RUN_ID ?? native.acquiredAt),
      } : undefined,
      csv: annualSalesDownload.csvBuffer,
      reportDate: annualSalesDownload.reportDate,
    });

    await recordOhlqReportRunCompleted({
      downloadResult: annualSalesDownload,
      importResult: annualSalesImport,
      source: OhlqReportDataSource.ANNUAL_SALES_SUMMARY,
    });
    completedSources.add(OhlqReportDataSource.ANNUAL_SALES_SUMMARY);

    if (!wholesaleDownload.csvBuffer) {
      throw new Error(
        'Annual Sales Summary by Wholesale CSV download completed, but no CSV buffer was returned for import.',
      );
    }

    const wholesaleImport = await importOhlqAnnualSalesByWholesaleCsv({
      csv: wholesaleDownload.csvBuffer,
      reportDate: wholesaleDownload.reportDate,
    });
    logger.log(
      `Wholesale order reconciliation checked ${wholesaleImport.wholesaleOrderReconciliation.checkedOrders} outstanding order(s); ` +
        `auto-filed ${wholesaleImport.wholesaleOrderReconciliation.filedOrders}, ` +
        `flagged ${wholesaleImport.wholesaleOrderReconciliation.ambiguousOrderIds.length} ambiguous, and ` +
        `left ${wholesaleImport.wholesaleOrderReconciliation.stillOutstandingOrders} outstanding.`,
    );
    logger.log(
      `OHLQ ${tenantConfig.productLabel} purchase state updated ${wholesaleImport.echoPurchaseState.updatedAccounts} wholesale account(s); ` +
        `${wholesaleImport.echoPurchaseState.unmatchedPermitNumbers.length} permit number(s) were not matched.`,
    );

    await recordOhlqReportRunCompleted({
      downloadResult: wholesaleDownload,
      importResult: wholesaleImport,
      source: OhlqReportDataSource.ANNUAL_SALES_SUMMARY_BY_WHOLESALE,
    });
    completedSources.add(OhlqReportDataSource.ANNUAL_SALES_SUMMARY_BY_WHOLESALE);

    const accountSalesStatus = await reconcileAccountSalesStatusAfterImport({
      reportDate: toOhlqDateOnlyUtc(reportDate),
    });
    logger.log(`Account Sales Status moved ${accountSalesStatus.transitioned} tracked account(s) to Purchasing.`);

    if (options.deferIntelligence) {
      logger.log(`Sales reports for ${reportDate} imported; intelligence and retention will run after inventory.`);
    }
    const inventoryObservationDate = getOhlqAgencyInventoryObservationDate();
    let inventoryFailure: unknown = null;
    if (!options.deferIntelligence) {
      try { await runOhlqTenantInventoryWorkflow(); }
      catch (error) { inventoryFailure = error; logger.error('Inventory refresh failed; wholesale scoring will expose unverified availability.', error); }
    }
    if (!options.deferIntelligence && !options.deferRetailPlacementShadow) {
      await runRetailPlacementShadowAfterImport({ observationDate: inventoryObservationDate, logger });
    }
    const opportunityIntelligence = options.deferIntelligence ? null : await runOpportunityIntelligenceAfterImport({
      reportDate: toOhlqDateOnlyUtc(reportDate),
    });
    if (opportunityIntelligence) logger.log(
      `Wholesale intelligence evaluated ${opportunityIntelligence.intelligence.accountsEvaluated} accounts and persisted ${opportunityIntelligence.intelligence.persisted} current assessments. Inspect run source coverage separately.`,
    );

    const agencyMarketIntelligence = options.deferIntelligence ? null : await runAgencyMarketIntelligenceAfterImport({
      asOfDate: toOhlqDateOnlyUtc(reportDate),
    });
    if (agencyMarketIntelligence) logger.log(
      `Shadow Agency market intelligence refreshed ${agencyMarketIntelligence.profilesProcessed} profile(s) and ` +
        `${agencyMarketIntelligence.productFitsProcessed} product fit(s) with ${agencyMarketIntelligence.scoringVersion}.`,
    );

    if (inventoryFailure) throw inventoryFailure;
    const retention = options.deferIntelligence ? null : await pruneOhlqAnnualSalesRows({ reportDate });
    if (retention) logger.log(
      `OHLQ sales retention preserves Echo vendor ${OHLQ_PERMANENT_SALES_VENDOR_ID} without an age limit; ` +
        `all other vendors keep ${retention.retentionDays} day(s) from ${retention.cutoffDate}; ` +
        `deleted ${retention.deletedRows.annualSalesSummary} annual row(s) and ` +
        `${retention.deletedRows.annualSalesSummaryByWholesale} wholesale row(s).`,
    );
    return {
      ok: true,
      durationMs: Date.now() - startedAt,
      retention,
      accountSalesStatus,
      agencyMarketIntelligence,
      opportunityIntelligence,
      reports: {
        annualSalesSummary: {
          filename: annualSalesDownload.filename,
          importedRows: annualSalesImport.importedRows,
          parsedRows: annualSalesImport.parsedRows,
          reportDate: annualSalesDownload.reportDate,
          replacedRows: annualSalesImport.deletedRows,
          runDate: annualSalesDownload.runDate,
          skippedRows: annualSalesImport.skippedRows,
          sizeBytes: annualSalesDownload.sizeBytes,
        },
        annualSalesSummaryByWholesale: {
          filename: wholesaleDownload.filename,
          importedRows: wholesaleImport.importedRows,
          parsedRows: wholesaleImport.parsedRows,
          reportDate: wholesaleDownload.reportDate,
          replacedRows: wholesaleImport.deletedRows,
          runDate: wholesaleDownload.runDate,
          skippedRows: wholesaleImport.skippedRows,
          sizeBytes: wholesaleDownload.sizeBytes,
          updatedEchoPurchaseAccounts: wholesaleImport.echoPurchaseState.updatedAccounts,
        },
      },
    };
  } catch (error) {
    logger.error('OHLQ annual sales workflow failed, including any wholesale order reconciliation:', error);
    await safeMarkErrored({ completedSources, error, logger, reportDates });
    throw error;
  }
}
