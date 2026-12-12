# PIN Code address directory

The receptionist dashboard looks up PINs through the authenticated backend and the configured PostgreSQL database. The CSV is imported once on a server/admin machine; it is not bundled into the Electron installer or loaded into browser memory. Each desktop's existing backend must connect to the same central PostgreSQL instance over the LAN, or its configured API base URL must point to the central backend. The LAN and database must remain reachable; internet access is not used by this feature.

## Deployment

1. Back up the database using the site's normal procedure. Deploy the updated backend and frontend. Configure `backend/.env` for the intended central PostgreSQL database and follow the existing application setup and migrations.
2. In PowerShell, from the `backend` directory, ensure the existing family-profile and receptionist booking migrations are present, then apply the new migration:

   ```powershell
   node scripts/apply-sql-migration.cjs sql/migrations/20261210_service_member_family_profiles.sql
   node scripts/apply-sql-migration.cjs sql/migrations/20261211_receptionist_direct_booking_fields.sql
   node scripts/apply-sql-migration.cjs sql/migrations/20261212_postal_address_master.sql
   ```

   These scripts use the database specified in `backend/.env`. The family-profile migration backfills new profile tables from existing booking history and does not delete the source records. Apply the project's other existing migrations as required by the deployment. The postal migration requires the booking and profile tables to exist.
3. Import the supplied CSV from the backend directory, adjusting the path if the file is on another machine:

   ```powershell
   node scripts/import-postal-directory.cjs "../datasets/all-india-pincode-html-csv (1).csv"
   npm.cmd run build
   node scripts/verify-postal-directory.cjs
   ```

   The import also applies the idempotent postal migration. It reads the CSV as a stream, validates PINs, normalizes whitespace, retains all 13 original source fields, and inserts in one transaction. An exact normalized source record is imported only once; different post offices and different source records remain separate. Re-running the same import is safe. Invalid PINs and empty office names are counted and skipped. This importer adds new source records and does not delete or replace earlier imports; it is not an authoritative directory synchronization tool.
4. Restart the deployed backend/desktop app. Each LAN client uses its existing authenticated API configuration and does not need a CSV. Run the verify script on the database-connected machine; it needs an active application user for its authenticated lookup check.

The optional `node scripts/verify-booking-address.cjs` sends a synthetic booking through the real booking API and checks the booking and profile address snapshots inside a transaction, then rolls it back. It requires an active admin/receptionist and the existing document encryption configuration.

Existing free-text addresses are retained. New receptionist bookings save both a formatted display address and a structured booking snapshot; saved service-member profiles also retain structured values. Existing clients can continue to send free text. No post office is asserted to be a village. The operator may enter missing locality, taluka, district, or state values manually; the CSV's taluka can also be corrected manually.

## Imported dataset report

The supplied file is actually named `all-india-pincode-html-csv (1).csv`; `datasets/all_india_pincode.csv` was not present. The import contained 154,797 valid records, 19,100 unique PINs, and no exact normalized duplicate rows. A second run inserted zero records. It has 9,003 missing talukas and 36 records with both district and state missing. There is no independent village/locality field. The spelling and administrative labels below are the CSV's own; the directory uses historical labels and does not separately identify Ladakh or the present combined Dadra and Nagar Haveli and Daman and Diu UT, so current administrative coverage cannot be assumed from the labels.

| State/UT label in CSV | Records |
| --- | ---: |
| Andaman & Nicobar Islands | 102 |
| Andhra Pradesh | 10,334 |
| Arunachal Pradesh | 295 |
| Assam | 4,010 |
| Bihar | 9,063 |
| Chandigarh | 52 |
| Chattisgarh | 3,150 |
| Dadra & Nagar Haveli | 39 |
| Daman & Diu | 20 |
| Delhi | 545 |
| Goa | 258 |
| Gujarat | 8,937 |
| Haryana | 2,689 |
| Himachal Pradesh | 2,781 |
| Jammu & Kashmir | 1,684 |
| Jharkhand | 3,097 |
| Karnataka | 9,682 |
| Kerala | 5,058 |
| Lakshadweep | 10 |
| Madhya Pradesh | 8,311 |
| Maharashtra | 12,610 |
| Manipur | 699 |
| Meghalaya | 475 |
| Mizoram | 412 |
| Nagaland | 331 |
| Odisha | 8,166 |
| Pondicherry | 93 |
| Punjab | 3,809 |
| Rajasthan | 10,334 |
| Sikkim | 211 |
| Tamil Nadu | 11,870 |
| Telangana | 5,808 |
| Tripura | 708 |
| Uttar Pradesh | 17,674 |
| Uttarakhand | 2,718 |
| West Bengal | 8,726 |
| Missing | 36 |

## Verification performed

- Backend and frontend production builds passed; the existing 40 backend tests passed.
- Authenticated lookup returned all records for 411001 (8), 110001 (21), and 560001 (10); invalid PINs returned 400, an unknown valid PIN returned an empty list, and an unauthenticated request returned 401.
- The synthetic booking test read the same structured address from the booking and profile before rollback and confirmed no test booking remained. Re-import inserted zero records.
- A fake-data dashboard smoke test exercised room locking, locality auto-fill, a delayed response after a PIN change, invalid PINs and manual entry. At a 1348 × 672 browser viewport the applicant controls and dashboard fit without document scrolling. At 1006 × 672 the document input was clipped, after which the labels were compacted; the narrower size was not re-tested because the subsequent browser execution was rejected.
- The modified receptionist dashboard passes its targeted ESLint check. The pre-existing full frontend lint has six errors and fourteen warnings in other files.
- Physical printing, a complete interactive booking through payment, and a separate LAN client with the internet disconnected were not verified in this environment. The implementation uses the existing local/LAN API and PostgreSQL connection and no online PIN service.

## Future LGD integration

Add separate versioned LGD administrative tables with official identifiers and provenance. Introduce an explicitly verified mapping from postal records to LGD entities, permitting multiple candidates where a PIN or post office spans boundaries. Preserve the postal source data and each booking's address snapshot; do not infer a village from a post-office name or rewrite old bookings. Extend the API and picker only after the mappings have been verified.
