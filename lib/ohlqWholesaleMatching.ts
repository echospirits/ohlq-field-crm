import type { Prisma } from '@prisma/client';
import { normalizeOhioWholesaleCity } from './ohioWholesaleCities';
import { normalizeOhlqAddressPart } from './ohlqAddressNormalization';

export { normalizeOhlqAddressPart } from './ohlqAddressNormalization';

export type OhlqWholesaleLookupAccount = {
  id?: string;
  address?: string | null;
  city?: string | null;
  licenseeId?: string | null;
  licenseeIds?: Array<string | { licenseeId: string | null } | null> | null;
  officialAccountId?: string | null;
  state?: string | null;
  zip?: string | null;
};

export type OhlqWholesaleSalesLookup = {
  licenseeMatchKeys: Set<string>;
  permitNumbers: Set<string>;
  primaryLicenseeId: string | null;
};

type AddressIdentity = {
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
};

export const normalizeOhlqId = (value: string | null | undefined) => {
  const normalized = String(value ?? '').trim().toUpperCase();
  return normalized || null;
};

const normalizeZip = (value: string | null | undefined) => {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.slice(0, 5) || null;
};

export const getOhlqAddressKey = (account: AddressIdentity) => {
  const address = normalizeOhlqAddressPart(account.address);
  if (!address) return null;

  const city = normalizeOhlqAddressPart(normalizeOhioWholesaleCity(account.city ?? null, account.state ?? 'OH'));
  const state = normalizeOhlqAddressPart(account.state) ?? 'OH';
  const zip = normalizeZip(account.zip);

  return [address, city, state, zip].filter(Boolean).join('|');
};

export const areOhlqAddressesSame = (left: AddressIdentity, right: AddressIdentity) => {
  const leftAddress = normalizeOhlqAddressPart(left.address);
  const rightAddress = normalizeOhlqAddressPart(right.address);

  if (!leftAddress || !rightAddress) return false;

  const addressesMatch = (() => {
    if (leftAddress === rightAddress) return true;

    const leftTokens = leftAddress.split(' ');
    const rightTokens = rightAddress.split(' ');
    const leftStreetNumbers = new Set(leftTokens.filter((token) => /^\d+$/.test(token)));
    const rightStreetNumbers = new Set(rightTokens.filter((token) => /^\d+$/.test(token)));
    const sharesStreetNumber = Array.from(leftStreetNumbers).some((number) => rightStreetNumbers.has(number));
    const leftStreetName = leftTokens.filter((token) => !/^\d+$/.test(token)).join(' ');
    const rightStreetName = rightTokens.filter((token) => !/^\d+$/.test(token)).join(' ');

    return Boolean(sharesStreetNumber && leftStreetName && leftStreetName === rightStreetName);
  })();

  if (!addressesMatch) return false;

  const leftZip = normalizeZip(left.zip);
  const rightZip = normalizeZip(right.zip);
  if (leftZip && rightZip) return leftZip === rightZip;

  const leftCity = normalizeOhlqAddressPart(normalizeOhioWholesaleCity(left.city ?? null, left.state ?? 'OH'));
  const rightCity = normalizeOhlqAddressPart(normalizeOhioWholesaleCity(right.city ?? null, right.state ?? 'OH'));
  const leftState = normalizeOhlqAddressPart(left.state) ?? 'OH';
  const rightState = normalizeOhlqAddressPart(right.state) ?? 'OH';

  return Boolean(leftCity && rightCity && leftCity === rightCity && leftState === rightState);
};

// Directory searches can use family stems. They never establish ownership of a sale.
export const normalizeOhlqLicenseeMatchKey = (value: string | null | undefined) => {
  const normalized = normalizeOhlqId(value);
  if (!normalized) return null;

  const withoutSuffix = normalized.replace(/-\d+$/, '');
  const compact = withoutSuffix.replace(/[^A-Z0-9]/g, '');
  const withoutLeadingZeroes = compact.replace(/^0+/, '');

  return withoutLeadingZeroes || compact || normalized;
};

export const getOhlqLicenseeMatchKeys = (value: string | null | undefined) => {
  const normalized = normalizeOhlqId(value);
  const canonical = normalizeOhlqLicenseeMatchKey(value);
  const compact = normalized?.replace(/[^A-Z0-9]/g, '') ?? null;
  const compactLocationStem =
    compact && /^\d+$/.test(compact) && compact.length >= 10 && /^00\d{2}$/.test(compact.slice(-4))
      ? compact.slice(0, -4).replace(/^0+/, '') || null
      : null;

  return Array.from(new Set([normalized, canonical, compactLocationStem].filter(Boolean) as string[]));
};

