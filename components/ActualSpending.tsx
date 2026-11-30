import { useEffect, useState, type FormEvent } from "react";
import { doc, setDoc } from "firebase/firestore";
import { useSpendingRecords as useRecords } from "@/hooks/useSpendingRecords";
import { subscribeForecastSchedules } from "@/lib/forecastStore";
import { scheduleOccurrencesBetween } from "@/lib/forecast";
import type { ForecastSchedule } from "@/lib/types";
import { useExpenses } from "@/hooks/useExpenses";
import { useBankSync } from "@/hooks/useBankSync";
import { normalizeConfiguredCategory, useCategoryConfig } from "@/hooks/useCategoryConfig";
import { BANK_ACCOUNTS } from "@/lib/bankSync";
import { coversPeriod, dateKey, fortnight, localDate, merchantKey, possibleTransferIds, reviewHint, spendingCents, suggestCsvReview, suggestSpendingCategory, type Coverage, type Review, type ReviewKind } from "@/lib/spending";
import { forecastSpendingPlans, merchantReviews, saveSpendingReview, spendingReviews, spendingSettings, westpacCoverage, westpacRows, type WestpacRow, type ForecastSpendingPlan } from "@/lib/spendingStore";
import { UI_TEXT } from "@/lib/uiText";
import WestpacImport from "./WestpacImport";

const copy = UI_TEXT.spending;
const money = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
const aud = (cents: number) => money.format(cents / 100);
const kinds = Object.keys(copy.kinds) as ReviewKind[];
type Source = "up" | "westpac" | "manual" | "shopping";
type ActualRow = { id: string; source: Source; account: string; date: string; description: string; cents: number; review?: Review; reason?: string };
type Setting = { date: string } | { category: string; cents: number };

