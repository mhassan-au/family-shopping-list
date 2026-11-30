export type DateLayout = "ISO" | "DMY" | "MDY";
export type Mapping = { date: number; description: number; amount: number; credit?: number; externalId: number; layout: DateLayout; debitNegative: boolean };
export type ImportedRow = { date: string; description: string; cents: number; externalId: string };
export type ReviewKind = "spending" | "refund" | "transfer" | "repayment" | "duplicate" | "other" | "rejected";
export type Review = { kind: ReviewKind; category: string };
export type Coverage = { account: string; start: string; end: string };
type ImportError = "date" | "description" | "amount" | "externalId";

export function detectBankExportMapping(records: string[][]): Mapping | null {
  const headings = records[0]?.map((value) => value.trim().toLowerCase()) ?? [];
  const expected = ["bank account", "date", "narrative", "debit amount", "credit amount", "balance", "categories", "serial"];
  if (headings.length !== expected.length || expected.some((heading) => headings.filter((value) => value === heading).length !== 1)) return null;
  const date = headings.indexOf("date");
  if (!records.slice(1).some((row) => dateKey(row[date] ?? "", "DMY"))) return null;
  return {
    date,
    description: headings.indexOf("narrative"),
    amount: headings.indexOf("debit amount"),
    credit: headings.indexOf("credit amount"),
    externalId: -1,
    layout: "DMY",
    debitNegative: false,
  };
}

