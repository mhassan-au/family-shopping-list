import test from "node:test";
import assert from "node:assert/strict";
import { coversPeriod, fortnight, importIdentities, parseImport, possibleTransferIds, readCsv, reviewHint, spendingCents, type ImportedRow, type Mapping } from "../lib/spending";
import { suggestCsvReview, suggestSpendingCategory } from "../lib/spending";
import { detectBankExportMapping } from "../lib/spending";

test("verified export headers map separate amounts and ignore account, balance and serial fields", () => {
  const records = readCsv("Bank Account,Date,Narrative,Debit Amount,Credit Amount,Balance,Categories,Serial\nTest account,30/11/2026,Groceries,30,,100,Groceries,\nTest account,30/11/2026,Groceries,30,,70,Groceries,\nTest account,30/11/2026,Refund,,10,80,,");
  const mapping = detectBankExportMapping(records);
  assert.ok(mapping);
  assert.equal(mapping.externalId, -1);
  const rows = parseImport(records, mapping, true).flatMap(({ row }) => row ? [row] : []);
  assert.deepEqual(rows.map((row) => row.cents), [3000, 3000, -1000]);
  assert.equal(new Set(importIdentities("test", rows)).size, 3);
  assert.equal(detectBankExportMapping([["date", "description", "amount"], ...records.slice(1)]), null);
});

test("category suggestions prioritize remembered choices, then merchant rules, then Other", () => {
  const categories = ["Grocery", "Petrol", "Takeaway", "Toy", "Other"];
  const normalize = (category: string) => category === "Restaurant" ? "Takeaway" : category;
  const suggest = (merchant: string, remembered?: string) => suggestSpendingCategory(merchant, categories, normalize, remembered);
  assert.equal(suggest("COLES 123"), "Grocery");
  assert.equal(suggest("COLES 123", "Toy"), "Toy");
  assert.equal(suggest("AMPOL SERVICE STATION"), "Petrol");
  assert.equal(suggest("UBER EATS"), "Takeaway");
  assert.equal(suggest("UNRECOGNIZED"), "Other");
  assert.deepEqual(suggestCsvReview("Credit card payment", 2000, "Other"), { kind: "repayment", category: "" });
  assert.deepEqual(suggestCsvReview("COLES REFUND", -2000, "Grocery"), { kind: "refund", category: "Grocery" });
});

const mapping: Mapping = { date: 0, description: 1, amount: 2, externalId: -1, layout: "DMY", debitNegative: true };

test("CSV mapping handles quoted commas and rejects invalid calendar dates and amounts", () => {
  const parsed = parseImport(readCsv('when,who,value\r\n23/12/2026,"Groceries, ""Shop""",-34.50\r\n31/02/2026,Petrol,-20\r\n24/12/2026,Snack,5abc'), mapping, true);
  assert.deepEqual(parsed[0].row, { date: "2026-12-23", description: 'Groceries, "Shop"', cents: 3450, externalId: "" });
  assert.equal(parsed[1].error, "date");
  assert.equal(parsed[2].error, "amount");
});

test("repeat and overlapping exports deduplicate by occurrence count within an account", () => {
  const purchase: ImportedRow = { date: "2026-12-23", cents: 1500, description: "Groceries", externalId: "" };
  const other = { ...purchase, date: "2026-12-24" };
  const original = importIdentities("debit", [purchase, purchase, other]);
  assert.equal(new Set(original).size, 3);
  assert.deepEqual(importIdentities("debit", [purchase, purchase, other]), original);
  const next = importIdentities("debit", [other, { ...purchase, date: "2026-12-25" }]);
  assert.deepEqual(next.filter((id) => original.includes(id)), [original[2]]);
  assert.notEqual(importIdentities("card", [purchase])[0], original[0]);
  assert.equal(importIdentities("card", [{ ...purchase, externalId: "bank-id" }])[0],
    importIdentities("card", [{ ...other, externalId: "bank-id" }])[0]);
});

test("credit card exports can map separate debit and credit columns", () => {
  const rows = readCsv("23/12/2026,Purchase,35.20,\n24/12/2026,Refund,,4.20\n24/12/2026,Ambiguous,2,1");
  const parsed = parseImport(rows, { ...mapping, credit: 3 }, false);
  assert.equal(parsed[0].row?.cents, 3520);
  assert.equal(parsed[1].row?.cents, -420);
  assert.equal(parsed[2].error, "amount");
});

test("own-account transfers and repayments do not count as spending and refunds reduce it", () => {
  const transfer = 5000, repayment = 10000, purchase = 3400, refund = -1000;
  assert.equal(reviewHint("Transfer from Up", -transfer), true);
  assert.equal(reviewHint("Credit card repayment", repayment), true);
  assert.equal(reviewHint("Grocer", refund), true);
  assert.deepEqual([...possibleTransferIds([
    { id: "up-debit", account: "up", date: "2026-12-23", cents: transfer },
    { id: "westpac-credit", account: "westpac", date: "2026-12-24", cents: -transfer },
    { id: "same-account-refund", account: "up", date: "2026-12-23", cents: -transfer },
  ])], ["up-debit", "westpac-credit"]);
  assert.equal(spendingCents(-transfer, { kind: "transfer", category: "" }), 0);
  assert.equal(spendingCents(transfer, { kind: "transfer", category: "" }), 0);
  assert.equal(spendingCents(repayment, { kind: "repayment", category: "" }), 0);
  assert.equal(spendingCents(purchase, { kind: "spending", category: "Grocery" }) +
    spendingCents(refund, { kind: "refund", category: "Grocery" }), 2400);
  assert.equal(spendingCents(purchase, { kind: "duplicate", category: "" }), 0);
  assert.equal(spendingCents(purchase, { kind: "rejected", category: "" }), 0);
});

test("payday alignment works across a year boundary and coverage rejects gaps", () => {
  const period = fortnight("2026-12-24", "2027-01-01");
  assert.deepEqual(period, { start: "2026-12-24", end: "2027-01-06" });
  const first = { account: "debit", start: period.start, end: "2026-12-31" };
  const second = { account: "debit", start: "2027-01-02", end: period.end };
  assert.equal(coversPeriod([first, second], period.start, period.end), false);
  assert.equal(coversPeriod([first, { ...second, start: "2027-01-01" }], period.start, period.end), true);
  assert.equal(coversPeriod([], period.start, period.end), false);
});
