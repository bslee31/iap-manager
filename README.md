[English](./README.en.md) | **繁體中文**

# IAP Manager

Apple & Google 應用程式內購商品批次管理工具。

避免在後台重複操作（例如逐一下架商品），支援多專案管理。

## 功能

### Apple In-App Purchases

- 同步商品列表
- 批次上架 / 下架（上架 = 設為全部地區，下架 = 清空地區）
- **批次更改上架地區** — 勾選商品後開啟地區選擇器（與單一商品的 Availability 分頁同一個介面），套用同一組地區到所有選取的商品
  - 套用前會用本機快取的地區數顯示影響範圍，若選取的商品目前設定不一致會提醒
  - 各商品原本的地區設定會被整組取代（Apple 的 API 只提供整份覆寫，沒有增删單一地區的端點）
  - 新增地區的價格交由 Apple 依基準地區自動換算；被 Apple 拒絕的商品會列在失敗清單
- 批次重整 Price / Availability
- 依狀態篩選（已核准、已下架、缺少資料等）
- 新增商品（消耗型 / 非消耗型）
- 商品詳情 Modal（點擊商品列開啟）：
  - **Info** — 顯示 Product ID / Type / State（唯讀），修改 Reference Name（審核中狀態自動 disable）
  - **Availability** — 依區域分組勾選上架地區（匹配 App Store Connect 佈局）
  - **Price Schedule** — 設定基準價格、查看所有地區等價、修改個別地區價格
  - **Localization** — 新增/編輯/刪除多語言名稱與描述
    - ASC API 4.4.1 起本地化掛在商品版本（InAppPurchaseVersion）底下：讀取顯示可編輯的草稿版本，沒有草稿時顯示最新的已上架版本；修改時若所有版本都已凍結（APPROVED / REPLACED_WITH_NEW_VERSION），會先建立新的草稿版本（Apple 會複製現有 metadata），再套用變更
- **匯出 / 匯入（批次建立商品）**
  - JSON 格式（`formatVersion: 1`），包含 Product ID / Reference Name / Type / Availability / Price Schedule / Localization
  - 匯出：預設匯出全部商品，有勾選時只匯出勾選項目
  - 匯入：兩階段流程 — 先驗證（格式、欄位長度、唯一性、地區代碼）並顯示預覽，確認後才批次建立
  - 匯入並行 3，單商品失敗不中斷其他商品；完成後顯示完全成功 / 部分成功 / 建立失敗分組結果

### Google One-time Products

- 同步商品列表（含 Purchase Option 彙總狀態與主 PO 在 Base Region 的價格）
- 列表欄位：Product ID / Product name / Price / Status，佈局對齊 Apple
  - Price 取「主 PO」（`buyOption.legacyCompatible=true`，Play Console 的 Backwards compatible）在 Base Region 的價格
  - Status 採優先順序聚合（ACTIVE > INACTIVE > DRAFT > NO_PURCHASE_OPTION）；多 PO 混合狀態會顯示 `N/M 上架中`
- 批次上架 / 下架（作用於主 PO / Backwards compatible，對齊列表 Price 欄的語意；alternate PO 不受影響，如需個別操作請進 Detail）
- 依狀態篩選（上架中、已下架、草稿、未設定方案等）
- 新增商品
  - 指定 Purchase Option ID、Base Region 與 Base Price，後端以 `convertRegionPrices` 套用到所有支援地區並以 DRAFT 狀態建立
  - Base Region 價格強制使用使用者輸入值（不讓 Google 市場最佳化將 TWD 200 調整為 210 之類），其他地區仍使用 Google 建議換算
  - `regionsVersion 2022/02` 拒絕的地區（例如歐元過渡期的 BG、已不可計費地區）會從錯誤回應解析出來並重試，不讓少數失效地區擋住整筆建立；略過的地區會在成功提示中列出
  - Listing 語言下拉選單以專案預設值為基準，亦提供「從 Play Console 偵測」按鈕（透過 Edits API 取得預設語言）並同步更新專案設定
- 商品詳情 Modal（點擊商品列開啟，佈局對齊 Apple）：
  - **Info** — 顯示 Product ID / Status 與 Purchase Options、Listings 的數量摘要
  - **Purchase Options** — 列出所有方案並可逐一啟用 / 停用；每行顯示方案類型、Base Region 的基準價（便於跨方案比對）、`N countries / regions` 計數，主 PO 加註 `Backwards compatible` 標籤；非主 PO 的 BUY 方案可一鍵「設為主方案」切換 `buyOption.legacyCompatible`（Google 規定每個商品至多一個，切換時會自動清除其他 PO 的旗標）；支援新增方案（指定 POid + Base Region + Base Price，以 DRAFT 狀態追加，沿用 `convertRegionPrices` + drop-and-retry 邏輯）
  - **Pricing** — 檢視 / 修改主 PO（或選定 PO）各地區價格；「套用新價格」表單指定 Base Region 與價格後，以 `convertRegionPrices` 重算並 PATCH 商品，沿用建立流程的 drop-and-retry 邏輯避開失效地區（Base Region 同樣強制採用輸入值）
  - **Listings** — 新增 / 編輯 / 刪除多語言標題與描述