export function readCsv(input: string): string[][] {
  const records: string[][] = [];
  let row: string[] = [], field = "", quoted = false, closed = false;
  input = input.replace(/^\uFEFF/, "");
  for (let i = 0; i <= input.length; i++) {
    const c = input[i];
    if (quoted) {
      if (c === undefined) throw new Error("CSV quote");
      if (c === '"' && input[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') { quoted = false; closed = true; }
      else field += c;
    } else if (c === "," || c === "\n" || c === "\r" || c === undefined) {
      row.push(field);
      field = "";
      closed = false;
      if (c !== ",") {
        if (row.some((value) => value.trim())) records.push(row);
        row = [];
        if (c === "\r" && input[i + 1] === "\n") i++;
      }
    } else if (c === '"' && !field && !closed) quoted = true;
    else if (closed || c === '"') throw new Error("CSV quote");
    else field += c;
  }
  return records;
}

export function dateKey(value: string, layout: DateLayout = "ISO"): string | null {
  const parts = value.trim().split(/[-/.]/);
  if (parts.length !== 3) return null;
  const [y, m, d] = layout === "ISO" ? parts : layout === "DMY" ? [parts[2], parts[1], parts[0]] : [parts[2], parts[0], parts[1]];
  if (!/^\d{4}$/.test(y) || !/^\d{1,2}$/.test(m) || !/^\d{1,2}$/.test(d)) return null;
  const key = [y, m.padStart(2, "0"), d.padStart(2, "0")].join("-");
  const time = new Date(key);
  return Number.isFinite(+time) && time.toISOString().slice(0, 10) === key ? key : null;
}

export function parseImport(records: string[][], mapping: Mapping, header: boolean) {
  function parseCents(amount: string) {
    if (!/^[+-]?\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(amount)) return NaN;
    return Math.round(Number(amount.replace(/[$,]/g, "")) * 100);
  }
  const parsed = records.slice(header ? 1 : 0).map((row, i) => {
    const date = dateKey(row[mapping.date] ?? "", mapping.layout);
    const description = (row[mapping.description] ?? "").trim().replace(/\s+/g, " ");
    const amount = (row[mapping.amount] ?? "").trim();
    let cents = parseCents(amount) * (mapping.debitNegative ? -1 : 1);
    if (mapping.credit !== undefined && mapping.credit >= 0) {
      const credit = (row[mapping.credit] ?? "").trim();
      const outgoing = amount ? Math.abs(parseCents(amount)) : 0;
      const incoming = credit ? Math.abs(parseCents(credit)) : 0;
      cents = outgoing && incoming ? NaN : outgoing - incoming;
    }
    const externalId = (row[mapping.externalId] ?? "").trim();
    const error: ImportError | null = !date ? "date" : !description || description.length > 160 ? "description"
      : !cents || Math.abs(cents) > 999999999 ? "amount"
      : externalId.length > 160 ? "externalId" : null;
    return { line: i + (header ? 2 : 1), error, row: error || !date ? null : { date, description, cents, externalId } };
  });
  const byId = new Map<string, ImportedRow>();
  const conflicts = new Set<string>();
  for (const { row } of parsed) if (row?.externalId) {
    const previous = byId.get(row.externalId);
    if (previous && (previous.cents !== row.cents || previous.date !== row.date || previous.description !== row.description)) {
      conflicts.add(row.externalId);
    }
    byId.set(row.externalId, row);
  }
  return parsed.map((entry) => entry.row && conflicts.has(entry.row.externalId)
    ? { ...entry, row: null, error: "externalId" as const }
    : entry);
}

export const merchantKey = (description: string) => description.trim().toLowerCase().replace(/\s+/g, " ");

const categoryPatterns: [RegExp, string][] = [
  [/\b(7[ -]?eleven fuel|ampol|caltex|bp|shell|united petroleum|metro petroleum|petrol|fuel)\b/i, "Petrol"],
  [/\b(woolworths?|coles|aldi|iga|costco|harris farm|supermarket|grocer(?:y|ies)?)\b/i, "Grocery"],
  [/\b(uber\s*eats|doordash|menulog|mcdonald'?s|kfc|hungry jack'?s|takeaway|restaurant|pizza|cafe)\b/i, "Restaurant"],
  [/\b(toyworld|toys? r us|lego|smiggle|toys?)\b/i, "Toy"],
  [/\b(childcare|daycare|school canteen|kids meals?)\b/i, "Kids Meal"],
  [/\b(opal travel|myki|translink|uber trip|toll|parking)\b/i, "Transport"],
];

export function suggestSpendingCategory(description: string, categories: readonly string[], normalize: (category: string) => string, remembered?: string) {
  const inferred = categoryPatterns.find(([pattern]) => pattern.test(description))?.[1];
  return [remembered, inferred, "Other"].flatMap((category) => category ? [normalize(category)] : [])
    .find((category) => categories.includes(category)) ?? "Other";
}

export function suggestCsvReview(description: string, cents: number, category: string): Review {
  if (/\b(card repayment|credit card payment|credit card repayment|payment received)\b/i.test(description)) return { kind: "repayment", category: "" };
  if (/\b(own[- ]account transfer|internal transfer)\b/i.test(description)) return { kind: "transfer", category: "" };
  if (cents < 0) return /\b(refund|reversal)\b/i.test(description) ? { kind: "refund", category } : { kind: "other", category: "" };
  return { kind: "spending", category };
}

export function importIdentities(account: string, rows: ImportedRow[]) {
  const counts = new Map<string, number>();
  return rows.map((row) => {
    const fingerprint = JSON.stringify([account, row.date, merchantKey(row.description), row.cents]);
    const ordinal = (counts.get(fingerprint) ?? 0) + 1;
    if (!row.externalId) counts.set(fingerprint, ordinal);
    return row.externalId ? JSON.stringify([account, "id", row.externalId]) : JSON.stringify([fingerprint, ordinal]);
  });
}

const DAY = 86400000;
const day = (date: string) => Date.parse(date + "T00:00:00Z") / DAY;
const keyAt = (value: number) => new Date(value * DAY).toISOString().slice(0, 10);

export function fortnight(anchor: string, today: string, offset = 0) {
  const start = day(anchor) + (Math.floor((day(today) - day(anchor)) / 14) + offset) * 14;
  return { start: keyAt(start), end: keyAt(start + 13) };
}

export function coversPeriod(ranges: Coverage[], start: string, end: string) {
  let next = day(start);
  for (const range of [...ranges].sort((a, b) => a.start.localeCompare(b.start))) {
    if (day(range.start) > next) break;
    next = Math.max(next, day(range.end) + 1);
  }
  return next > day(end);
}

export function reviewHint(description: string, cents: number): boolean {
  return cents < 0 || /\b(transfer|repayment|payment received|bpay|credit card payment)\b/i.test(description);
}

type BankMovement = { id: string; account: string; date: string; cents: number };

export function possibleTransferIds(rows: BankMovement[]) {
  const credits = new Map<string, BankMovement[]>();
  for (const row of rows) if (row.cents < 0) {
    const key = `${row.date}:${-row.cents}`;
    const entries = credits.get(key) ?? [];
    entries.push(row);
    credits.set(key, entries);
  }
  const result = new Set<string>();
  for (const row of rows) if (row.cents > 0) {
    for (let delta = -2; delta <= 2; delta++) {
      const key = `${keyAt(day(row.date) + delta)}:${row.cents}`;
      for (const credit of credits.get(key) ?? []) if (credit.account !== row.account) {
        result.add(row.id);
        result.add(credit.id);
      }
    }
  }
  return result;
}

export function spendingCents(cents: number, review?: Review) {
  if (review?.kind === "refund") return -Math.abs(cents);
  return (!review || review.kind === "spending") && cents > 0 ? cents : 0;
}

export function localDate(date: Date) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}
