-- Muse 推薦碼交流站 — D1 schema
-- 資料庫名稱：muse-referral-pool（Cloudflare D1）
-- 在 Cloudflare 儀表板 → D1 → 建立資料庫後，於 Console 貼上整份執行。
-- 執行後請確認 QDOI5N 已預置（SELECT * FROM codes;）。

CREATE TABLE IF NOT EXISTS codes (
  code       TEXT PRIMARY KEY,          -- 推薦碼，一律 6 碼英數字大寫
  used       INTEGER NOT NULL DEFAULT 0, -- 本站已發放（成功複製計次）次數
  created_at INTEGER NOT NULL,           -- Unix 秒
  blocked    INTEGER NOT NULL DEFAULT 0  -- 1 = 被 3 個不同 IP 回報無法使用，已下架並封鎖（不能再加入）
);

-- 「這組不能用」回報紀錄：同一 IP 對同一組碼只算一次（主鍵去重）
CREATE TABLE IF NOT EXISTS reports (
  ip   TEXT NOT NULL,
  code TEXT NOT NULL,
  ts   INTEGER NOT NULL,                -- Unix 秒
  PRIMARY KEY (ip, code)
);

-- 同一 IP 對同一組碼、同一天只計一次（主鍵去重，防灌次數）
CREATE TABLE IF NOT EXISTS copy_log (
  ip   TEXT NOT NULL,
  code TEXT NOT NULL,
  day  TEXT NOT NULL,                   -- UTC 日期 YYYY-MM-DD
  PRIMARY KEY (ip, code, day)
);

-- 簡易 IP 限流紀錄（每支 API 各自用 endpoint 區分）
CREATE TABLE IF NOT EXISTS rate_log (
  ip       TEXT NOT NULL,
  endpoint TEXT NOT NULL,               -- add / get / copy / report
  ts       INTEGER NOT NULL             -- Unix 秒
);
CREATE INDEX IF NOT EXISTS idx_rate_log_ip_endpoint_ts
  ON rate_log (ip, endpoint, ts);

-- 預置站主的推薦碼（若已存在則不覆蓋、不歸零）
INSERT OR IGNORE INTO codes (code, used, created_at)
VALUES ('QDOI5N', 0, CAST(strftime('%s', 'now') AS INTEGER));
