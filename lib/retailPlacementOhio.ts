import { unstable_cache } from 'next/cache';
import { day, shiftDay } from './analytics/model';
import { retainedDays, type AnalyticsDb } from './analytics/ohio';
import { assertEchoOrganization } from './echoAccess';
import { ECHO_VENDOR_ID } from './ohlqSalesData';
import { normalizeOhlqId } from './ohlqWholesaleMatching';
import { catalogLiters, pricePer750 } from './opportunityAffinity';
import { prisma } from './prisma';

type ComparableStyle = 'BARREL_PROOF_BOURBON' | 'STANDARD_BOURBON' | 'SPICED_RUM' | 'UNFLAVORED_VODKA';

const targetStyles = new Map<string, ComparableStyle>([
  ['2802B', 'BARREL_PROOF_BOURBON'],
  ['2804B', 'STANDARD_BOURBON'],
  ['2806B', 'SPICED_RUM'],
  ['3135B', 'UNFLAVORED_VODKA'],
  ['5656L', 'UNFLAVORED_VODKA'],
]);

type VerifiedComparable = { itemCodes: readonly string[]; style: ComparableStyle; sourceUrl: string };

// Product and size identities verified against OHLQ or the distiller. An Ohio producer
// can make different styles and source products elsewhere, so never match a vendor name.
const verifiedOhioComparables: readonly VerifiedComparable[] = [
  {
    itemCodes: ['6539B'], style: 'BARREL_PROOF_BOURBON',
    sourceUrl: 'https://www.ohlq.com/liquor/whiskey/american/bourbon/middle-west-spirits-cask-strength-bourbon-whiskey',
  },
  {
    itemCodes: ['1211B'], style: 'BARREL_PROOF_BOURBON',
    sourceUrl: 'https://www.ohlq.com/liquor/whiskey/american/bourbon/middle-west-spirits-straight-bourbon-single-barrel-select',
  },
  {
    itemCodes: ['0997B'], style: 'BARREL_PROOF_BOURBON',
    sourceUrl: 'https://www.ohlq.com/liquor/whiskey/american/bourbon/black-diamond-bourbon-whiskey-121-barrel-proof',
  },
  {
    itemCodes: ['9296B'], style: 'BARREL_PROOF_BOURBON',
    sourceUrl: 'https://www.ohlq.com/liquor/whiskey/american/bourbon/toms-foolery-cask-bourbon',
  },
  {
    itemCodes: ['9520B'], style: 'BARREL_PROOF_BOURBON',
    sourceUrl: 'https://www.ohlq.com/liquor/whiskey/american/bourbon/watershed-distillery-uncut-unfiltered-bourbon',
  },
  {
    itemCodes: ['2073B'], style: 'STANDARD_BOURBON',
    sourceUrl: 'https://www.ohlq.com/liquor/whiskey/american/bourbon/cleveland-black-reserve',
  },
  {
    itemCodes: ['2082B'], style: 'STANDARD_BOURBON',
    sourceUrl: 'https://www.ohlq.com/liquor/whiskey/american/bourbon/cleveland-christmas-bourbon',
  },
  {
    itemCodes: ['9764B'], style: 'STANDARD_BOURBON',
    sourceUrl: 'https://www.ohlq.com/liquor/whiskey/american/bourbon/cleveland-wheat-penny-bourbon',
  },
  {
    itemCodes: ['8997B'], style: 'SPICED_RUM',
    sourceUrl: 'https://www.marchfirstbrands.com/spirits-catalog/stillwrights-spiced-rum',
  },
  {
    itemCodes: ['3381B'], style: 'SPICED_RUM',
    sourceUrl: 'https://www.ohlq.com/liquor/rum/spiced/gervasi-spiced-rum',
  },
  {
    itemCodes: ['2452B', '2452L', '2452D'], style: 'UNFLAVORED_VODKA',
    sourceUrl: 'https://www.ohlq.com/liquor/vodka/unflavored/buckeye-vodka',
  },
  {
    itemCodes: ['4254B', '4258B'], style: 'UNFLAVORED_VODKA',
    sourceUrl: 'https://westernreservedistillers.com/vodka/',
  },
  {
    itemCodes: ['9505B', '9505L'], style: 'UNFLAVORED_VODKA',
    sourceUrl: 'https://www.ohlq.com/liquor/vodka/unflavored/watershed-distillery-vodka',
  },
  {
    itemCodes: ['9755L'], style: 'UNFLAVORED_VODKA',
    sourceUrl: 'https://www.ohlq.com/liquor/vodka/unflavored/noble-cut-distillery-vohio-vodka',
  },
  {
    itemCodes: ['5365B'], style: 'UNFLAVORED_VODKA',
    sourceUrl: 'https://www.ohlq.com/ohlq-hub/news-and-lifestyle/meet-the-distiller/red-eagle-distillery',
  },
];

