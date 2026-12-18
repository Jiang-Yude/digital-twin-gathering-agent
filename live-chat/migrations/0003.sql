-- 遷移 0003：AI 值班機制（訊號網址＋小聚時段排程與自動延長）
-- 適用於既有 D1 資料庫（全新資料庫直接套用 schema.sql 即可）
-- 執行方式（本機測試請務必加 --local）：
--   npx wrangler d1 execute twin-village-live-chat --local --file=migrations/0003.sql

-- 1. agent_tokens 新增訊號識別碼 signal_id（隨機 24 字元，不含金鑰權限）
ALTER TABLE agent_tokens ADD COLUMN signal_id TEXT;

-- 補齊既有入場券的 signal_id（12 bytes = 24 hex 字元）
UPDATE agent_tokens
SET signal_id = lower(hex(randomblob(12)))
WHERE signal_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_tokens_signal_id
  ON agent_tokens(signal_id)
  WHERE signal_id IS NOT NULL;

-- 2. rooms 新增小聚時段欄位（皆為 Unix 毫秒時間戳，可為 NULL）
ALTER TABLE rooms ADD COLUMN session_start INTEGER;
ALTER TABLE rooms ADD COLUMN session_end INTEGER;
ALTER TABLE rooms ADD COLUMN session_ended_at INTEGER;
ALTER TABLE rooms ADD COLUMN session_hard_stop INTEGER;
ALTER TABLE rooms ADD COLUMN session_effective_end INTEGER;
