**English** | [繁體中文](./README.md)

# IAP Manager

Batch management tool for Apple & Google in-app purchases.

Avoids repetitive operations in the consoles (e.g. deactivating products one by one), with multi-project support.

## Features

### Apple In-App Purchases

- Sync product list
- Batch activate / deactivate (activate = every territory, deactivate = none)
- **Batch change of territories** — select products, then pick territories in the same picker the single-product Availability tab uses, and apply that one set to all of them
  - The impact is shown before applying, from the locally cached territory counts, and flags selections whose products currently differ
  - Each product's own territory set is replaced wholesale (Apple's API only offers a full replace — there is no add/remove endpoint for a single territory)
  - Prices for newly added territories are left to Apple's equalisation; products Apple rejects land in the failed list
- Batch refresh of Price / Availability
- Filter by status (Approved, Removed, Missing Metadata, etc.)
- Create products (consumable / non-consumable)
- Product detail modal (opens on row click):
  - **Info** — shows Product ID / Type / State (read-only); edit Reference Name (auto-disabled in review states)
  - **Availability** — toggle availability per region, grouped to match the App Store Connect layout
  - **Price Schedule** — set base price, view equivalent prices in every territory, edit individual territory prices
  - **Localization** — add / edit / delete multi-locale names and descriptions
    - As of ASC API 4.4.1 localizations hang off an in-app purchase version: reads show the editable draft, or the newest shipped version when there is no draft; writes create a fresh draft version (Apple copies the existing metadata into it) when every version is frozen (APPROVED / REPLACED_WITH_NEW_VERSION)
- **Export / Import (batch create products)**
  - JSON format (`formatVersion: 1`), includes Product ID / Reference Name / Type / Availability / Price Schedule / Localization
  - Export: defaults to all products; exports only the selection when checkboxes are used
  - Import: two-stage workflow — validate first (format, field length, uniqueness, territory codes) and show a preview, then batch create only after confirmation
  - Import concurrency 3, per-product failures don't abort the rest; results are grouped into full success / partial / failed after completion

### Google One-time Products

