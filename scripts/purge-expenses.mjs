import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const expenseActions = new Set([
  "daily_expense_adjusted", "daily_expense_excluded",
  "daily_expense_selection_changed", "daily_expense_amount_locked",
]);
const collections = ["expenses", "westpac_rows", "spending_reviews", "forecast_audit"];

export function planPurge(project, documents) {
  const prefix = `projects/${project}/databases/(default)/documents/`;
  const byCollection = Object.fromEntries(collections.map((name) => [name, []]));
  const seen = new Set();
  for (const collection of collections) {
    for (const doc of documents[collection]) {
      const path = doc.name?.slice(prefix.length) ?? "";
      const [actualCollection, id, extra] = path.split("/");
      if (!doc.name?.startsWith(prefix) || actualCollection !== collection || !id || extra !== undefined ||
          !doc.updateTime || seen.has(doc.name)) throw new Error("Unexpected document in scan. No plan created.");
      seen.add(doc.name);
      byCollection[collection].push({ id, name: doc.name, updateTime: doc.updateTime, action: doc.fields?.action?.stringValue });
    }
  }
  const relatedReviews = new Set([
    ...byCollection.expenses.map(({ id }) => `expense-${id}`),
    ...byCollection.westpac_rows.map(({ id }) => `westpac-${id}`),
  ]);
  byCollection.spending_reviews = byCollection.spending_reviews.filter(({ id }) => relatedReviews.has(id));
  byCollection.forecast_audit = byCollection.forecast_audit.filter(({ action }) => expenseActions.has(action));
  const rows = Object.values(byCollection).flat().sort((a, b) => a.name.localeCompare(b.name));
  const counts = Object.fromEntries(collections.map((name) => [name, byCollection[name].length]));
  const digest = createHash("sha256").update(JSON.stringify([project, rows.map(({ name, updateTime }) => [name, updateTime])])).digest("hex");
  return { rows, counts, digest };
}

async function main() {
  const args = process.argv.slice(2);
  const [project, option, confirmation] = args;
  const apply = option === "--apply";
  if (!/^[a-z][a-z0-9-]{4,29}$/.test(project ?? "") ||
      (args.length !== 1 && !(apply && args.length === 3 && /^[a-f0-9]{64}$/.test(confirmation)))) {
    throw new Error("Usage: node scripts/purge-expenses.mjs PROJECT_ID [--apply REVIEWED_DIGEST]");
  }
  const emulator = process.env.FIRESTORE_EMULATOR_HOST;
  if (emulator && (project !== "demo-family-shopping-list" || !/^(127\.0\.0\.1|localhost):\d+$/.test(emulator))) {
    throw new Error("Emulator mode requires the local demo-family-shopping-list project.");
  }
  const token = emulator ? "owner" : process.env.FIRESTORE_PURGE_TOKEN;
  if (!token?.trim()) throw new Error("Set FIRESTORE_PURGE_TOKEN to an administrator's short-lived Google Cloud access token.");
  const origin = emulator ? `http://${emulator}` : "https://firestore.googleapis.com";
  const base = `${origin}/v1/projects/${project}/databases/(default)/documents`;
  async function request(path, body) {
    const response = await fetch(`${base}${path}`, {
      method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(30000),
      headers: { Authorization: `Bearer ${token.trim()}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new Error(`Firestore returned HTTP ${response.status}.`);
    return response.json();
  }
  async function scan() {
    const source = {};
    for (const collection of collections) {
      const rows = [];
      let pageToken;
      do {
        const params = new URLSearchParams({ pageSize: "200", "mask.fieldPaths": "action" });
        if (pageToken) params.set("pageToken", pageToken);
        const page = await request(`/${collection}?${params}`);
        rows.push(...(page.documents ?? []));
        pageToken = page.nextPageToken;
      } while (pageToken);
      source[collection] = rows;
    }
    return planPurge(project, source);
  }
  const plan = await scan();
  console.log(JSON.stringify({ project, mode: apply ? "apply" : "dry-run", counts: plan.counts, digest: plan.digest }, null, 2));
  if (!apply) return;
  if (confirmation !== plan.digest) throw new Error("The deletion list changed. Review a new dry run before applying.");
  let committed = 0;
  try {
    for (let i = 0; i < plan.rows.length; i += 100) {
      const writes = plan.rows.slice(i, i + 100).map(({ name, updateTime }) => ({ delete: name, currentDocument: { updateTime } }));
      await request(":commit", { writes });
      committed += writes.length;
    }
  } catch (error) {
    console.error(`${committed} deletions confirmed. Run a new dry run to verify the remaining records.`);
    throw error;
  }
  const remaining = await scan();
  console.log(JSON.stringify({ committed, remaining: remaining.counts }, null, 2));
  if (remaining.rows.length) throw new Error("Eligible records still exist. Check for concurrent writes.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Purge failed.");
    process.exitCode = 1;
  });
}