export default function ActualSpending({ onBack }: { onBack: () => void }) {
  const ledger = useExpenses();
  const bank = useBankSync(true);
  const config = useCategoryConfig();
  const westpac = useRecords<WestpacRow>(westpacRows);
  const coverage = useRecords<Coverage>(westpacCoverage);
  const reviews = useRecords<Review>(spendingReviews);
  const merchants = useRecords<Review & { merchant: string }>(merchantReviews);
  const settings = useRecords<Setting>(spendingSettings);
  const plans = useRecords<ForecastSpendingPlan>(forecastSpendingPlans);
  const [schedules, setSchedules] = useState<{ rows: ForecastSchedule[]; loading: boolean; error: boolean }>({ rows: [], loading: true, error: false });
  useEffect(() => subscribeForecastSchedules((rows) => setSchedules({ rows, loading: false, error: false }),
    () => setSchedules({ rows: [], loading: false, error: true })), []);
  const [showImport, setShowImport] = useState(false);
  const [source, setSource] = useState<Source | "all">("all");
  const [onlyReview, setOnlyReview] = useState(false);
  const [offset, setOffset] = useState(0);
  const [editing, setEditing] = useState<ActualRow | null>(null);
  const [status, setStatus] = useState("");
  const [deciding, setDeciding] = useState(false);
  const today = localDate(new Date());
  const payday = settings.rows.find((row) => row.id === "payday" && "date" in row);
  const anchor = payday && "date" in payday ? dateKey(payday.date) : null;
  const period = anchor ? fortnight(anchor, today, offset) : null;
  const through = period && period.end < today ? period.end : today;
  const accountNames = [...new Set([...coverage.rows, ...westpac.rows].map((row) => row.account))].sort();
  const reviewMap = new Map(reviews.rows.map((row) => [row.id, row]));
  const merchantMap = new Map(merchants.rows.map((row) => [row.merchant, row]));
  const category = (name: string) => normalizeConfiguredCategory(name, config.expenseAliases);
  const adjustments = new Map<string, number>();
  for (const row of ledger.expenses) if (row.transactionType === "amendment" && row.amendsExpenseId) {
    adjustments.set(row.amendsExpenseId, (adjustments.get(row.amendsExpenseId) ?? 0) + Math.round(row.amount * 100));
  }
  const expenses: ActualRow[] = ledger.expenses.filter((row) => row.transactionType !== "amendment").map((row) => {
    const source = row.source === "up-bank" ? "up" : row.source === "shopping-transfer" ? "shopping" : "manual";
    const account = BANK_ACCOUNTS.find(({ key }) => key === row.sourceAccount)?.label ?? "";
    const id = `expense-${row.id}`;
    const cents = Math.round(row.amount * 100) + (adjustments.get(row.id) ?? 0);
    const review = reviewMap.get(id);
    const ambiguous = reviewHint(row.description, Math.round(row.amount * 100));
    return { id, source, account, cents, description: row.description,
      date: localDate(new Date(row.sourceOccurredAtMs ?? row.createdAtMs)),
      review: review ?? (ambiguous ? undefined : { kind: cents < 0 ? "refund" : "spending", category: row.category }),
      reason: copy.ambiguous };
  });
  const manualKeys = new Set(expenses.filter((row) => row.source === "manual").map((row) => `${row.date}:${row.cents}`));
  const imported: ActualRow[] = westpac.rows.map((row) => {
    const id = `westpac-${row.id}`;
    const possible = manualKeys.has(`${row.date}:${row.cents}`);
    const ambiguous = reviewHint(row.description, row.cents);
    return { ...row, id, source: "westpac", review: reviewMap.get(id),
      reason: possible ? copy.possibleManual : ambiguous ? copy.ambiguous : copy.unfamiliar };
  });
  const bankMovements = [...expenses.filter((row) => row.source === "up"), ...imported]
    .map((row) => ({ ...row, account: `${row.source}:${row.account}` }));
  const transferIds = possibleTransferIds(bankMovements);
  const rows = [...expenses, ...imported].map((row) => transferIds.has(row.id) && !reviewMap.has(row.id)
    ? { ...row, review: undefined, reason: copy.possibleTransfer }
    : row).filter((row) => row.review?.kind !== "rejected").sort((a, b) => b.date.localeCompare(a.date));
  const pendingCsv = rows.filter((row) => row.source === "westpac" && !row.review);
  const reviewRows = rows.filter((row) => row.source !== "westpac" && !row.review);
  const settled = rows.filter((row) => row.source !== "westpac" || row.review);
  const inPeriod = period ? settled.filter((row) => row.date >= period.start && row.date <= through) : settled;
  const totals = new Map<string, number>();
  if (period) for (const row of inPeriod) if (row.review) {
    const key = category(row.review.category);
    totals.set(key, (totals.get(key) ?? 0) + spendingCents(row.cents, row.review));
  }
  const budgets = new Map(settings.rows.flatMap((row) => "category" in row ? [[category(row.category), row.cents] as const] : []));
  const scheduleBudgets = new Map<string, number>();
  const scheduleById = new Map(schedules.rows.map((row) => [row.id, row]));
  if (period) for (const plan of plans.rows) {
    const schedule = scheduleById.get(plan.id);
    if (!schedule || plan.mode !== "budget") continue;
    const name = category(plan.category);
    const cents = scheduleOccurrencesBetween(schedule, period.start, period.end).reduce((sum, row) => sum + Math.round(row.amount * 100), 0);
    scheduleBudgets.set(name, (scheduleBudgets.get(name) ?? 0) + cents);
  }
  for (const [name, cents] of scheduleBudgets) budgets.set(name, cents);
  const categories = [...new Set([...config.expenses, ...budgets.keys(), ...totals.keys()])].filter(Boolean);
  const sources = [westpac, coverage, reviews, merchants, settings, ledger, plans, schedules];
  const loaded = sources.every((state) => !state.loading && !state.error);
  const permissionDenied = [westpac, coverage, reviews, merchants, settings, plans].some((state) => state.errorCode === "permission-denied");
  const visible = (onlyReview ? reviewRows : inPeriod).filter((row) => source === "all" || source === row.source);

  async function savePayday(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = dateKey(String(new FormData(event.currentTarget).get("date")));
    if (!value) return;
    try {
      await setDoc(doc(spendingSettings, "payday"), { date: value });
      setOffset(0);
      setStatus(copy.saved);
    } catch { setStatus(copy.error); }
  }

  async function saveBudget(event: FormEvent<HTMLFormElement>, name: string) {
    event.preventDefault();
    const raw = String(new FormData(event.currentTarget).get("budget"));
    if (!/^\d+(\.\d{1,2})?$/.test(raw)) return;
    const cents = Math.round(Number(raw) * 100);
    if (cents > 999999999) return;
    try {
      await setDoc(doc(spendingSettings, `budget-${encodeURIComponent(name)}`), { category: name, cents });
      setStatus(copy.saved);
    } catch { setStatus(copy.error); }
  }

  async function submitReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || deciding) return;
    const fields = new FormData(event.currentTarget);
    const kind = String(fields.get("kind")) as ReviewKind;
    const needsCategory = kind === "spending" || kind === "refund";
    const category = needsCategory ? String(fields.get("category")) : "";
    if (!kinds.includes(kind) || kind === "rejected") return;
    if (needsCategory && category !== "Other" && !categories.includes(category)) {
      setStatus(copy.needsCategory);
      return;
    }
    setDeciding(true);
    try {
      await saveSpendingReview(editing.id, editing.description, { kind, category }, kind === "spending" && fields.has("remember"), editing.source === "westpac" && !editing.review);
      setEditing(null);
      setStatus(copy.saved);
    } catch { setStatus(copy.error); }
    finally { setDeciding(false); }
  }

  async function rejectCsv(row: ActualRow) {
    if (deciding || !window.confirm(copy.rejectCsvConfirm(row.description))) return;
    setDeciding(true);
    try {
      await saveSpendingReview(row.id, row.description, { kind: "rejected", category: "" }, false, true);
      setStatus(copy.saved);
    } catch { setStatus(copy.error); }
    finally { setDeciding(false); }
  }

  const pendingAccept = editing?.source === "westpac" && !editing.review;
  function suggestReview(row: ActualRow) {
    const suggestedCategory = suggestSpendingCategory(row.description, categories, category, merchantMap.get(merchantKey(row.description))?.category);
    return suggestCsvReview(row.description, row.cents, suggestedCategory);
  }
  async function approveCsv(row: ActualRow) {
    if (deciding) return;
    const suggested = suggestReview(row);
    if (row.reason === copy.possibleManual || row.reason === copy.possibleTransfer ||
        (row.reason === copy.ambiguous && (suggested.kind === "spending" || suggested.kind === "other"))) {
      setEditing(row);
      setStatus("");
      return;
    }
    setDeciding(true);
    setStatus("");
    try {
      await saveSpendingReview(row.id, row.description, suggested, false, true);
      setStatus(copy.saved);
    } catch { setStatus(copy.error); }
    finally { setDeciding(false); }
  }
  const suggestion = editing && (editing.review ?? suggestReview(editing));

  return <main className="mx-auto max-w-md space-y-4 px-4 pt-4 pb-[calc(6rem+env(safe-area-inset-bottom))]">
    <header className="flex items-center justify-between"><h2 className="text-xl font-bold">{copy.title}</h2><button onClick={onBack}>{UI_TEXT.common.back}</button></header>
    {!loaded && <p role="status">{permissionDenied ? copy.accessDenied : sources.some((state) => state.error) ? copy.error : UI_TEXT.common.pleaseWait}</p>}
    <button className="rounded bg-blue-700 px-3 py-2 text-white" aria-expanded={showImport} onClick={() => setShowImport(!showImport)}>{copy.importAction}</button>
    {showImport && <WestpacImport accounts={accountNames} expenses={ledger.expenses} canWrite={loaded} />}
    {loaded && <>
      {!!pendingCsv.length && <section className="space-y-2 rounded-xl border p-3">
        <h3 className="font-semibold">{copy.pendingCsv} ({pendingCsv.length})</h3>
        <p className="text-sm">{copy.pendingCoverage(pendingCsv.length)}</p>
        <ul className="max-h-80 space-y-2 overflow-auto">
          {pendingCsv.map((row) => {
            const suggested = suggestReview(row);
            return <li key={row.id} className="rounded-lg border p-2">
            <div className="flex justify-between gap-2"><strong>{row.description}</strong><span>{aud(row.cents)}</span></div>
            <p className="text-sm">{row.date} · {row.account}</p>
            <p className="text-sm">{copy.suggestedCsvCategory(suggested.category || copy.kinds[suggested.kind])}</p>
            {row.reason !== copy.unfamiliar && <p className="text-sm">{row.reason}</p>}
            <div className="mt-2 flex flex-wrap gap-2">
              <button disabled={deciding} className="rounded bg-emerald-700 px-2 py-1 text-white disabled:opacity-50" onClick={() => void approveCsv(row)}>{copy.approveCsv}</button>
              <button disabled={deciding} className="rounded border px-2 py-1" onClick={() => void rejectCsv(row)}>{copy.rejectCsv}</button>
              <button disabled={deciding} className="rounded border px-2 py-1" onClick={() => { setEditing(row); setStatus(""); }}>{copy.changeCsvCategory}</button>
            </div>
          </li>;
          })}
        </ul>
      </section>}
      <details open={!anchor || undefined} className="rounded-xl border p-3">
        <summary className="cursor-pointer font-semibold">{copy.settings}</summary>
        <form onSubmit={(event) => void savePayday(event)} className="mt-2 flex flex-wrap items-end gap-2">
          <label>{copy.payday}<input key={anchor} className="input block" type="date" name="date" defaultValue={anchor ?? ""} required /></label>
          <button className="rounded border px-3 py-2">{UI_TEXT.common.save}</button>
        </form>
      </details>
      {period ? <div className="flex flex-wrap items-center justify-between gap-2">
        <button className="rounded border px-2 py-1" onClick={() => setOffset(offset - 1)}>{copy.prior}</button>
        <span>{period.start} – {period.end}</span>
        <button className="rounded border px-2 py-1 disabled:opacity-40" disabled={offset >= 0} onClick={() => setOffset(offset + 1)}>{copy.later}</button>
      </div> : <p>{copy.needsPayday}</p>}
      <section className="rounded-xl border p-3">
        <h3 className="font-semibold">{copy.coverage}</h3>
        {BANK_ACCOUNTS.map(({ key, label }) => {
          const synced = bank.statuses[key]?.lastSyncedAtMs;
          return <p key={key} className="text-sm">{bank.error ? copy.error : bank.loading ? UI_TEXT.common.pleaseWait : synced ? copy.upCoverage(label, localDate(new Date(synced))) : copy.neverSynced(label)}</p>;
        })}
        {!accountNames.length && <p className="text-amber-700 dark:text-amber-300">{copy.missing}</p>}
        {accountNames.map((account) => {
          const ranges = coverage.rows.filter((row) => row.account === account);
          const latest = ranges.map((row) => row.end).sort().at(-1);
          const warning = !latest || (period && !coversPeriod(ranges, period.start, through));
          return <div key={account} className="mt-2 text-sm">
            <p>{latest ? copy.coveredThrough(account, latest) : account}</p>
            {warning && <p className="text-amber-700 dark:text-amber-300">{latest && latest < through ? copy.stale : copy.missing}</p>}
          </div>;
        })}
      </section>
      {period && <section className="space-y-2 rounded-xl border p-3">
        <h3 className="font-semibold">{copy.budget}</h3>
        <p className="text-sm">{copy.actualHelp}</p>
        {categories.map((name) => {
          const actual = totals.get(name) ?? 0;
          const budget = budgets.get(name);
          return <details key={name} className="border-t pt-2">
            <summary className="cursor-pointer">
              <span className="font-medium">{name}</span>
              <span className="block text-sm">{copy.actual} {aud(actual)} · {budget === undefined ? copy.unbudgeted : `${copy.budget} ${aud(budget)} · ${copy.remaining} ${aud(budget - actual)}`}</span>
            </summary>
            {scheduleBudgets.has(name) ? <p className="mt-2 text-sm">{copy.fromForecastSchedules}</p> : <form onSubmit={(event) => void saveBudget(event, name)} className="mt-2 flex items-end gap-2">
              <label>{copy.budgetAmount(name)}<input key={budget} className="input block w-full" name="budget" type="number" min="0" max="9999999.99" step="0.01" defaultValue={budget === undefined ? "" : budget / 100} required /></label>
              <button className="rounded border px-3 py-2">{UI_TEXT.common.save}</button>
            </form>}
          </details>;
        })}
      </section>}
      <section className="space-y-2">
        <label>{copy.source} <select className="input" value={source} onChange={(event) => setSource(event.target.value as Source | "all")}>
          <option value="all">{copy.all}</option>
          {(["up", "westpac", "manual", "shopping"] as const).map((item) => <option key={item} value={item}>{copy[item]}</option>)}
        </select></label>
        <label className="block"><input type="checkbox" checked={onlyReview} onChange={(event) => setOnlyReview(event.target.checked)} /> {copy.reviewOnly} ({reviewRows.length})</label>
        {!visible.length && <p>{copy.empty}</p>}
        <ul className="max-h-[32rem] space-y-2 overflow-auto">{visible.map((row) => <li className="rounded-xl border p-3" key={row.id}>
          <div className="flex justify-between gap-2"><strong>{row.description}</strong><span>{aud(row.cents)}</span></div>
          <p className="text-sm">{row.date} · {copy[row.source]}{row.account ? ` · ${row.account}` : ""}</p>
          <p className="text-sm">{row.review ? `${copy.kinds[row.review.kind]}${row.review.category ? ` · ${category(row.review.category)}` : ""}` : row.reason}</p>
          <button className="mt-1 rounded border px-2 py-1" onClick={() => { setEditing(row); setStatus(""); }}>{row.source === "westpac" ? copy.changeCsvCategory : copy.review}</button>
        </li>)}</ul>
      </section>
    </>}
    {status && <p role="status">{status}</p>}
    {editing && <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4">
      <form onSubmit={(event) => void submitReview(event)} className="w-full max-w-sm space-y-3 rounded-xl bg-white p-4 dark:bg-slate-900" role="dialog" aria-modal="true" aria-label={copy.review}>
        <h3 className="font-semibold">{editing.description}</h3>
        <label className="block">{copy.classify}<select className="input w-full" name="kind" defaultValue={suggestion?.kind ?? ""} required>
          <option value="">{copy.none}</option>
          {kinds.filter((kind) => kind !== "rejected" && (kind !== "duplicate" || editing.source === "westpac")).map((kind) => <option key={kind} value={kind}>{copy.kinds[kind]}</option>)}
        </select></label>
        <label className="block">{copy.category}<select className="input w-full" name="category" defaultValue={category(suggestion?.category ?? "")}>
          <option value="">{copy.none}</option>
          {[...new Set([...categories, "Other"])].map((name) => <option key={name}>{name}</option>)}
        </select></label>
        <label className="block"><input type="checkbox" name="remember" /> {copy.remember}</label>
        {status && <p role="alert">{status}</p>}
        <div className="flex gap-2"><button type="button" disabled={deciding} onClick={() => setEditing(null)}>{UI_TEXT.common.cancel}</button><button disabled={deciding} className="rounded border px-3 py-2">{pendingAccept ? copy.approveCsv : UI_TEXT.common.save}</button></div>
      </form>
    </div>}
  </main>;
}