// One full permit identity per value. Only numeric padding and the OHLQ compact
// location format are interchangeable. A missing suffix is never a wildcard.
export function getSalesPermitKeys(value: string | null | undefined): string[] {
  const permit = normalizeOhlqId(value);
  if (!permit) return [];
  const segmented = permit.replace(/^(\d{6,})(00\d{2})$/, '$1-$2');
  return [segmented.split('-').map(part => /^\d+$/.test(part) ? part.replace(/^0+(?=\d)/, '') : part).join('-')];
}

// Substrings can fetch padded candidates. Only a full key can accept a row.
export function getSalesPermitSearchTokens(value: string | null | undefined): string[] {
  const [key] = getSalesPermitKeys(value);
  if (!key) return [];
  return [key.split('-')[0] || key];
}

export const licenseeIdsMatch = (left: string | null | undefined, right: string | null | undefined) => {
  const [key] = getSalesPermitKeys(left);
  return Boolean(key && key === getSalesPermitKeys(right)[0]);
};

const savedPermits = (account: OhlqWholesaleLookupAccount) => [
  account.licenseeId,
  ...(account.licenseeIds ?? []).map(value => typeof value === 'string' ? value : value?.licenseeId),
].map(normalizeOhlqId).filter((id): id is string => Boolean(id));

type PurchaseAccount = OhlqWholesaleLookupAccount & { id: string };
type DirectoryPermit = AddressIdentity & { licenseeId: string | null; name?: string | null; ownership?: string | null };

export const isTransientOhlqAccount = (name?: string | null, ownership?: string | null) =>
  /transient/i.test(name ?? '') || /transient/i.test(ownership ?? '');

const addressSelect = { address: true, city: true, state: true, zip: true } as const;
export const salesIdentitySelect = {
  id: true, licenseeId: true, licenseeIds: { select: { licenseeId: true } }, ...addressSelect,
} as const;

// Never use the directory's fuzzy street-number matching for sales. Keep every
// street, route and unit number and require an independent locality match.
function sameSalesAddress(left: AddressIdentity, right: AddressIdentity) {
  const street = normalizeOhlqAddressPart(left.address);
  if (!street || street !== normalizeOhlqAddressPart(right.address)) return false;
  const state = (value: string | null | undefined) => normalizeOhlqAddressPart(value) ?? 'OH';
  if (state(left.state) !== state(right.state)) return false;
  const a = normalizeZip(left.zip), b = normalizeZip(right.zip);
  if (a?.length === 5 && b?.length === 5) return a === b;
  const city = (value: AddressIdentity) =>
    normalizeOhlqAddressPart(normalizeOhioWholesaleCity(value.city ?? null, value.state ?? 'OH'));
  return Boolean(city(left) && city(left) === city(right));
}

const permitBase = (key: string) => key.match(/^(\d+)(?:-\d+)?$/)?.[1];

// Missing fields are unknown. Keep the known parts from each directory row so
// contradictory locations still block inference when the saved address is blank.
function salesAddressParts(value: AddressIdentity) {
  const zip = normalizeZip(value.zip);
  return [
    normalizeOhlqAddressPart(value.address),
    normalizeOhlqAddressPart(normalizeOhioWholesaleCity(value.city ?? null, value.state ?? 'OH')),
    normalizeOhlqAddressPart(value.state),
    zip?.length === 5 ? zip : null,
  ];
}

