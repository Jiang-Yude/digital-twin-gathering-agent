-- 遷移 0004：Google 登入、三層權限與房間人數上限
-- 適用於既有 D1 資料庫（全新資料庫直接套用 schema.sql 即可）
-- 執行方式（本機測試請務必加 --local）：
--   npx wrangler d1 execute twin-village-live-chat --local --file=migrations/0004.sql

-- 1. members 新增 Google 帳號識別碼（不存 email）與角色欄位（'admin' 或 NULL）
ALTER TABLE members ADD COLUMN google_sub TEXT;
ALTER TABLE members ADD COLUMN role TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_members_google_sub
  ON members(google_sub)
  WHERE google_sub IS NOT NULL;

-- 2. rooms 新增真人人數上限（NULL 表示不限；目前開小群預設不限，人數上限功能之後再開放）
ALTER TABLE rooms ADD COLUMN max_humans INTEGER;
