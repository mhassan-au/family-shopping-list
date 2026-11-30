import { useState } from "react";
import { UI_TEXT } from "@/lib/uiText";
import { dateKey, detectBankExportMapping, localDate, parseImport, readCsv, type Mapping } from "@/lib/spending";
import { prepareWestpac, saveWestpac } from "@/lib/spendingStore";
import type { Expense } from "@/lib/types";

const copy = UI_TEXT.spending;
const initial: Mapping = { date: -1, description: -1, amount: -1, externalId: -1, layout: "DMY", debitNegative: true };
const mappingKey = "mygrocery-westpac-columns-v1";
const money = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
const fields = ["date", "description", "amount", "externalId"] as const;

function remembered() {
  try {
    const data = JSON.parse(localStorage.getItem(mappingKey) ?? "null");
    if (data?.mapping && fields.every((key) => Number.isInteger(data.mapping[key])) &&
        ["DMY", "MDY", "ISO"].includes(data.mapping.layout) && typeof data.mapping.debitNegative === "boolean") {
      return { mapping: data.mapping as Mapping, header: data.header === true };
    }
  } catch { /* Storage may be unavailable. */ }
  return { mapping: initial, header: true };
}

export default function WestpacImport({ accounts, expenses, canWrite }: { accounts: string[]; expenses: Expense[]; canWrite: boolean }) {
  const [state, setState] = useState(remembered);
  const [records, setRecords] = useState<string[][]>([]);
  const [accountChoice, setAccountChoice] = useState(accounts[0] ?? "");
  const [newAccount, setNewAccount] = useState("");
  const [startOverride, setStart] = useState<string | null>(null);
  const [endOverride, setEnd] = useState<string | null>(null);
  const [complete, setComplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [detected, setDetected] = useState(false);
  const account = (accountChoice || newAccount).trim().replace(/\s+/g, " ").toLowerCase();
  const { mapping, header } = state;
  const width = records.reduce((max, row) => Math.max(max, row.length), 0);
  const indexes = fields.map((field) => mapping[field]).filter((index, i) => i !== 3 || index !== -1);
  if ((mapping.credit ?? -1) >= 0) indexes.push(mapping.credit!);
  const mapped = indexes.every((index) => index >= 0 && index < width) && new Set(indexes).size === indexes.length;
  const parsed = mapped ? parseImport(records, mapping, header) : [];
  const valid = parsed.flatMap(({ row }) => row ? [row] : []);
  const dates = valid.map((row) => row.date).sort();
  const start = startOverride ?? dates[0] ?? "";
  const end = endOverride ?? dates.at(-1) ?? "";
  const errors = parsed.flatMap(({ line, error }) => error ? [copy.rowError(line, copy.fields[error])] : []);
  const rangeValid = Boolean(dateKey(start) && dateKey(end) && start <= end && end <= localDate(new Date()) && valid.every((row) => row.date >= start && row.date <= end));
  const manual = new Set(expenses.filter((expense) => !expense.source && expense.transactionType === "expense").map((expense) => `${localDate(new Date(expense.createdAtMs))}:${Math.round(expense.amount * 100)}`));
  const manualMatches = valid.filter((row) => manual.has(`${row.date}:${row.cents}`)).length;
  const idless = valid.some((row) => !row.externalId);
  const blockers = [
    !canWrite && copy.importAccessBlocked,
    (!account || account.length > 40) && copy.chooseImportAccount,
    !mapped && copy.invalidMap,
    mapped && !valid.length && !(complete && parsed.length === 0) && copy.noImportRows,
    idless && !complete && copy.confirmCompleteExport,
    (complete || idless) && !rangeValid && copy.invalidRange,
  ].filter((item) => item !== false);
  const canSave = blockers.length === 0;

  async function selectFile(file?: File) {
    setRecords([]);
    setResult("");
    setComplete(false);
    setDetected(false);
    setStart(null);
    setEnd(null);
    if (!file) return;
    setBusy(true);
    try {
      if (file.size > 2_000_000) throw new Error();
      const rows = readCsv(await file.text());
      if (!rows.length || rows.length > 5001 || rows.some((row) => row.length > 80)) throw new Error();
      const detectedMapping = detectBankExportMapping(rows);
      if (detectedMapping) {
        setState({ mapping: detectedMapping, header: true });
        setDetected(true);
      } else {
        setState(remembered());
      }
      setRecords(rows);
    } catch {
      setResult(copy.csvError);
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (busy || !canSave) return;
    setBusy(true);
    setResult("");
    try {
      const rows = await prepareWestpac(account, valid);
      const saved = await saveWestpac(rows, complete && !errors.length ? { account, start, end } : undefined);
      try { localStorage.setItem(mappingKey, JSON.stringify(state)); } catch { /* Optional preference. */ }
      setResult(saved.failed ? copy.partial(saved.imported) : copy.result(saved.imported, saved.existing ?? 0, errors.length));
    } catch {
      setResult(copy.error);
    } finally {
      setBusy(false);
    }
  }

  return <section className="space-y-3 rounded-xl border p-3">
    <h3 className="font-semibold">{copy.importAction}</h3>
    {!canWrite && <p className="text-sm">{copy.previewOnlyUnavailable}</p>}
    <fieldset disabled={busy} className="space-y-3">
      <label className="block">{copy.account}
        <select className="input w-full" value={accountChoice} onChange={(event) => setAccountChoice(event.target.value)}>
          <option value="">{copy.newAccount}</option>
          {accounts.map((label) => <option key={label}>{label}</option>)}
        </select>
      </label>
      {!accountChoice && <label className="block">{copy.newAccount}<input className="input w-full" maxLength={40} value={newAccount} onChange={(event) => setNewAccount(event.target.value)} /></label>}
      <p className="text-sm">{copy.accountHint}</p>
      <label className="block">{copy.selectFile}<input className="block w-full" type="file" accept=".csv,text/csv" onChange={(event) => void selectFile(event.target.files?.[0])} /></label>
      {!!records.length && <>
        <h4 className="font-semibold">{copy.mapping}</h4>
        {detected && <p className="text-sm">{copy.detectedIdless}</p>}
        <label className="block"><input type="checkbox" checked={header} onChange={(event) => setState({ mapping, header: event.target.checked })} /> {copy.firstRowHeader}</label>
        {[...fields, "credit" as const].map((field) => <label key={field} className="block">{field === "externalId" ? copy.transactionId : field === "amount" ? copy.debitColumn : field === "credit" ? copy.creditColumn : copy[field]}
          <select className="input w-full" value={mapping[field] ?? -1} onChange={(event) => setState({ header, mapping: { ...mapping, [field]: Number(event.target.value) } })}>
            <option value={-1}>{copy.none}</option>
            {Array.from({ length: width }, (_, index) => <option key={index} value={index}>{copy.column(index + 1)}{header && records[0][index] ? ` · ${records[0][index]}` : ""}</option>)}
          </select>
        </label>)}
        <label className="block">{copy.dateLayout}
          <select className="input w-full" value={mapping.layout} onChange={(event) => setState({ header, mapping: { ...mapping, layout: event.target.value as Mapping["layout"] } })}>
            <option value="DMY">DD/MM/YYYY</option><option value="ISO">YYYY-MM-DD</option><option value="MDY">MM/DD/YYYY</option>
          </select>
        </label>
        {(mapping.credit ?? -1) < 0 && <label className="block"><input type="checkbox" checked={mapping.debitNegative} onChange={(event) => setState({ header, mapping: { ...mapping, debitNegative: event.target.checked } })} /> {copy.debitNegative}</label>}
        <label className="block"><input type="checkbox" checked={complete} onChange={(event) => setComplete(event.target.checked)} /> {copy.complete}</label>
        {(complete || idless) && <div className="grid grid-cols-2 gap-2">
          <label>{copy.rangeStart}<input className="input w-full" type="date" value={start} onChange={(event) => setStart(event.target.value)} /></label>
          <label>{copy.rangeEnd}<input className="input w-full" type="date" value={end} onChange={(event) => setEnd(event.target.value)} /></label>
        </div>}
        {(complete || idless) && dates.length > 0 && <p className="text-sm">{copy.prefilledExportDates}</p>}
        {idless && <p className="text-sm">{copy.idless}</p>}
        {!!manualMatches && <p className="text-sm">{copy.possibleMatches(manualMatches)}</p>}
        <h4 className="font-semibold">{copy.preview}</h4>
        <p className="text-sm">{copy.previewAmounts}</p>
        <ul className="max-h-56 overflow-auto text-sm">{valid.map((row, index) => <li className="border-b py-1" key={index}>{row.date} · {row.description} · {money.format(row.cents / 100)}</li>)}</ul>
        {!!errors.length && <ul className="max-h-28 overflow-auto text-sm text-rose-700 dark:text-rose-300">{errors.map((error) => <li key={error}>{error}</li>)}</ul>}
        {!canSave && <div id="csv-import-blockers" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100" aria-live="polite">
          <p className="font-semibold">{copy.beforeImport}</p>
          <ul className="list-disc space-y-1 pl-5">{blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}</ul>
        </div>}
        <button className="w-full rounded bg-blue-700 px-3 py-2 text-white disabled:opacity-50" aria-describedby={!canSave ? "csv-import-blockers" : undefined} disabled={!canSave} onClick={() => void confirm()}>{copy.saveImport}</button>
      </>}
    </fieldset>
    {busy && <p role="status">{UI_TEXT.common.pleaseWait}</p>}
    {result && <p role="status">{result}</p>}
  </section>;
}