- **匯出 / 匯入（批次建立商品）**
  - JSON 格式（`formatVersion: 1`），以 Product ID 排序；每個商品包含完整 listings 與 purchaseOptions（含每個 PO 的 `state` / `type` / `legacyCompatible` 以及所有地區的 `availability` + `currencyCode` + `units` / `nanos`，完整保留，匯入能直接套回）
  - 匯出：預設匯出全部商品，有勾選時只匯出勾選項目；並行 5 個商品、進度顯示，單商品失敗不中斷其他商品
  - 匯入：兩階段流程 — 先驗證（formatVersion、productId 唯一性與格式、listing 欄位長度、PO 狀態 / 型別 / `legacyCompatible` 限制、地區代碼）並顯示預覽，確認後才批次建立
  - 匯入並行 3，商品以單次 PATCH（`listings,purchaseOptions` + `allowMissing=true`）建立，沿用 create 的 drop-and-retry 邏輯略過 Google 拒絕的地區；所有 PO 一律以 DRAFT 建立，原始 state 不會套用，請至 Detail 頁確認後再手動上架
  - 匯入預覽頁可勾選「自動換算其他國家價格」（預設關閉，需先設定專案基準國家）：以各 PO 在基準國家的價格呼叫 `convertRegionPrices`，補齊其餘所有支援國家；檔案中已列出的地區一律不覆蓋（含刻意設定的特價與 `NO_LONGER_AVAILABLE`），基準國家也維持檔案原值不受 Google 取整影響。換算結果以價格為 key 快取，共用同一價位的商品只換算一次；PO 缺基準國家價格時該商品不會被建立，並回報 `換算地區價格` 步驟錯誤
  - 單商品失敗不中斷其他商品；完成後顯示完全成功 / 部分成功 / 建立失敗分組結果，也會列出匯入時被 Google 略過的地區
  - 目前只支援匯入 BUY 型 PO（RENT 尚未實作）

### Google 專案設定

- **Default Language** — 新增商品 / Listings 的預設語言，可從 Play Console 自動偵測或手動選擇
- **Base Region** — 每專案持久化的基準地區（migration 009），首次建立商品時自動填入，可於專案設定頁手動覆寫；商品詳情的 Pricing 會將此地區置頂

### 多專案管理

- 每個專案獨立的 Apple / Google 憑證
- 專案列表和側欄支援拖曳排序
- 切換專案時保留分頁狀態
- **封存 / 還原** — 列表上的動作是封存而非刪除,商品快取與憑證都會保留,還原後排在清單最後
- 永久刪除只能從列表下方的「已封存」區塊執行,並且會一併刪除該專案儲存的 Apple / Google 憑證

### 專案加密備份（可跨電腦）

- 在專案列表點選「匯出專案備份」，輸入並確認至少 12 個字元、含至少一個英文大寫字母（A–Z）及一個數字（0–9）的密碼，預設以 `專案名稱.iap-project` 儲存（不合法的檔名字元會自動替換）。已封存專案也可匯出。
- 包含單一專案名稱、描述、Apple 設定與 `.p8` 私鑰、Google Package Name 與完整服務帳戶 JSON，以及預設語言、基準地區與該專案在本機 DB 中的 Apple／Google 商品快取（價格、狀態、地區數、排序與同步時間等）。匯入後可直接查看備份當時的商品列表。
- 在另一台電腦安裝支援此備份版本的程式，點選「匯入專案備份」，輸入相同密碼並選擇檔案。舊備份仍可使用原密碼匯入，不受新增的大寫字母與數字規則限制。檢查摘要後，於 5 分鐘內確認建立新專案。
- 匯入產生新 ID，已有同名專案時加上「匯入副本」，不覆蓋既有專案；封存專案匯入後會成為一般專案。商品快取以「專案 ID＋商品 ID」區分，原專案與副本可同時保留相同商品。
- 匯入預覽會顯示 Apple／Google 商品快取筆數。這是選定專案的資料備份，不是整份 SQLite 檔案；不包含其他專案，也不會修改 Apple／Google 商店上的商品。商品詳情中原本未快取的資料仍需連線讀取，需要最新列表時可重新整理。
- 新匯出使用 v2 格式並包含商品快取。仍支援匯入 v1 備份，但 v1 未保存商品快取，匯入後須重新整理；舊版程式無法讀取 v2 備份。
- 金鑰在備份內以密碼加密，匯入後改用目的電腦的系統鑰匙圈加密。系統安全儲存必須可用；Linux 的 `basic_text` 模式不支援此功能。
- **忘記密碼無法復原。** 請使用難以猜測的密碼並與備份分開保管。持有備份與正確密碼的人能還原／取得金鑰；此功能不限制合法匯入者擷取金鑰。

