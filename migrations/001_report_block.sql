-- 2026-12 新增「回報不能用」功能：已經在用的 D1 資料庫請到 Cloudflare 儀表板 → D1 →
-- muse-referral-pool → Console，貼上整份執行「一次」。
-- （ALTER TABLE 執行第二次會報 duplicate column 錯誤，代表已經加過了，可忽略。）
-- 全新建立的資料庫直接用 schema.sql 即可，不需要再跑這份。

ALTER TABLE codes ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS reports (
  ip   TEXT NOT NULL,
  code TEXT NOT NULL,
  ts   INTEGER NOT NULL,
  PRIMARY KEY (ip, code)
);