export function buildSalesPermitOwnerMap<T extends PurchaseAccount>(
  accounts: T[], directory?: DirectoryPermit[], checkedBases?: ReadonlySet<string>,
) {
  const owners = new Map<string, T | null>();
  for (const account of accounts) {
    for (const key of savedPermits(account).flatMap(getSalesPermitKeys)) {
      const owner = owners.get(key);
      // Ambiguous ownership stays unresolved regardless of input order.
      owners.set(key, owner === undefined || owner?.id === account.id ? account : null);
    }
  }
  // Without a directory lookup we only know about explicit permits.
  if (!directory) return owners;

  // Only a unique saved bare number can stand in for the first location.
  // Count every claimant, including addressless accounts and nested locations.
  const firstLocations = new Map<string, { account: T; parts: ReturnType<typeof salesAddressParts> }>();
  for (const [key, account] of owners) {
    if (!account || !/^\d+$/.test(key) || owners.has(`${key}-1`)) continue;
    if (checkedBases && !checkedBases.has(key)) continue;
    firstLocations.set(key, { account, parts: salesAddressParts(account) });
  }
  for (const [key, account] of owners) {
    const base = key.match(/^(\d+)(?:-\d+)+$/)?.[1];
    if (base && firstLocations.get(base)?.account.id !== account?.id) firstLocations.delete(base);
  }

  // An explicit permit (including a disputed one) always takes precedence.
  // Other suffix variations need the sales permit's own independent address.
  const families = new Map<string, Set<T>>();
  for (const account of accounts) {
    if (!account.address) continue;
    for (const key of savedPermits(account).flatMap(getSalesPermitKeys)) {
      const base = permitBase(key);
      if (!base || owners.get(key)?.id !== account.id) continue;
      if (!families.has(base)) families.set(base, new Set());
      families.get(base)!.add(account);
    }
  }
  const confirmed = new Map<string, T | null>();
  for (const record of directory) {
    // Older imports kept transient seller addresses. They can neither
    // confirm nor contradict a buyer's location. Keep the sale itself.
    if (isTransientOhlqAccount(record.name, record.ownership)) continue;
    const [key] = getSalesPermitKeys(record.licenseeId);
    if (!key) continue;
    const base = key.match(/^(\d+)(?:-\d+)*$/)?.[1];
    if (!base || (checkedBases && !checkedBases.has(base))) continue;
    const candidate = firstLocations.get(base);
    if (candidate) {
      for (const [index, value] of salesAddressParts(record).entries()) {
        if (!value) continue;
        if (candidate.parts[index] && candidate.parts[index] !== value) {
          firstLocations.delete(base);
          break;
        }
        candidate.parts[index] = value;
      }
    }
    if (owners.has(key) || !permitBase(key)) continue;
    const family = families.get(base);
    if (!family) continue;
    const matches = [...family].filter(account => sameSalesAddress(account, record));
    const previous = confirmed.get(key);
    const single = matches.length === 1 ? matches[0] : null;
    confirmed.set(key, previous === undefined || previous?.id === single?.id ? single : null);
  }
  for (const [key, account] of confirmed) if (account) owners.set(key, account);
  for (const [base, { account }] of firstLocations) owners.set(`${base}-1`, account);
  return owners;
}

export async function loadSalesPermitOwnerMap<T extends PurchaseAccount>(
  db: Prisma.TransactionClient, accounts: T[], permits?: string[],
) {
  const direct = buildSalesPermitOwnerMap(accounts);
  const families = new Set([...direct.keys()].map(permitBase).filter(Boolean));
  if (!families.size) return direct;
  const needed = permits && [...new Set(permits.flatMap(getSalesPermitKeys)
    .filter(key => !direct.has(key)).map(permitBase)
    .filter((base): base is string => Boolean(base && families.has(base))))];
  if (needed && !needed.length) return direct;

  // Account pages and small imports query by permit only. For statewide
  // batches, read the public directory once instead of thousands of ORs.
  const directory = await db.account.findMany({
    where: {
      type: 'BAR_RESTAURANT',
      ...(needed && needed.length <= 80
        ? { OR: needed.map(token => ({ licenseeId: { contains: token } })) }
        : { licenseeId: { not: null } }),
    },
    select: { licenseeId: true, name: true, ownership: true, ...addressSelect },
  });
  return buildSalesPermitOwnerMap(accounts, directory, needed && new Set(needed));
}

export async function findPurchaseOwners(db: Prisma.TransactionClient, permits: string[], searchPermits = permits) {
  if (!permits.length) return new Map<string, { id: string } | null>();
  const tokens = [...new Set(searchPermits.flatMap(getSalesPermitSearchTokens))];
  if (!tokens.length) return new Map<string, { id: string } | null>();
  const accounts = await db.wholesaleAccount.findMany({
    where: {
      mergedIntoId: null,
      OR: tokens.flatMap(token => {
        const licenseeId = { contains: token, mode: 'insensitive' as const };
        return [{ licenseeId }, { licenseeIds: { some: { licenseeId } } }];
      }),
    },
    select: salesIdentitySelect,
  });
  return loadSalesPermitOwnerMap(db, accounts, permits);
}

export function resolveOhlqWholesaleSalesLookup(account: OhlqWholesaleLookupAccount): OhlqWholesaleSalesLookup {
  const ids = savedPermits(account);
  return {
    licenseeMatchKeys: new Set(ids.flatMap(getSalesPermitKeys)),
    permitNumbers: new Set(ids),
    primaryLicenseeId: ids[0] ?? null,
  };
}

export const salesPermitMatchesLookup = (
  permitNumber: string | null | undefined,
  lookup: OhlqWholesaleSalesLookup,
) => getSalesPermitKeys(permitNumber).some(key => lookup.licenseeMatchKeys.has(key));

export function buildPermitNumberSearchConditions(lookup: OhlqWholesaleSalesLookup) {
  const tokens = new Set([...lookup.permitNumbers].flatMap(getSalesPermitSearchTokens));
  return [...tokens].map(token => ({
    permitNumber: { contains: token, mode: 'insensitive' },
  })) satisfies Prisma.OhlqAnnualSalesByWholesaleRowWhereInput[];
}
