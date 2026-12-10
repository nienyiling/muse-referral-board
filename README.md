# Muse 推薦碼交流站

公開的 Muse 推薦碼交流站：免登入，任何人都可以分享自己的 Muse 推薦碼，或領取一組別人分享的碼。每組碼在本站最多發放 30 次。

- 線上站：https://muse-referral-board.pages.dev/
- 架構：Cloudflare Pages + Pages Functions + D1 資料庫（`muse-referral-pool`，綁定變數 `DB`）
- 前端（`index.html`）只呼叫同源 `/api/*`，沒有任何寫入憑證放在網頁裡
- API：`functions/api/add.js`（新增）、`get.js`（推薦一組：使用次數最少、同次數隨機）、`copy.js`（成功複製才計次，同一 IP 同一組碼一天只計一次）、`report.js`（回報「這組不能用」，同一 IP 同一組碼只算一次，3 個不同 IP 回報就下架並封鎖、不能再加入）、`stats.js`（數量統計，不回傳任何碼）

D1 的建表與初始資料（預置 `QDOI5N`）請見本 repo 的 `schema.sql`；部署步驟請見工作區的 `DEPLOY_NOTES.md`（不在這個 repo 裡）。

**升級既有資料庫**：加入回報功能前就建立的 D1 資料庫，請在 D1 Console 執行一次 `migrations/001_report_block.sql`。
