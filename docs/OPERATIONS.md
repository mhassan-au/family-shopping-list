# Operations and troubleshooting

## One-time expense reset

`scripts/purge-expenses.mjs` clears every document in `expenses` and `westpac_rows`, along with linked `spending_reviews` and the daily-expense actions in `forecast_audit`. This includes December records. It preserves pending Up rows, processed Up markers, bank-sync audits, Forecast schedules, and opening balances. CSV files can recreate deleted rows, so import only the dates you want in the fresh ledger.

Back up the affected collections before applying. Pause imports and review writes during the reset. In PowerShell, sign into Google Cloud with an administrator account, then obtain a short-lived token without printing it:

```powershell
$env:FIRESTORE_PURGE_TOKEN = (gcloud auth print-access-token)
node scripts/purge-expenses.mjs YOUR_PROJECT_ID
```

Verify the project ID and counts. To apply, copy the dry-run digest exactly:

```powershell
node scripts/purge-expenses.mjs YOUR_PROJECT_ID --apply REVIEWED_DIGEST
Remove-Item Env:FIRESTORE_PURGE_TOKEN
```

The script refuses a changed plan. It deletes in atomic batches with document-version checks and verifies the remaining counts. If a batch fails, run a new dry run to assess what remains before retrying.

Verify Forecast reconciliation on the test branch with synthetic accepted Up and CSV rows. Set a payday in Actual spending. In **Settings → Forecast schedules → Expenses**, choose **Variable budget** and pair a schedule with its category, or choose **Fixed bill** and enter distinctive text from its bank description. Check that a matched bill appears once at the actual value and date and that accepted spending reduces the remaining budget reserve. Publish the updated Rules to the test project before checking these settings.

Publish the updated Firestore Rules before releasing the Actual spending UI and its Up acceptance change. In an isolated test project, use synthetic transactions to verify that a repeat or overlapping export reports existing rows, that contributor devices cannot access the new collections, and that the Up Accept/Reject workflow still saves and deduplicates correctly. In **Expenses → Actual spending**, set a known payday and enter budgets for the categories you want to track. Use a consistent bank or card label and mapping. For an export without transaction IDs, select a complete inclusive date range. Map a signed amount column or separate debit and credit columns. Accept or reject queued rows after import. Coverage is recorded only for complete imports with zero invalid rows.

## Routine workflow

```bash
npm install
npm run dev
npm test
npx tsc --noEmit
npx eslint app components hooks lib --no-cache
npm run build
```

The build script runs the tests before invoking Next.js, which makes the normal Vercel build fail fast when a tested money-input, bank-sync, URL-origin, security-header, or Firestore security contract regresses.

Security reviews should also run `npm audit` without automatically applying dependency changes. Firestore Rules publication remains a separate Firebase Console action and is not performed by Vercel.

After publishing Rules that introduce the Personal Loan Ledger, verify one owner-only loan and partial repayment, then confirm a contributor device cannot open the page or access `personal_loans` and `personal_loan_repayments` directly.

After recording a Personal Loan repayment, open Forecast for that month and confirm exactly one `Loan repayment: <lender>` outgoing entry appears on the repayment date with the recorded amount.

After publishing Rules that introduce Wish List, create a Wish and add a partial saving. Confirm the saving appears once as an outgoing Daily Projection entry. Withdraw part of it and confirm an incoming entry appears, an over-withdrawal is rejected, termination refunds the remaining balance, and neither the Wish nor its transaction history can be deleted. Confirm a contributor cannot read `wishes` or `wish_transactions`.

After publishing Rules that introduce the Improvement Log, add and edit one Inbox entry, remove it, then complete another entry with a resolution summary. Confirm the History entry cannot be edited or deleted and a contributor device cannot read `improvement_logs` directly.

After publishing Rules that add transaction-level Forecast overrides, open one actual daily Expenses total, exclude a transaction with a reason, and confirm the Forecast total and audit entry update. Add another Expense on that date and confirm it is included automatically. Also verify that a manually locked total remains unchanged until switched back to selected transactions.

After publishing Rules that add recurring occurrence exclusions, exclude one recurring expense on today’s row with a reason. Confirm that only that occurrence disappears, its audit record appears, the recurring Settings entry remains active, and future occurrences remain visible.

After publishing Rules that validate effective-dated schedule deactivation, deactivate one recurring income and one recurring expense using past or future dates. Confirm occurrences before each effective date remain, occurrences on and after it disappear, the audit trail records the chosen date, and a date before the schedule start is rejected.

Verify individual Forecast schedule deletion in an isolated test project. Confirm that owner devices can delete inactive income and expense schedules and that attempted deletes of active schedules or deletes by contributors are denied.

After publishing Rules that add signed Forecast adjustments, create a `100` Adjustment and confirm the projected balance increases by $100. Create a `-100` Adjustment and confirm it decreases by $100. Confirm ordinary one-off income and expense entries still reject negative values.

## Device lifecycle

### Add

1. Let the person sign in.
2. Find the UID under `pending_devices`.
3. Create the matching approved-device document.
4. Ask the user to press **Check approval**.

### Rename

Change only the `name` field in the approved-device document. The name is for Firebase Console administration.

### Remove

Delete the approved-device document and corresponding anonymous Authentication user.

## Common problems

### “Missing or insufficient permissions” during login

- Confirm Anonymous Authentication is enabled.
- Confirm the published Rules match `firestore.rules`.
- Confirm the login performs anonymous authentication before reading the user record.

### Approved user remains on waiting screen

- Verify the approved document ID exactly matches the pending UID.
- Verify `approved` is a boolean set to `true`, not a string.
- Press **Check approval**, then fully close/reopen the app if needed.

### List does not update promptly

- Check the sticky footer for Offline or Syncing status.
- Reopen the app to restart the Firestore connection.
- The app uses persistent local cache and forced long polling for mobile-network reliability.

### Expected price is not shown

- Price history is created only after an item is completed with a price greater than zero.
- Item-name matching ignores capitalization but otherwise requires the same spelling.
- A device adding the item while fully offline can show the expected price only if that history record is already in its local Firestore cache.

### Local server is unavailable

Run `npm run dev` and open `http://localhost:3000`.

### Production did not update

- Confirm the Git push reached `main`.
- Check the Vercel deployment status.
- Fully close/reopen an installed PWA or clear its site cache if it retains an old build.

### One UP account does not sync

- Confirm that account's server-only token exists in the current environment: `UP_API_TOKEN_PEU` or `UP_API_TOKEN_SHAMIR`.
- Restart the local server or redeploy Vercel after changing environment variables.
- Confirm the current device has `bank_admin_devices/{uid}.approved` set to boolean `true`.
- Each account records its own checkpoint under `bank_sync`; a 48-hour overlap is queried automatically.
- Confirm the published Rules include `bank_sync_audit`; successful sync responses are withheld if their audit event cannot be recorded.

### Review imported transactions

Up and CSV acceptance prefill a category from remembered merchant choices, then known merchant patterns. Unrecognized merchants fall back to Other. Verify the proposed category before accepting and use Reject to exclude a queued transaction. Review possible matches with historical manual entries before counting the import.

### Clearing the shopping list

Use **Clear completed** to clear the shopping list. Record the purchase by accepting the corresponding bank transaction.

## Firestore housekeeping

Periodically remove:

- Pending-device records already approved
- Approved-device records for retired devices
- Anonymous Authentication users for retired browsers
- Old completed shopping items using the app’s completed-items popup

Do not delete active household user documents or active approval documents.

## Backup

For this small app, periodic manual export of important Firestore documents is sufficient. Do not store exported password hashes or device UIDs in the Git repository.