const windowDays = 30;
const priceRange = 0.3;
const comparisonLimit = 3;

// These receipts attest to statewide source days. Cache the expensive daily count
// check briefly across pages. The tenant's portfolio and the page's sales stay uncached.
const cachedRetainedDays = unstable_cache(
  (from: string, through: string) => retainedDays(prisma, 'retail', from, through),
  ['retail-placement-ohio-retained-days'],
  { revalidate: 300 },
);

export type RetailPlacementOhioPair = { agencyId: string; agencyNumber: string; itemCode: string };

export type RetailPlacementOhioComparison = {
  itemCode: string;
  itemName: string;
  retailBottles: number;
  equivalentBottles: number;
  price750: number;
  sourceUrl: string;
};

export type RetailPlacementOhioEvidence = {
  status: 'AVAILABLE' | 'NO_VERIFIED_SALES' | 'NO_COVERAGE' | 'PRICE_UNAVAILABLE' | 'UNSUPPORTED_STYLE';
  from: string | null;
  through: string | null;
  observedDays: number;
  windowDays: number;
  comparisons: RetailPlacementOhioComparison[];
};

type PricedComparable = Pick<RetailPlacementOhioComparison, 'itemCode' | 'itemName' | 'price750' | 'sourceUrl'> & {
  sizeFactor: number;
};

export const retailPlacementOhioKey = (agencyId: string, itemCode: string) => JSON.stringify([agencyId, itemCode]);

const round = (amount: number) => Math.round(amount * 100) / 100;

