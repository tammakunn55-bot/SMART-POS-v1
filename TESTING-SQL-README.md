# SMART-POS: SQL and test alignment

Application baseline: v1.0.11, schema 103. The canonical installer remains
`SMART-POS-setup 2.sql`; `SMART-POS-backup-id-audit.sql` is not an installer.
No database changes were made by the test alignment. The installer is for a
new Supabase project or a database already installed with schema 102 or 103, not an
upgrade script for older databases. Back up before any production operation.
Do not run the backup/audit SQL as an installer.

Run from repository root with Node.js 20+:
```
node --test tests/*.test.mjs
```
Tests are local, do not connect to Supabase, and do not mutate a database.
They cover existing domain/stock/sync/auth/UI contracts and static SQL/RPC
contracts. SQL text assertions are not a PostgreSQL execution or security test.
The RPC argument test checks the declared names, not actual PostgREST calls.

`sql/verify-schema.sql` is a read-only catalog inspection for Supabase SQL Editor.
Check all 19 tables are present with RLS enabled; inspect function signatures,
permissions and policies. SQL Editor uses a privileged session, not the app's
end-user JWT. These queries cannot prove RLS or transaction behavior.

Before production, use a separate Supabase test project and a test owner:
1. Install the canonical SQL on an empty project; sign in and bootstrap owner.
2. Test sale, retry same bill, stock deduction, fractional units and insufficient stock.
3. Test credit limit, purchase retry, returns, payments and cash reconciliation.
4. Test unauthorized/anonymous access, owner access, and offline queue recovery.
5. Verify on iPad and a second device; check actual server results and logs.
Do not reset or re-run an installer on a live database just to fix local tests.

## Upgrade from schema 102
1. Sync or resolve all pending items on every device, then back up.
2. Try `sql/upgrade-102-to-103.sql` on a test project first, then run it in production.
3. Deploy the v1.0.11 app files and reopen the app online on every device.
The upgrade SQL has not been executed against PostgreSQL by the automated tests.