- Sync product list (with aggregated Purchase Option status and the primary PO's Base-Region price)
- List columns: Product ID / Product name / Price / Status, laid out to match Apple
  - Price uses the "primary PO" (`buyOption.legacyCompatible=true`, the Play Console "Backwards compatible" one) at the Base Region
  - Status uses priority-based aggregation (ACTIVE > INACTIVE > DRAFT > NO_PURCHASE_OPTION); mixed-state across multiple POs shows `N/M ACTIVE`
- Batch activate / deactivate (acts on the primary PO / Backwards compatible, matching the list Price column's semantics; alternate POs are unaffected — use the Detail page for individual ops)
- Filter by status (Active, Inactive, Draft, No purchase option, etc.)
- Create products
  - Specify Purchase Option ID, Base Region and Base Price; the backend applies `convertRegionPrices` to every supported region and creates the product in DRAFT state
  - The Base Region price is forced to the user-supplied value (preventing Google's market optimization from rounding TWD 200 to 210, etc.); other regions still use Google's converted prices
  - Regions rejected by `regionsVersion 2022/02` (e.g. BG during the Eurozone transition, or regions no longer billable) are parsed out of the error response and retried, so a few invalid regions don't block the whole create; skipped regions are listed in the success message
  - The Listing language dropdown defaults to the project setting; a "Detect from Play Console" button is also available (uses the Edits API to fetch the default language) and syncs the result back to the project setting
- Product detail modal (opens on row click, layout matches Apple):
  - **Info** — shows Product ID / Status plus Purchase Option and Listing counts
  - **Purchase Options** — lists every option with individual activate / deactivate; each row shows option type, the Base Region's base price (for cross-option comparison), the `N countries / regions` count, and tags the primary PO with `Backwards compatible`; non-primary BUY options have a one-click "Set as primary" toggle for `buyOption.legacyCompatible` (Google allows at most one per product, so toggling auto-clears the flag on every other PO); supports adding new options (specify POid + Base Region + Base Price, appended as DRAFT, reusing the `convertRegionPrices` + drop-and-retry logic)
  - **Pricing** — view / edit per-region pricing of the primary PO (or a selected PO); the "Apply new pricing" form takes a Base Region and price, recomputes via `convertRegionPrices` and PATCHes the product, reusing the create flow's drop-and-retry to skip invalid regions (the Base Region price is also forced to the user input)
  - **Listings** — add / edit / delete multi-locale titles and descriptions
- **Export / Import (batch create products)**
  - JSON format (`formatVersion: 1`), sorted by Product ID; each product includes complete listings and purchaseOptions (each PO's `state` / `type` / `legacyCompatible` plus every region's `availability` + `currencyCode` + `units` / `nanos`, lossless — can be reapplied verbatim)
  - Export: defaults to all products; exports only the selection when checkboxes are used; 5 concurrent products with progress shown; per-product failures don't abort the rest
  - Import: two-stage workflow — validate first (formatVersion, productId uniqueness and format, listing field lengths, PO state / type / `legacyCompatible` constraints, region codes) and show a preview, then batch create only after confirmation
  - Import concurrency 3, products are created with a single PATCH (`listings,purchaseOptions` + `allowMissing=true`), reusing the create flow's drop-and-retry to skip Google-rejected regions; all POs are created as DRAFT — the original state is not applied, please review in the Detail page before activating manually
  - The import preview offers an "auto-convert prices for other countries" checkbox (off by default, requires the project's base region to be set): each PO's price at the base region is fed to `convertRegionPrices` to fill in every other supported country. Regions already present in the file are never overwritten (including deliberate per-region prices and `NO_LONGER_AVAILABLE`), and the base region keeps the file's exact value regardless of Google's rounding. Conversions are cached by price, so products sharing a price point convert once; a PO with no price at the base region is not created and reports a `convert` step error
  - Per-product failures don't abort the rest; results are grouped into full success / partial / failed after completion, and regions Google skipped during import are listed
  - Currently only BUY POs are supported for import (RENT not yet implemented)

### Google project settings

- **Default Language** — default language used by new products / Listings; can be auto-detected from Play Console or set manually
- **Base Region** — per-project persistent base region (migration 009), auto-filled on first product creation, can be manually overridden in the project settings page; the Detail page's Pricing tab puts this region first

### Multi-project management

- Independent Apple / Google credentials per project
- Project list and sidebar support drag-and-drop reordering
- **Archive / restore** — the list's action archives rather than deletes, keeping cached products and credentials; a restored project lands at the end of the list
- Permanent deletion is only reachable from the "archived" section under the list, and it removes the project's stored Apple / Google credentials along with it
- Tab state preserved when switching projects

### Encrypted project backups (portable between computers)

- Select **匯出專案備份** on a project, enter and confirm a password of at least 12 characters containing at least one uppercase English letter (A–Z) and one digit (0–9), then save the file, which defaults to `project-name.iap-project` (invalid filename characters are replaced automatically). Archived projects can also be exported.
- Includes one project's name, description, Apple settings and `.p8` private key, Google package name and complete service-account JSON, default language, base region, and the selected project's Apple/Google product caches from the local database (prices, status, territory counts, order, sync timestamps, and other cached fields). The backed-up product lists are available immediately after import.
- On another computer, install a version that supports the backup format, select **匯入專案備份**, enter the same password and choose the file. Existing backups remain importable with their original passwords, even if they do not meet the new uppercase/digit rules. Review the summary and confirm within five minutes.
- Import always creates a new ID. Duplicate names receive an “匯入副本” suffix; existing projects are never overwritten. Archived source projects are imported as active projects. Caches are keyed by project ID and product ID, so the original and imported copy can retain the same products independently.
- The preview shows the Apple/Google cache counts. Only the selected project's database records are included, not the entire SQLite file or other projects. Import does not modify products in Apple/Google stores. Uncached product details still require online access; refresh the lists when current data is needed.
- New exports use format v2 with product caches. Format v1 imports remain supported but require a product refresh because those backups contain no caches. Older app versions cannot read v2 backups.
- Credentials are password-encrypted in the backup and re-encrypted using the destination computer's OS keychain on import. Secure OS storage must be available; Linux `basic_text` is rejected.
- **Lost passwords cannot be recovered.** Use a hard-to-guess password and store it separately. Anyone with the backup and password can restore or extract its credentials; the feature does not prevent authorized recipients from extracting keys.

Formats v1 and v2 use scrypt (N=131072, r=8, p=1) to derive a 256-bit key and AES-256-GCM with a fresh 32-byte salt, 12-byte nonce and 16-byte authentication tag. The header is authenticated too. Files are limited to 32 MiB plus the header and tag, with up to 100,000 cached products across both platforms. Passwords are not stored; plaintext credentials are neither returned through backup IPC nor written to backup temporary files. Project settings and both caches are restored in a single database transaction. Failed imports roll back the database and remove the new credential file. Abrupt process termination after writing credentials can leave an unreferenced encrypted credential file.

## Tech Stack

- Electron + electron-vite
- Vue 3 + TypeScript + Vue Router + Pinia
- Tailwind CSS
- better-sqlite3 (local database)
- Electron safeStorage (credential encryption, backed by the OS Keychain)

## Install

```bash
npm install
```

## Development

```bash
npm run dev          # start dev server (electron-vite watch mode)
npm run test         # run tests (vitest watch mode)
```

## CI

Every push / PR runs five quality gates on GitHub Actions:

```bash
npm run lint         # ESLint
npm run format:check # Prettier
npm run typecheck    # vue-tsc
npm run test:run     # vitest
npm run build        # electron-vite (main / preload / renderer)
```

## Packaging

```bash
npm run dist          # macOS
npm run dist:win      # Windows
npm run dist:linux    # Linux
```

## Credential setup

### Apple App Store Connect

1. Go to [App Store Connect > Users and Access > Integrations > Team Keys](https://appstoreconnect.apple.com/access/integrations/api)
2. Create an API Key and download the `.p8` file
3. Note the **Key ID** and **Issuer ID**
4. Find your **App ID** (numeric) in App Store Connect
5. In the tool's Credential settings tab, fill in the values above and import the `.p8` file

### Google Play Console

1. In [Google Cloud Console](https://console.cloud.google.com/), create a Service Account
2. Download the Service Account's JSON key file
3. In Google Play Console > **Users and permissions**, invite the Service Account
4. Grant permissions per app status:
   - App status = **Draft**: grant **Edit and delete draft apps** under **Draft apps**
   - App status = **Production**: grant **Manage store presence** under **Store presence**
5. In the tool's Credential settings tab, import the JSON file and fill in the **Package Name**

## Data storage

| Item                               | Location                                      |
| ---------------------------------- | --------------------------------------------- |
| Database (projects, product cache) | `~/.iap-manager/data.db`                      |
| Encrypted credentials              | `~/.iap-manager/credentials/<project-id>.enc` |

Credentials are encrypted with Electron safeStorage, which is backed by macOS Keychain / Windows DPAPI under the hood.

## API references

### Apple

- [App Store Connect API v1/v2](https://developer.apple.com/documentation/appstoreconnectapi)
- List: `GET /v1/apps/{appId}/inAppPurchasesV2`
- Create: `POST /v2/inAppPurchases`
- Update (Reference Name, etc.): `PATCH /v2/inAppPurchases/{id}`
- Availability: `GET /v2/inAppPurchases/{id}/inAppPurchaseAvailability`
- Activate / deactivate: `POST /v1/inAppPurchaseAvailabilities`
- Price Schedule: `GET /v2/inAppPurchases/{id}/iapPriceSchedule`
- Price Points: `GET /v2/inAppPurchases/{id}/pricePoints`
- Set price: `POST /v1/inAppPurchasePriceSchedules`
- Versions: `GET /v2/inAppPurchases/{id}/versions`
- Create version: `POST /v1/inAppPurchaseVersions`
- Localization: `GET /v1/inAppPurchaseVersions/{versionId}/localizations`
- Create / update / delete Localization: `POST|PATCH|DELETE /v2/inAppPurchaseLocalizations` (the v1 endpoints are deprecated as of ASC API 4.4.1)
- Territories: `GET /v1/territories`

### Google

- [Google Play Developer API v3 - Monetization](https://developers.google.com/android-publisher/api-ref/rest/v3/monetization.onetimeproducts)
- List: `GET /applications/{pkg}/oneTimeProducts`
- Create / update: `PATCH /applications/{pkg}/onetimeproducts/{id}` (`updateMask` + `allowMissing=true` + `regionsVersion=2022/02`)
- Price conversion: `POST /applications/{pkg}/pricing:convertRegionPrices`
- Activate / deactivate: `POST /applications/{pkg}/oneTimeProducts/{id}/purchaseOptions:batchUpdateStates`
- Edits API (fetch Play Console default language): `POST /applications/{pkg}/edits` → `GET /edits/{editId}/listings`
- Note: URL casing is inconsistent (LIST uses `oneTimeProducts`, PATCH uses `onetimeproducts`)
