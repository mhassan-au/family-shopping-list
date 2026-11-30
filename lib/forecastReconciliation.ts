import { scheduleOccurrencesBetween, type ForecastEntry } from "./forecast";
import { fortnight, merchantKey } from "./spending";
import type { ForecastSchedule } from "./types";

export type SpendingPlan = { mode: "budget" | "bill"; category: string; merchant: string };
export type ActualPayment = { id: string; date: string; description: string; cents: number; category: string; kind: "spending" | "refund" | "repayment" };

const dayMs = 86400000;
export const shiftDate = (date: string, days: number) => new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10);
const tokens = (value: string) => merchantKey(value).replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function reconcileScheduleExpenses(input: {
  schedules: ForecastSchedule[];
  plans: ReadonlyMap<string, SpendingPlan>;
  actual: ActualPayment[];
  excluded: ReadonlySet<string>;
  start: string;
  end: string;
  today: string;
  baseline?: string;
  payday: string | null;
  normalizeCategory: (category: string) => string;
}) {
  const { schedules, plans, actual, excluded, start, end, today, payday, normalizeCategory } = input;
  const budgetStart = payday ? fortnight(payday, start).start : start;
  const budgetEnd = payday ? fortnight(payday, end).end : end;
  const matchStart = shiftDate(budgetStart, -6);
  const from = input.baseline && input.baseline > matchStart ? input.baseline : matchStart;
  const through = shiftDate(budgetEnd, 6);
  const payments = actual.filter((row) => row.date >= from && row.date <= through && row.date <= today);
  const entries = schedules.flatMap((schedule) => scheduleOccurrencesBetween(schedule, from, through))
    .filter((entry) => !excluded.has(entry.id));
  const contenders = new Map<string, ActualPayment[]>();
  const occurrenceCount = new Map<string, number>();
  for (const entry of entries) {
    const plan = plans.get(entry.scheduleId ?? "");
    if (entry.direction !== "expense" || plan?.mode !== "bill") continue;
    const needle = tokens(plan.merchant || entry.description);
    if (!needle) continue;
    const matches = payments.filter((row) => row.kind !== "refund" && row.cents > 0 &&
      Math.abs(Date.parse(row.date) - Date.parse(entry.dateKey)) <= 3 * dayMs &&
      ` ${tokens(row.description)} `.includes(` ${needle} `));
    contenders.set(entry.id, matches);
    for (const match of matches) occurrenceCount.set(match.id, (occurrenceCount.get(match.id) ?? 0) + 1);
  }

  const consumed = new Set<string>();
  const matched = new Set<string>();
  const ambiguousBills: { expected: ForecastEntry; payments: ActualPayment[] }[] = [];
  let expectedCents = 0;
  let paidCents = 0;
  for (const entry of entries) {
    const options = contenders.get(entry.id) ?? [];
    if (options.length === 1 && occurrenceCount.get(options[0].id) === 1) {
      consumed.add(options[0].id);
      matched.add(entry.id);
      if (entry.dateKey >= start && entry.dateKey <= end) {
        expectedCents += Math.round(entry.amount * 100);
        paidCents += options[0].cents;
      }
    } else if (options.length && entry.dateKey >= start && entry.dateKey <= end) {
      ambiguousBills.push({ expected: entry, payments: options });
    }
  }

  const result: ForecastEntry[] = [];
  const budgetGroups = new Map<string, { category: string; start: string; end: string; entries: ForecastEntry[] }>();
  for (const entry of entries) {
    const plan = plans.get(entry.scheduleId ?? "");
    if (entry.direction !== "expense" || plan?.mode !== "budget" || !payday) {
      if (!matched.has(entry.id) && entry.dateKey >= start && entry.dateKey <= end) result.push(entry);
      continue;
    }
    if (entry.dateKey < budgetStart || entry.dateKey > budgetEnd) continue;
    const period = fortnight(payday, entry.dateKey);
    const category = normalizeCategory(plan.category);
    const key = JSON.stringify([period.start, category]);
    const group = budgetGroups.get(key) ?? { ...period, category, entries: [] };
    group.entries.push(entry);
    budgetGroups.set(key, group);
  }

  for (const group of budgetGroups.values()) {
    if (group.end < today) continue;
    let spent = Math.max(0, payments.filter((row) => !consumed.has(row.id) && row.kind !== "repayment" &&
      row.date >= group.start && row.date <= group.end && normalizeCategory(row.category) === group.category)
      .reduce((sum, row) => sum + row.cents, 0));
    for (const entry of group.entries.sort((a, b) => a.dateKey.localeCompare(b.dateKey) || a.id.localeCompare(b.id))) {
      const budget = Math.round(entry.amount * 100);
      const remaining = Math.max(0, budget - spent);
      spent = Math.max(0, spent - budget);
      const dateKey = entry.dateKey < today ? today : entry.dateKey;
      if (remaining && dateKey >= start && dateKey <= end) result.push({ ...entry, dateKey, amount: remaining / 100, source: "budget" });
    }
  }
  return { entries: result, ambiguous: ambiguousBills.length, ambiguousBills, expectedCents, paidCents };
}
