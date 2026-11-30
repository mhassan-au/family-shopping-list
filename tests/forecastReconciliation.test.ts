import test from "node:test";
import assert from "node:assert/strict";
import { reconcileScheduleExpenses, type ActualPayment, type SpendingPlan } from "../lib/forecastReconciliation";
import type { ForecastSchedule } from "../lib/types";

const schedules: ForecastSchedule[] = [
  { id: "bill", name: "Mortgage", kind: "expense", frequency: "monthly", firstDate: "2026-11-30", amount: 1000, active: true, createdAtMs: 1, createdBy: "Owner" },
  { id: "budget", name: "Weekly groceries", kind: "expense", frequency: "weekly", firstDate: "2026-11-18", amount: 100, active: true, createdAtMs: 1, createdBy: "Owner" },
];
const plans = new Map<string, SpendingPlan>([
  ["bill", { mode: "bill", merchant: "example home loan", category: "" }],
  ["budget", { mode: "budget", category: "Grocery", merchant: "" }],
]);
const groceries: ActualPayment = { id: "csv", date: "2026-11-24", description: "Grocer", cents: 13000, kind: "spending", category: "Grocery" };
const mortgage: ActualPayment = { id: "up", date: "2026-11-29", description: "Transfer Example Home Loan", cents: 102000, kind: "repayment", category: "" };
const input = {
  schedules, plans, excluded: new Set<string>(), start: "2026-11-01", end: "2026-11-30",
  today: "2026-11-29", payday: "2026-11-18", normalizeCategory: (value: string) => value,
};

test("unique fixed payments replace their expected occurrence and retain expected and paid totals", () => {
  const result = reconcileScheduleExpenses({ ...input, actual: [mortgage, groceries] });
  assert.equal(result.entries.some((row) => row.scheduleId === "bill"), false);
  assert.equal(result.expectedCents, 100000);
  assert.equal(result.paidCents, 102000);
  assert.deepEqual(result.entries.map(({ source, amount, dateKey }) => [source, amount, dateKey]), [["budget", 70, "2026-11-29"]]);
});

test("ambiguous fixed payment candidates leave the planned bill visible for review", () => {
  const result = reconcileScheduleExpenses({ ...input, actual: [mortgage, { ...mortgage, id: "other" }] });
  assert.equal(result.ambiguous, 1);
  assert.equal(result.entries.some((row) => row.scheduleId === "bill"), true);
});

test("overspending exhausts the budget and a refund restores unused budget", () => {
  const overspend = { ...groceries, cents: 21000 };
  assert.equal(reconcileScheduleExpenses({ ...input, actual: [overspend] }).entries.some((row) => row.source === "budget"), false);
  const refund: ActualPayment = { ...groceries, id: "refund", cents: -3000, kind: "refund" };
  const result = reconcileScheduleExpenses({ ...input, actual: [overspend, refund] });
  assert.equal(result.entries.find((row) => row.source === "budget")?.amount, 20);
});

test("a fixed payment can match across a calendar month boundary", () => {
  const result = reconcileScheduleExpenses({ ...input, today: "2026-12-02", actual: [{ ...mortgage, date: "2026-12-01" }] });
  assert.equal(result.entries.some((row) => row.scheduleId === "bill"), false);
  assert.equal(result.paidCents, 102000);
});

test("a fresh December opening ignores November payments and budget occurrences", () => {
  const lateNovemberBudget = { ...schedules[1], firstDate: "2026-11-30", frequency: "monthly" as const };
  const decemberBill = { ...schedules[0], firstDate: "2026-12-01" };
  const result = reconcileScheduleExpenses({
    ...input, schedules: [decemberBill, lateNovemberBudget], baseline: "2026-12-01", start: "2026-12-01",
    end: "2026-12-02", today: "2026-12-01", actual: [mortgage, groceries],
  });
  assert.deepEqual(result.entries.map((row) => row.scheduleId), ["bill"]);
  assert.equal(result.paidCents, 0);
});

test("an unconfigured schedule keeps its planned payment even when the description matches", () => {
  const result = reconcileScheduleExpenses({ ...input, plans: new Map(), actual: [{ ...mortgage, description: "Mortgage" }] });
  assert.equal(result.entries.some((row) => row.scheduleId === "bill"), true);
  assert.equal(result.paidCents, 0);
});
