import type { PrismaClient } from '@prisma/client';
import { isConfiguredTenantItem } from './ohlqSalesData';
import {
  findPurchaseOwners,
  getSalesPermitKeys,
  normalizeOhlqId,
} from './ohlqWholesaleMatching';
import { prisma } from './prisma';

type EchoPurchaseRow = {
  brand: string;
  permitNumber: string;
  reportDate: Date;
  vendor: string;
  wholesaleBottlesSold: number;
};

export type OhlqWholesalePurchaseStateSyncResult = {
  matchedPermitNumbers: number;
  skippedRows: number;
  unmatchedPermitNumbers: string[];
  updatedAccounts: number;
};

const getItemNameLookup = async (db: PrismaClient, itemCodes: string[]) => {
  if (itemCodes.length === 0) return new Map<string, string>();

  const items = await db.ohlqBrandMasterItem.findMany({
    where: { itemCode: { in: Array.from(new Set(itemCodes)) } },
    select: { itemCode: true, name: true },
  });

  return new Map(items.map((item) => [item.itemCode, item.name]));
};

export async function syncWholesaleAccountEchoPurchaseState({
  db = prisma,
  rows,
}: {
  db?: PrismaClient;
  rows: EchoPurchaseRow[];
}) {
  const echoRows = rows.filter((row) => isConfiguredTenantItem(row.vendor, row.brand));
  const permitNumbers = Array.from(new Set(echoRows.map((row) => normalizeOhlqId(row.permitNumber)).filter(Boolean) as string[]));
  const owners = await findPurchaseOwners(db, permitNumbers);
  const itemNames = await getItemNameLookup(
    db,
    echoRows.map((row) => row.brand),
  );
  const updates = new Map<
    string,
    {
      bottles: number;
      itemCode: string;
      itemName: string;
      purchaseDate: Date;
    }
  >();
  const matchedPermitNumbers = new Set<string>();
  const unmatchedPermitNumbers = new Set<string>();

  for (const row of echoRows) {
    const permitNumber = normalizeOhlqId(row.permitNumber);
    if (!permitNumber) continue;

    const [key] = getSalesPermitKeys(permitNumber);
    const account = key ? owners.get(key) : null;
    if (!account) {
      unmatchedPermitNumbers.add(permitNumber);
      continue;
    }

    matchedPermitNumbers.add(permitNumber);
    const existing = updates.get(account.id);
    const itemName = itemNames.get(row.brand) ?? 'Name pending';
    const existingTime = existing?.purchaseDate.getTime() ?? -1;
    const rowTime = row.reportDate.getTime();

    if (!existing || rowTime > existingTime) {
      updates.set(account.id, {
        bottles: row.wholesaleBottlesSold,
        itemCode: row.brand,
        itemName,
        purchaseDate: row.reportDate,
      });
      continue;
    }

    if (rowTime === existingTime) {
      const totalBottles = existing.bottles + row.wholesaleBottlesSold;
      updates.set(account.id, {
        bottles: totalBottles,
        itemCode: row.wholesaleBottlesSold > existing.bottles ? row.brand : existing.itemCode,
        itemName: row.wholesaleBottlesSold > existing.bottles ? itemName : existing.itemName,
        purchaseDate: existing.purchaseDate,
      });
    }
  }

  let updatedAccounts = 0;
  for (const [accountId, update] of updates) {
    const result = await db.wholesaleAccount.updateMany({
      where: {
        id: accountId,
        OR: [
          { ohlqLastEchoPurchaseDate: null },
          { ohlqLastEchoPurchaseDate: { lte: update.purchaseDate } },
        ],
      },
      data: {
        ohlqLastEchoPurchaseBottles: update.bottles,
        ohlqLastEchoPurchaseDate: update.purchaseDate,
        ohlqLastEchoPurchaseItemCode: update.itemCode,
        ohlqLastEchoPurchaseItemName: update.itemName,
        ohlqLastEchoPurchaseUpdatedAt: new Date(),
      },
    });
    updatedAccounts += result.count;
  }

  return {
    matchedPermitNumbers: matchedPermitNumbers.size,
    skippedRows: rows.length - echoRows.length,
    unmatchedPermitNumbers: Array.from(unmatchedPermitNumbers).sort(),
    updatedAccounts,
  } satisfies OhlqWholesalePurchaseStateSyncResult;
}
