import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  areOhlqAddressesSame,
  buildSalesPermitOwnerMap,
  getSalesPermitKeys,
  getOhlqLicenseeMatchKeys,
  licenseeIdsMatch,
  loadSalesPermitOwnerMap,
  normalizeOhlqLicenseeMatchKey,
  resolveOhlqWholesaleSalesLookup,
  salesPermitMatchesLookup,
} from '../lib/ohlqWholesaleMatching';

describe('OHLQ wholesale licensee matching', () => {
  it('matches sales permit variants with leading zeroes and location suffixes', () => {
    assert.equal(normalizeOhlqLicenseeMatchKey('00072045-1'), '72045');
    assert.equal(normalizeOhlqLicenseeMatchKey('72045'), '72045');
    assert.deepEqual(getOhlqLicenseeMatchKeys('00072045-2'), ['00072045-2', '72045']);
    assert.deepEqual(getOhlqLicenseeMatchKeys('98185250010'), ['98185250010', '9818525']);
    assert.equal(licenseeIdsMatch('98185250010', '9818525-0010'), true);
    assert.equal(licenseeIdsMatch('72045', '00072045-2'), false);
    assert.equal(licenseeIdsMatch('7643214-0010', '7643214-0020'), false);
    assert.equal(licenseeIdsMatch('7643214-0010', '07643214-1'), false);
  });

  it('matches one address within a multi-address licensed location', () => {
    assert.equal(
      areOhlqAddressesSame(
        { address: '4850 & 5350 W Powell Rd', city: 'Powell', state: 'OH', zip: '43065' },
        { address: '5350 West Powell Road', city: 'Powell', state: 'Ohio', zip: '43065-9001' },
      ),
      true,
    );
  });

  it('normalizes common address spelling differences for official account matching', () => {
    assert.equal(
      areOhlqAddressesSame(
        { address: '123 North Main Street', city: 'Columbus', state: 'OH', zip: '43215-1234' },
        { address: '123 N Main St.', city: 'COLUMBUS', state: 'Ohio', zip: '43215' },
      ),
      true,
    );
    assert.equal(
      areOhlqAddressesSame(
        { address: '985 W Sixth Avenue', city: 'Columbus', state: 'OH' },
        { address: '985 West 6th Ave', city: 'Columbus', state: 'OH' },
      ),
      true,
    );
  });

  it('cannot add address or official record aliases even at an identical street address', () => {
    const location = { address: '123 North Main Street', city: 'Columbus', state: 'OH', zip: '43215' };
    const lookup = resolveOhlqWholesaleSalesLookup({ ...location, licenseeId: '72045', officialAccountId: 'official-1' });
    assert.deepEqual([...lookup.permitNumbers], ['72045']);
    assert.equal(salesPermitMatchesLookup('00072045-2', lookup), false);
    assert.equal(salesPermitMatchesLookup('72045', lookup), true);
    assert.equal(resolveOhlqWholesaleSalesLookup({ ...location, officialAccountId: 'official-1' }).permitNumbers.size, 0);
  });

  it('uses only saved full permit aliases and preserves nested suffixes', () => {
    const lookup = resolveOhlqWholesaleSalesLookup({
      licenseeId: '72045', licenseeIds: [{ licenseeId: '00072045-1' }, { licenseeId: 'T40949003' }, '98185250010'],
    });
    assert.equal(lookup.primaryLicenseeId, '72045');
    assert.equal(salesPermitMatchesLookup('72045-01', lookup), true);
    assert.equal(salesPermitMatchesLookup('00072045-2', lookup), false);
    assert.equal(salesPermitMatchesLookup('00072045-1-1', lookup), false);
    assert.equal(salesPermitMatchesLookup('9818525-0010', lookup), true);
    assert.equal(salesPermitMatchesLookup('t40949003', lookup), true);
    assert.equal(salesPermitMatchesLookup('T40949003-1', lookup), false);
    assert.deepEqual(getSalesPermitKeys('003453100-01-0001'), ['3453100-1-1']);
    assert.deepEqual(getSalesPermitKeys(' '), []);
  });

  it('keeps the Cincinnati and Columbus Zoo permits distinct even when the directory has a shared family', () => {
    const cincinnati = resolveOhlqWholesaleSalesLookup({
      address: '3400 VINE ST', city: 'CINCINNATI', licenseeId: '7643214-0020',
      licenseeIds: [{ licenseeId: '7990815' }], state: 'OH', zip: '45220',
    });
    const columbus = { address: '4850 & 5350 W POWELL RD', city: 'POWELL', licenseeId: '7643214-0010', state: 'OH', zip: '43065' };
    for (const lookup of [cincinnati, resolveOhlqWholesaleSalesLookup(columbus)]) {
      assert.equal(lookup.permitNumbers.has('7643214'), false);
      assert.equal(salesPermitMatchesLookup('07643214-3', lookup), false);
    }
    const explicitlyLinked = resolveOhlqWholesaleSalesLookup({ ...columbus, licenseeIds: ['07643214-3'] });
    assert.equal(salesPermitMatchesLookup('07643214-3', explicitlyLinked), true);
  });

  it('requires the sales permit itself at the same premises and gives exact owners priority', () => {
    const location = { address: '1765 W 3RD AVE STE 2', zip: '43212' };
    const account = { ...location, id: 'one', licenseeId: '12345' };
    const direct = { ...location, id: 'two', licenseeId: '12345-2', address: null };
    const owners = buildSalesPermitOwnerMap([account, direct], [
      { address: '1765 West Third Avenue Ste 2', zip: '43212-1234', licenseeId: '0012345-01' },
      { ...location, licenseeId: '12345-2' },
      { ...location, licenseeId: '12345-3', address: '1715 W 3rd Ave Ste 2' },
      { ...location, licenseeId: '12345-4', address: '1765 W 5th Ave Ste 2' },
      { ...location, licenseeId: '12345-5', address: '1765 W 3rd Ave Ste 7' },
      { ...location, licenseeId: '12345-6', zip: '43213' },
      { ...location, licenseeId: '12345-7', zip: null },
      { ...location, licenseeId: '12345-8' },
      { ...location, licenseeId: '12345-08', address: '222 Other Rd' },
      { ...location, licenseeId: '67890-1' },
    ]);
    assert.deepEqual([...owners].map(([key, owner]) => [key, owner?.id]), [
      ['12345', 'one'], ['12345-2', 'two'], ['12345-1', 'one'],
    ]);
  });

  it('infers only the first reported location for a unique bare number after checking the directory', async () => {
    const fort = { id: 'fort', licenseeId: '2821141', licenseeIds: ['02821141', '99999'], address: '127 N Sandusky Ave', zip: '43351' };
    const [first] = getSalesPermitKeys('02821141-1');
    assert.equal(buildSalesPermitOwnerMap([fort]).has(first), false);
    assert.equal(buildSalesPermitOwnerMap([fort], []).get(first)?.id, fort.id);
    const db = { account: { findMany: async () => [
      { licenseeId: '2821141', address: '127 North Sandusky Avenue', zip: '43351-1234' },
      { licenseeId: '2821141 TRFO', address: '206 South Vance St', zip: '43316' },
    ] } } as unknown as Parameters<typeof loadSalesPermitOwnerMap>[0];
    const owners = await loadSalesPermitOwnerMap(db, [fort], ['02821141-1']);
    assert.equal(owners.get(first)?.id, fort.id);
    for (const key of ['2821141-2', '2821141-1-1', '99999-1']) assert.equal(owners.has(key), false);
    for (const licenseeId of ['02821141', '2821141-2', '02821141-01-1']) {
      const sibling = { id: 'other', licenseeId: null, licenseeIds: [licenseeId] };
      assert.equal(buildSalesPermitOwnerMap([sibling, fort], []).get(first), undefined);
    }
    const exact = { id: 'exact', licenseeId: '02821141-0001' };
    assert.equal(buildSalesPermitOwnerMap([fort, exact], []).get(first)?.id, exact.id);
    assert.equal(buildSalesPermitOwnerMap([fort, exact, { ...exact, id: 'other' }], []).get(first), null);
    assert.equal(buildSalesPermitOwnerMap([exact], []).has('2821141'), false);
  });

  it('checks known address parts and conflicting directory rows even without a complete saved address', () => {
    const account = { id: 'silos', licenseeId: '1998001' };
    const dayton = { licenseeId: '1998001', address: '810 E 1st St', city: 'Dayton', zip: '45402' };
    const other = { licenseeId: '01998001-1', address: '4563 Roosevelt Blvd Unit 6', city: 'Middletown', zip: '45044' };
    for (const rows of [[dayton, other], [other, dayton]]) {
      assert.equal(buildSalesPermitOwnerMap([account], rows).has('1998001-1'), false);
    }
    for (const conflict of [{ city: 'Dayton' }, { zip: '45402' }, { address: '4563 Roosevelt Blvd Unit 7' }]) {
      assert.equal(buildSalesPermitOwnerMap([{ ...account, ...conflict }], [other]).has('1998001-1'), false);
    }
    assert.equal(buildSalesPermitOwnerMap([{ ...account, city: 'Dayton' }], [dayton]).get('1998001-1')?.id, account.id);
  });

  it('ignores transient seller locations for both conflicts and confirmations while retaining exact permits', () => {
    const buyer = { id: 'buyer', licenseeId: '1998001', address: '810 E 1st St', zip: '45402' };
    const different = { address: '4563 Roosevelt Blvd', zip: '45044' };
    const reported = { ...different, licenseeId: '01998001-1' };
    const exact = { id: 'bona', licenseeId: '00815540-2', address: '945 King Ave', zip: '43212' };
    for (const marker of [{ name: 'Brandt Distilling TRANSIENT' }, { ownership: 'Arena Liquors LLC Transient' }]) {
      const directory = [
        { ...reported, ...marker },
        { ...buyer, licenseeId: '1998001-2', ...marker },
        { ...different, licenseeId: '1998001-3', ...marker },
        { ...buyer, licenseeId: '01998001-03', ownership: null },
        { ...different, licenseeId: exact.licenseeId, ...marker },
      ];
      const owners = buildSalesPermitOwnerMap([buyer, exact], directory);
      assert.equal(owners.get('1998001-1')?.id, buyer.id);
      assert.equal(owners.has('1998001-2'), false);
      assert.equal(owners.get('1998001-3')?.id, buyer.id);
      assert.equal(owners.get('815540-2')?.id, exact.id);
      assert.equal(buildSalesPermitOwnerMap([buyer], [...directory, reported]).has('1998001-1'), false);
      const sibling = { id: 'other', licenseeId: '1998001-4' };
      assert.equal(buildSalesPermitOwnerMap([buyer, sibling], directory).has('1998001-1'), false);
    }
  });

  it('never picks a winner when accounts claim the same normalized permit', () => {
    const accounts = [
      { id: 'one', licenseeId: '12345-2' },
      { id: 'two', licenseeId: '12345-3', licenseeIds: ['0012345-02', '12345-2'] },
    ];
    for (const ordered of [accounts, [...accounts].reverse()]) {
      const owners = buildSalesPermitOwnerMap(ordered);
      assert.equal(owners.get('12345-2'), null);
      assert.equal(owners.get('12345-3')?.id, 'two');
    }
  });
});
