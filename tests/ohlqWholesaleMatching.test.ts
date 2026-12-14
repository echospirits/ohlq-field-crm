import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  areOhlqAddressesSame,
  buildSalesPermitOwnerMap,
  getSalesPermitKeys,
  getOhlqLicenseeMatchKeys,
  licenseeIdsMatch,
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
