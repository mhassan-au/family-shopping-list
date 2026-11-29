import { collection, doc, runTransaction, setDoc } from "firebase/firestore";
import { db } from "./firebase";
import { importIdentities, merchantKey, type Coverage, type ImportedRow, type Review } from "./spending";
import type { SpendingPlan } from "./forecastReconciliation";

export const westpacRows = collection(db, "westpac_rows");
export const westpacCoverage = collection(db, "westpac_coverage");
export const spendingReviews = collection(db, "spending_reviews");
export const merchantReviews = collection(db, "spending_merchants");
export const spendingSettings = collection(db, "spending_settings");
export const forecastSpendingPlans = collection(db, "forecast_spending_plans");

export type ForecastSpendingPlan = SpendingPlan;
export type SpendingSetting = { date: string } | { category: string; cents: number };

export function saveForecastSpendingPlan(scheduleId: string, plan: ForecastSpendingPlan) {
  return setDoc(doc(forecastSpendingPlans, scheduleId), plan);
}

export type WestpacRow = Omit<ImportedRow, "externalId"> & { account: string };

async function digest(value: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function prepareWestpac(account: string, rows: ImportedRow[]) {
  return Promise.all(importIdentities(account, rows).map(async (identity, index) => {
    const { date, description, cents } = rows[index];
    return { id: await digest(identity), date, description, cents, account };
  }));
}

export async function saveWestpac(rows: (WestpacRow & { id: string })[], coverage?: Coverage) {
  const unique = [...new Map(rows.map((row) => [row.id, row])).values()];
  let imported = 0;
  try {
    for (let offset = 0; offset < unique.length; offset += 100) {
      const chunk = unique.slice(offset, offset + 100);
      imported += await runTransaction(db, async (transaction) => {
        const refs = chunk.map((row) => doc(westpacRows, row.id));
        const existing = await Promise.all(refs.map((ref) => transaction.get(ref)));
        let count = 0;
        chunk.forEach(({ account, date, description, cents }, index) => {
          if (existing[index].exists()) return;
          transaction.set(refs[index], { account, date, description, cents });
          count++;
        });
        return count;
      });
    }
    if (coverage) {
      await setDoc(doc(westpacCoverage, await digest(JSON.stringify(coverage))), coverage);
    }
    return { imported, existing: rows.length - imported, failed: false };
  } catch {
    return { imported, existing: null, failed: true };
  }
}

export async function saveSpendingReview(id: string, description: string, review: Review, remember: boolean, pending = false) {
  const merchant = merchantKey(description);
  const merchantRef = remember ? doc(merchantReviews, await digest(merchant)) : null;
  await runTransaction(db, async (transaction) => {
    const ref = doc(spendingReviews, id);
    const current = await transaction.get(ref);
    if (current.data()?.kind === "rejected" || ((pending || review.kind === "rejected") && current.exists())) {
      throw new Error("Import already decided");
    }
    transaction.set(ref, review);
    if (merchantRef) transaction.set(merchantRef, { ...review, merchant });
  });
}