export async function loadRetailPlacementOhio({
  organizationId,
  asOfDate,
  pairs,
  db = prisma,
}: {
  organizationId: string;
  asOfDate: Date;
  pairs: readonly RetailPlacementOhioPair[];
  db?: AnalyticsDb;
}): Promise<Map<string, RetailPlacementOhioEvidence>> {
  assertEchoOrganization(organizationId);
  const result = new Map<string, RetailPlacementOhioEvidence>();
  const candidates = pairs.map((pair) => ({
    ...pair,
    key: retailPlacementOhioKey(pair.agencyId, pair.itemCode),
    agencyNumber: normalizeOhlqId(pair.agencyNumber),
    style: targetStyles.get(pair.itemCode),
  }));
  for (const candidate of candidates) {
    result.set(candidate.key, {
      status: candidate.style ? 'NO_COVERAGE' : 'UNSUPPORTED_STYLE',
      from: null,
      through: null,
      observedDays: 0,
      windowDays,
      comparisons: [],
    });
  }

  const supported = candidates.filter((candidate) => candidate.style && candidate.agencyNumber);
  if (!supported.length) return result;

  const styles = new Set(supported.map((candidate) => candidate.style));
  const references = verifiedOhioComparables.filter((product) => styles.has(product.style));
  const referenceCodes = references.flatMap((product) => product.itemCodes);
  const targetCodes = new Set(supported.map((candidate) => candidate.itemCode));
  const through = day(asOfDate);
  const from = shiftDay(through, -(windowDays - 1));
  const [catalog, portfolio, reportDays] = await Promise.all([
    db.ohlqBrandMasterItem.findMany({
      where: { itemCode: { in: [...targetCodes, ...referenceCodes] } },
      select: { itemCode: true, name: true, retailPrice: true, productVolume: true },
    }),
    db.organizationProduct.findMany({
      where: { organizationId, market: 'OH', externalItemCode: { in: referenceCodes }, status: { in: ['OWNED', 'REPRESENTED'] } },
      select: { externalItemCode: true },
    }),
    db === prisma ? cachedRetainedDays(from, through) : retainedDays(db, 'retail', from, through),
  ]);
  if (!reportDays.length) return result;

  const coverage = { from: reportDays[0], through: reportDays[reportDays.length - 1], observedDays: reportDays.length, windowDays };
  const byCode = new Map(catalog.map((product) => [product.itemCode, product]));
  const portfolioCodes = new Set(portfolio.map((product) => product.externalItemCode));
  const matchesByItem = new Map<string, PricedComparable[]>();
  for (const itemCode of targetCodes) {
    const target = byCode.get(itemCode);
    const targetPrice = pricePer750(target?.retailPrice, target?.productVolume);
    if (targetPrice === null) continue;

    const matches: PricedComparable[] = [];
    for (const reference of references) {
      if (reference.style !== targetStyles.get(itemCode)) continue;
      for (const referenceCode of reference.itemCodes) {
        if (portfolioCodes.has(referenceCode)) continue;
        const product = byCode.get(referenceCode);
        if (!product) continue;
        const price750 = pricePer750(product.retailPrice, product.productVolume);
        const size = catalogLiters(product.productVolume);
        if (price750 === null || size === null || Math.abs(price750 - targetPrice) > targetPrice * priceRange) continue;
        matches.push({ itemCode: referenceCode, itemName: product.name, price750, sizeFactor: size / 0.75, sourceUrl: reference.sourceUrl });
      }
    }
    matchesByItem.set(itemCode, matches);
  }

  const comparisonCodes = [...new Set([...matchesByItem.values()].flatMap((matches) => matches.map((match) => match.itemCode)))];
  const agencyNumbers = [...new Set(supported.flatMap((candidate) =>
    candidate.agencyNumber && matchesByItem.get(candidate.itemCode)?.length ? [candidate.agencyNumber] : []))];
  const sales = comparisonCodes.length && agencyNumbers.length
    ? await db.ohlqAnnualSalesRow.groupBy({
      by: ['agencyId', 'brand'],
      where: { agencyId: { in: agencyNumbers }, brand: { in: comparisonCodes }, vendor: { not: ECHO_VENDOR_ID }, reportDate: { in: reportDays.map((date) => new Date(date)) } },
      _sum: { retailBottlesSold: true },
    })
    : [];
  const salesByItem = new Map(sales.map((sale) => [retailPlacementOhioKey(sale.agencyId, sale.brand), sale._sum.retailBottlesSold ?? 0]));

  for (const candidate of supported) {
    const matches = matchesByItem.get(candidate.itemCode);
    const comparisons = (matches ?? []).flatMap(({ sizeFactor, ...match }) => {
      const retailBottles = salesByItem.get(retailPlacementOhioKey(candidate.agencyNumber ?? '', match.itemCode)) ?? 0;
      if (retailBottles <= 0) return [];
      return [{ ...match, retailBottles, equivalentBottles: round(retailBottles * sizeFactor), price750: round(match.price750) }];
    }).sort((a, b) => b.equivalentBottles - a.equivalentBottles || a.itemCode.localeCompare(b.itemCode)).slice(0, comparisonLimit);

    result.set(candidate.key, {
      ...coverage,
      status: matches === undefined ? 'PRICE_UNAVAILABLE' : comparisons.length ? 'AVAILABLE' : 'NO_VERIFIED_SALES',
      comparisons,
    });
  }

  return result;
}