備份格式 v1／v2 使用 scrypt（N=131072、r=8、p=1）衍生 256-bit 金鑰，以及 AES-256-GCM；每次使用隨機 32-byte salt、12-byte nonce 與 16-byte 驗證標籤，標頭一併驗證。檔案上限為 32 MiB 加標頭與標籤，商品快取合計最多 100,000 筆。密碼不會儲存，明文金鑰不會透過備份 IPC 回傳至介面，也不會寫入備份暫存檔。專案設定與兩個平台的快取會在同一筆資料庫交易中還原；匯入失敗時回復資料庫並清理新憑證檔；若程序在寫入憑證後突然中止，最多留下未被專案引用的加密憑證檔。

## Tech Stack

- Electron + electron-vite
- Vue 3 + TypeScript + Vue Router + Pinia
- Tailwind CSS
- better-sqlite3（本地資料庫）
- Electron safeStorage（憑證加密，使用 OS Keychain）

## 安裝

```bash
npm install
```

## 開發

```bash
npm run dev          # 啟動 dev server（electron-vite watch mode）
npm run test         # 跑測試（vitest watch mode）
```

## CI

每個 push / PR 在 GitHub Actions 跑 5 關品管：

```bash
npm run lint         # ESLint
npm run format:check # Prettier
npm run typecheck    # vue-tsc
npm run test:run     # vitest
npm run build        # electron-vite（main / preload / renderer）
```

## 打包

```bash
npm run dist          # macOS
npm run dist:win      # Windows
npm run dist:linux    # Linux
```

## 憑證設定

### Apple App Store Connect

1. 前往 [App Store Connect > Users and Access > Integrations > Team Keys](https://appstoreconnect.apple.com/access/integrations/api)
2. 建立 API Key，下載 `.p8` 檔案
3. 記下 **Key ID** 和 **Issuer ID**
4. 在 App Store Connect 找到你的 **App ID**（數字）
5. 在工具的「憑證設定」分頁輸入以上資訊並匯入 `.p8` 檔案

### Google Play Console

1. 前往 [Google Cloud Console](https://console.cloud.google.com/) 建立 Service Account
2. 下載 Service Account 的 JSON 金鑰檔案
3. 在 Google Play Console > **Users and permissions** 邀請該 Service Account
4. 依 App 狀態授予對應權限：
   - App status = **Draft**：授予 **Draft apps** 下的 **Edit and delete draft apps**
   - App status = **Production**：授予 **Store presence** 下的 **Manage store presence**
5. 在工具的「憑證設定」分頁匯入 JSON 檔案並輸入 **Package Name**

## 資料儲存

| 項目                     | 位置                                          |
| ------------------------ | --------------------------------------------- |
| 資料庫（專案、商品快取） | `~/.iap-manager/data.db`                      |
| 加密憑證                 | `~/.iap-manager/credentials/<project-id>.enc` |

憑證使用 Electron safeStorage 加密，底層透過 macOS Keychain / Windows DPAPI 保護。

## API 參考

### Apple

- [App Store Connect API v1/v2](https://developer.apple.com/documentation/appstoreconnectapi)
- 列表：`GET /v1/apps/{appId}/inAppPurchasesV2`
- 建立：`POST /v2/inAppPurchases`
- 更新（Reference Name 等）：`PATCH /v2/inAppPurchases/{id}`
- Availability：`GET /v2/inAppPurchases/{id}/inAppPurchaseAvailability`
- 上下架：`POST /v1/inAppPurchaseAvailabilities`
- Price Schedule：`GET /v2/inAppPurchases/{id}/iapPriceSchedule`
- Price Points：`GET /v2/inAppPurchases/{id}/pricePoints`
- 設定價格：`POST /v1/inAppPurchasePriceSchedules`
- 版本列表：`GET /v2/inAppPurchases/{id}/versions`
- 建立版本：`POST /v1/inAppPurchaseVersions`
- Localization：`GET /v1/inAppPurchaseVersions/{versionId}/localizations`
- 建立 / 修改 / 刪除 Localization：`POST|PATCH|DELETE /v2/inAppPurchaseLocalizations`（ASC API 4.4.1 起，v1 端點已 deprecated）
- 地區列表：`GET /v1/territories`

### Google

- [Google Play Developer API v3 - Monetization](https://developers.google.com/android-publisher/api-ref/rest/v3/monetization.onetimeproducts)
- 列表：`GET /applications/{pkg}/oneTimeProducts`
- 建立 / 更新：`PATCH /applications/{pkg}/onetimeproducts/{id}` (`updateMask` + `allowMissing=true` + `regionsVersion=2022/02`)
- 價格換算：`POST /applications/{pkg}/pricing:convertRegionPrices`
- 上下架：`POST /applications/{pkg}/oneTimeProducts/{id}/purchaseOptions:batchUpdateStates`
- Edits API（取得 Play Console 預設語言）：`POST /applications/{pkg}/edits` → `GET /edits/{editId}/listings`
- 注意：URL 大小寫不一致（LIST 用 `oneTimeProducts`，PATCH 用 `onetimeproducts`）
