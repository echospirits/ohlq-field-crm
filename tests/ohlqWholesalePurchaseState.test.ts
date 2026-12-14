import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { syncWholesaleAccountEchoPurchaseState } from '../lib/ohlqWholesalePurchaseState';

const purchaseRow = (overrides = {}) => ({
  brand: '0100A',
  permitNumber: '00072045-1',
  reportDate: new Date('2026-05-01T00:00:00.000Z'),
  vendor: 'Z90399001',
  wholesaleBottlesSold: 2,
  ...overrides,
});

describe('syncWholesaleAccountEchoPurchaseState', () => {
  it('updates the latest Echo purchase state for an exact permit without an address', async () => {
    const updates: unknown[] = [];
    const db = {
      ohlqBrandMasterItem: {
        findMany: async () => [{ itemCode: '0100A', name: 'Echo Vodka' }],
      },
      wholesaleAccount: {
        findMany: async () => [
          {
            address: null,
            city: null,
            id: 'wholesale-1',
            licenseeId: '72045-0001',
            name: 'Adriennes White Rabbit',
            officialAccountId: null,
            state: 'OH',
            zip: null,
          },
        ],
        updateMany: async ({ data }: { data: unknown }) => {
          updates.push(data);
          return { count: 1 };
        },
      },
    } as unknown as PrismaClient;

    const result = await syncWholesaleAccountEchoPurchaseState({
      db,
      rows: [
        purchaseRow(),
        purchaseRow({ brand: '3150B', reportDate: new Date('2026-05-02T00:00:00.000Z') }),
        purchaseRow({ vendor: 'OTHER', reportDate: new Date('2026-05-03T00:00:00.000Z') }),
      ],
    });

    assert.equal(result.matchedPermitNumbers, 1);
    assert.equal(result.skippedRows, 2);
    assert.deepEqual(result.unmatchedPermitNumbers, []);
    assert.equal(result.updatedAccounts, 1);
    const update = updates[0] as {
      ohlqLastEchoPurchaseBottles: number;
      ohlqLastEchoPurchaseDate: Date;
      ohlqLastEchoPurchaseItemCode: string;
      ohlqLastEchoPurchaseItemName: string;
      ohlqLastEchoPurchaseUpdatedAt: Date;
    };
    assert.equal(update.ohlqLastEchoPurchaseBottles, 2);
    assert.equal(update.ohlqLastEchoPurchaseDate.toISOString(), '2026-05-01T00:00:00.000Z');
    assert.equal(update.ohlqLastEchoPurchaseItemCode, '0100A');
    assert.equal(update.ohlqLastEchoPurchaseItemName, 'Echo Vodka');
    assert.ok(update.ohlqLastEchoPurchaseUpdatedAt instanceof Date);
  });

  it('does not search by address or official link when no permit base matches', async () => {
    let searches = 0;
    const db = {
      account: { findMany: async () => assert.fail('an unrelated permit cannot use address confirmation') },
      ohlqBrandMasterItem: { findMany: async () => [] },
      wholesaleAccount: {
        findMany: async ({ where }: { where: unknown }) => {
          searches++;
          assert.doesNotMatch(JSON.stringify(where), /address|city|zip|officialAccountId/i);
          return [{
            id: 'wholesale-1',
            address: '123 N Main St.',
            city: 'COLUMBUS',
            zip: '43215-1234',
            licenseeId: 'manual-old-id',
            officialAccountId: 'official-1',
          }];
        },
        updateMany: async () => assert.fail('cannot update an account without its permit'),
      },
    } as unknown as PrismaClient;

    const result = await syncWholesaleAccountEchoPurchaseState({ db, rows: [purchaseRow()] });
    assert.equal(searches, 1);
    assert.equal(result.matchedPermitNumbers, 0);
    assert.deepEqual(result.unmatchedPermitNumbers, ['00072045-1']);
    assert.equal(result.updatedAccounts, 0);
  });

  it('assigns the default -1 report to a unique bare permit or saved bare alias without directory or address evidence', async () => {
    const updates: Array<[string, number]> = [];
    const db = {
      account: { findMany: async () => [] },
      ohlqBrandMasterItem: { findMany: async () => [] },
      wholesaleAccount: {
        findMany: async () => [
          { id: 'primary', licenseeId: '72045', licenseeIds: [], address: '123 Main St', city: 'Columbus', state: 'OH', zip: '43215' },
          { id: 'alias', licenseeId: 'MANUAL-LOCAL', licenseeIds: [{ licenseeId: '00987654' }], address: null },
        ],
        updateMany: async ({ where, data }: { where: { id: string }; data: { ohlqLastEchoPurchaseBottles: number } }) => {
          updates.push([where.id, data.ohlqLastEchoPurchaseBottles]);
          return { count: 1 };
        },
      },
    } as unknown as PrismaClient;

    const result = await syncWholesaleAccountEchoPurchaseState({
      db,
      rows: [
        purchaseRow({ permitNumber: '00072045-1', wholesaleBottlesSold: 5 }),
        purchaseRow({ permitNumber: '987654-0001', wholesaleBottlesSold: 3 }),
        purchaseRow({ permitNumber: '00072045-2', wholesaleBottlesSold: 30 }),
        purchaseRow({ permitNumber: '987654-1-1', wholesaleBottlesSold: 40 }),
      ],
    });

    assert.equal(result.matchedPermitNumbers, 2);
    assert.deepEqual(result.unmatchedPermitNumbers, ['00072045-2', '987654-1-1']);
    assert.equal(result.updatedAccounts, 2);
    assert.deepEqual(updates, [['primary', 5], ['alias', 3]]);
  });

  it('does not infer a default purchase across a conflicting directory address, sibling locations or ambiguous bare owners', async () => {
    const location = { address: '100 Main St', city: 'Columbus', state: 'OH', zip: '43215' };
    const db = {
      account: {
        findMany: async () => [
          { ...location, licenseeId: '72045' },
          { ...location, licenseeId: '72045-0001', address: '200 Main St' },
        ],
      },
      ohlqBrandMasterItem: { findMany: async () => [] },
      wholesaleAccount: {
        findMany: async () => [
          { ...location, id: 'silos', name: 'The Silos', licenseeId: '72045', licenseeIds: [] },
          { ...location, id: 'sibling', licenseeId: '9812345-2', licenseeIds: [] },
          { ...location, id: 'one', licenseeId: '8675309', licenseeIds: [] },
          { ...location, id: 'two', licenseeId: 'MANUAL-SECOND', licenseeIds: [{ licenseeId: '08675309' }] },
        ],
        updateMany: async () => assert.fail('conflicting permit evidence cannot update purchase state'),
      },
    } as unknown as PrismaClient;

    const result = await syncWholesaleAccountEchoPurchaseState({
      db,
      rows: [purchaseRow(), purchaseRow({ permitNumber: '09812345-1' }), purchaseRow({ permitNumber: '08675309-1' })],
    });

    assert.equal(result.matchedPermitNumbers, 0);
    assert.deepEqual(result.unmatchedPermitNumbers, ['00072045-1', '08675309-1', '09812345-1']);
    assert.equal(result.updatedAccounts, 0);
  });

  it('allows a non-default suffix only with independent confirmation of the reported permit at the same address', async () => {
    const location = { address: '1765 W 3RD AVE', city: 'COLUMBUS', state: 'OH', zip: '43212' };
    const updates: Array<[string, number]> = [];
    const db = {
      account: {
        findMany: async () => [
          { ...location, licenseeId: '4739215-0002' },
          { ...location, licenseeId: '4739215-0003', address: '1715 W 3RD AVE' },
          { ...location, licenseeId: '4739215-0001' },
          { ...location, licenseeId: '5983793-0001' },
        ],
      },
      ohlqBrandMasterItem: { findMany: async () => [] },
      wholesaleAccount: {
        findMany: async () => [
          { ...location, id: 'knotty', licenseeId: '04739215-1', licenseeIds: [] },
          { ...location, id: 'other', licenseeId: '01162963-1', licenseeIds: [] },
        ],
        updateMany: async ({ where, data }: { where: { id: string }; data: { ohlqLastEchoPurchaseBottles: number } }) => {
          updates.push([where.id, data.ohlqLastEchoPurchaseBottles]);
          return { count: 1 };
        },
      },
    } as unknown as PrismaClient;

    const result = await syncWholesaleAccountEchoPurchaseState({
      db,
      rows: [
        purchaseRow({ permitNumber: '04739215-2', wholesaleBottlesSold: 5 }),
        purchaseRow({ permitNumber: '04739215-3' }), // Different building on the same numbered street.
        purchaseRow({ permitNumber: '04739215-4' }), // No record for this specific suffix.
        purchaseRow({ permitNumber: '05983793-1' }), // Same address, unrelated permit base.
      ],
    });

    assert.equal(result.matchedPermitNumbers, 1);
    assert.deepEqual(result.unmatchedPermitNumbers, ['04739215-3', '04739215-4', '05983793-1']);
    assert.deepEqual(updates, [['knotty', 5]]);
  });

  it('leaves a confirmed suffix unmatched when two accounts share the same permit base and address', async () => {
    const location = { address: '123 N Main St', city: 'Columbus', state: 'OH', zip: '43215' };
    const db = {
      account: { findMany: async () => [{ ...location, licenseeId: '00072045-1' }] },
      ohlqBrandMasterItem: { findMany: async () => [] },
      wholesaleAccount: {
        findMany: async () => [
          { ...location, id: 'first', licenseeId: '72045-2', licenseeIds: [] },
          { ...location, id: 'second', licenseeId: '72045-3', licenseeIds: [] },
        ],
        updateMany: async () => assert.fail('ambiguous suffix ownership must not update either account'),
      },
    } as unknown as PrismaClient;

    const result = await syncWholesaleAccountEchoPurchaseState({ db, rows: [purchaseRow()] });
    assert.deepEqual(result.unmatchedPermitNumbers, ['00072045-1']);
    assert.equal(result.updatedAccounts, 0);
  });

  it('rejects ambiguous owners and unconfirmed suffixes without losing exact addressless matches', async () => {
    const updates: Array<[string, number]> = [];
    const db = {
      account: { findMany: async () => [] },
      ohlqBrandMasterItem: { findMany: async () => [] },
      wholesaleAccount: {
        findMany: async () => [
          { id: 'first', licenseeId: '00072045-1', licenseeIds: [{ licenseeId: '98185250010' }] },
          { id: 'second', licenseeId: '99999', licenseeIds: [{ licenseeId: '72045-0001' }] },
          { id: 'third', licenseeId: '4739215', licenseeIds: [{ licenseeId: '04739215-1' }] },
        ],
        updateMany: async ({ where, data }: { where: { id: string }; data: { ohlqLastEchoPurchaseBottles: number } }) => {
          updates.push([where.id, data.ohlqLastEchoPurchaseBottles]);
          return { count: 1 };
        },
      },
    } as unknown as PrismaClient;

    const result = await syncWholesaleAccountEchoPurchaseState({
      db,
      rows: [
        purchaseRow(),
        purchaseRow({ permitNumber: '72045' }),
        purchaseRow({ permitNumber: '04739215-2' }),
        purchaseRow({ permitNumber: '04739215-1-1' }),
        purchaseRow({ permitNumber: '9818525-0010', wholesaleBottlesSold: 3 }),
        purchaseRow({ permitNumber: '04739215-1', wholesaleBottlesSold: 5 }),
      ],
    });

    assert.equal(result.matchedPermitNumbers, 2);
    assert.deepEqual(result.unmatchedPermitNumbers, ['00072045-1', '04739215-1-1', '04739215-2', '72045']);
    assert.equal(result.updatedAccounts, 2);
    assert.deepEqual(updates, [['first', 3], ['third', 5]]);
  });

  it('matches an explicit secondary permit without an address or directory record', async () => {
    const updates: unknown[] = [];
    const db = {
      ohlqBrandMasterItem: {
        findMany: async () => [{ itemCode: '0100A', name: 'Echo Vodka' }],
      },
      wholesaleAccount: {
        findMany: async () => [
          {
            address: null,
            city: null,
            id: 'wholesale-1',
            licenseeId: 'PRIMARY-1',
            licenseeIds: [{ licenseeId: '00072045-1' }],
            name: 'Alias Buyer',
            officialAccountId: null,
            state: 'OH',
            zip: null,
          },
        ],
        updateMany: async ({ data }: { data: unknown }) => {
          updates.push(data);
          return { count: 1 };
        },
      },
    } as unknown as PrismaClient;

    const result = await syncWholesaleAccountEchoPurchaseState({
      db,
      rows: [purchaseRow()],
    });

    assert.equal(result.matchedPermitNumbers, 1);
    assert.equal(result.updatedAccounts, 1);
    assert.equal(updates.length, 1);
  });

  it('updates inactive non-merged official accounts so reactivation can flag them', async () => {
    const updates: unknown[] = [];
    let firstWholesaleWhere: Record<string, unknown> | null = null;
    const db = {
      ohlqBrandMasterItem: {
        findMany: async () => [{ itemCode: '0100A', name: 'Echo Vodka' }],
      },
      wholesaleAccount: {
        findMany: async (args: { where: Record<string, unknown> }) => {
          firstWholesaleWhere ??= args.where;
          return [
            {
              address: '123 N Main St',
              city: 'Columbus',
              id: 'wholesale-inactive',
              licenseeId: '00072045-1',
              licenseeIds: [],
              name: 'Inactive Official Buyer',
              officialAccountId: 'official-1',
              state: 'OH',
              zip: '43215',
            },
          ];
        },
        updateMany: async ({ data }: { data: unknown }) => {
          updates.push(data);
          return { count: 1 };
        },
      },
    } as unknown as PrismaClient;

    const result = await syncWholesaleAccountEchoPurchaseState({
      db,
      rows: [purchaseRow()],
    });

    const capturedWhere = firstWholesaleWhere as Record<string, unknown> | null;
    assert.equal(capturedWhere?.isActive, undefined);
    assert.equal(capturedWhere?.mergedIntoId, null);
    assert.equal(result.matchedPermitNumbers, 1);
    assert.equal(result.updatedAccounts, 1);
    assert.equal(updates.length, 1);
  });
});
