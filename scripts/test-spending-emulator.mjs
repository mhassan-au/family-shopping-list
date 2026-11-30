import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, doc, getDoc, getDocs, runTransaction, serverTimestamp, setDoc, writeBatch } from "firebase/firestore";
import spending from "../.test-build/lib/spending.js";

const projectId = "demo-family-shopping-list";
const endpoint = process.env.FIRESTORE_EMULATOR_HOST;
assert.match(endpoint ?? "", /^(127\.0\.0\.1|localhost):\d+$/);
assert.equal(process.env.GCLOUD_PROJECT, projectId);
const env = await initializeTestEnvironment({ projectId, firestore: { rules: await readFile("firestore.rules", "utf8") } });

try {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const batch = writeBatch(db);
    batch.set(doc(db, "approved_devices", "synthetic-owner"), { approved: true });
    batch.set(doc(db, "approved_devices", "synthetic-contributor"), { approved: true });
    batch.set(doc(db, "bank_admin_devices", "synthetic-owner"), { approved: true });
    batch.set(doc(db, "pending_bank_transactions", "peu__synthetic-up"), { accountKey: "peu", externalId: "synthetic-up", amount: 18 });
    batch.set(doc(db, "forecast_schedules", "synthetic-budget"), { kind: "expense" });
    await batch.commit();
  });
  const owner = env.authenticatedContext("synthetic-owner").firestore();
  const contributor = env.authenticatedContext("synthetic-contributor").firestore();
  const purchase = { date: "2026-10-25", description: "Synthetic groceries", cents: 1800, externalId: "" };
  async function importRows(rows) {
    const ids = spending.importIdentities("test card", rows);
    const refs = ids.map((id) => doc(owner, "westpac_rows", createHash("sha256").update(id).digest("hex")));
    return runTransaction(owner, async (transaction) => {
      const snapshots = await Promise.all(refs.map((ref) => transaction.get(ref)));
      let written = 0;
      for (const [index, row] of rows.entries()) if (!snapshots[index].exists()) {
        const { date, description, cents } = row;
        transaction.set(refs[index], { account: "test card", date, description, cents });
        written++;
      }
      return written;
    });
  }

  const opening = [purchase, purchase, { ...purchase, date: "2026-10-26" }];
  assert.equal(await importRows(opening), 3);
  assert.equal(await importRows(opening), 0);
  assert.equal(await importRows([opening[2], { ...purchase, date: "2026-10-27" }]), 1);
  const imported = await getDocs(collection(owner, "westpac_rows"));
  assert.equal(imported.size, 4);
  await assertFails(setDoc(imported.docs[0].ref, { cents: 42 }, { merge: true }));
  await assertSucceeds(setDoc(doc(owner, "westpac_coverage", "a".repeat(64)), { account: "test card", start: "2026-10-25", end: "2026-10-27" }));
  await assertSucceeds(setDoc(doc(owner, "spending_reviews", `westpac-${imported.docs[0].id}`), { kind: "spending", category: "Grocery" }));
  const rejected = doc(owner, "spending_reviews", `westpac-${imported.docs[1].id}`);
  await assertSucceeds(setDoc(rejected, { kind: "rejected", category: "" }));
  await assertFails(setDoc(rejected, { kind: "spending", category: "Grocery" }));
  await assertFails(setDoc(doc(owner, "spending_reviews", "expense-synthetic"), { kind: "rejected", category: "" }));
  assert.equal(await importRows(opening), 0);
  assert.equal((await getDoc(rejected)).data().kind, "rejected");
  await assertSucceeds(setDoc(doc(owner, "spending_settings", "payday"), { date: "2026-10-25" }));
  await assertSucceeds(setDoc(doc(owner, "forecast_spending_plans", "synthetic-budget"), { mode: "budget", category: "Grocery", merchant: "" }));
  await assertFails(setDoc(doc(owner, "forecast_spending_plans", "missing"), { mode: "bill", category: "", merchant: "Test bill" }));
  for (const name of ["westpac_rows", "westpac_coverage", "spending_reviews", "spending_merchants", "spending_settings", "forecast_spending_plans"]) {
    await assertFails(getDocs(collection(contributor, name)));
  }
  await assertFails(setDoc(doc(contributor, "spending_settings", "payday"), { date: "2026-10-25" }));

  const expense = doc(owner, "expenses", "synthetic-up-expense");
  const processed = doc(owner, "processed_bank_transactions", "peu__synthetic-up");
  const pending = doc(owner, "pending_bank_transactions", "peu__synthetic-up");
  const timestamp = Date.now();
  const manual = {
    description: "Synthetic manual expense", category: "Grocery", amount: 18, createdAt: serverTimestamp(),
    createdAtMs: timestamp, createdBy: "Synthetic", transactionType: "expense", unusual: false,
  };
  await assertFails(setDoc(doc(owner, "expenses", "synthetic-manual"), manual));
  await assertFails(setDoc(doc(contributor, "expenses", "synthetic-contributor"), manual));
  await assertFails(setDoc(doc(owner, "expenses", "synthetic-shopping"), { ...manual, source: "shopping-transfer" }));
  await assertFails(setDoc(doc(owner, "expenses", "synthetic-amendment"), { ...manual, transactionType: "amendment", amendsExpenseId: "synthetic-old" }));
  await assertFails(setDoc(doc(owner, "expenses", "synthetic-unbatched-up"), { ...manual, source: "up-bank", sourceAccount: "peu", sourceTransactionId: "synthetic-up" }));
  const acceptance = writeBatch(owner);
  acceptance.set(expense, {
    description: "Synthetic Up purchase", category: "Grocery", amount: 18, createdAt: serverTimestamp(),
    createdAtMs: timestamp, createdBy: "Synthetic", transactionType: "expense", unusual: false,
    source: "up-bank", sourceTransactionId: "synthetic-up", sourceAccount: "peu", sourceOccurredAtMs: timestamp - 60000,
  });
  acceptance.set(processed, {
    decision: "accepted", processedAt: serverTimestamp(), processedAtMs: timestamp, processedBy: "Synthetic",
    expenseId: expense.id, accountKey: "peu", externalId: "synthetic-up",
  });
  acceptance.delete(pending);
  await assertSucceeds(acceptance.commit());
  assert.equal((await getDoc(expense)).data().sourceOccurredAtMs, timestamp - 60000);
  assert.equal((await getDoc(processed)).data().decision, "accepted");
  assert.equal((await getDoc(pending)).exists(), false);
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const expenseAudit = doc(db, "forecast_audit", "synthetic-expense-adjustment");
    const unrelatedAudit = doc(db, "forecast_audit", "synthetic-opening-balance");
    await setDoc(expenseAudit, { action: "daily_expense_adjusted" });
    await setDoc(unrelatedAudit, { action: "opening_balance_changed" });
    const run = (...args) => promisify(execFile)(process.execPath, ["scripts/purge-expenses.mjs", projectId, ...args]);
    const dryRun = JSON.parse((await run()).stdout);
    assert.deepEqual(dryRun.counts, { expenses: 1, westpac_rows: 4, spending_reviews: 2, forecast_audit: 1 });
    assert.equal((await getDoc(expenseAudit)).exists(), true);
    await assert.rejects(run("--apply", "0".repeat(64)));
    assert.equal((await getDoc(expenseAudit)).exists(), true);
    await run("--apply", dryRun.digest);
    assert.equal((await getDoc(expenseAudit)).exists(), false);
    assert.equal((await getDoc(unrelatedAudit)).exists(), true);
    assert.equal((await getDoc(doc(db, "processed_bank_transactions", processed.id))).exists(), true);
    assert.equal((await getDocs(collection(db, "expenses"))).size, 0);
  });
  console.log("Synthetic spending import and Up acceptance Rules checks passed.");
} finally {
  await env.cleanup();
}
