-- 遷移 0002：Codex 安全與並發強化
-- 適用於既有 D1 資料庫（全新資料庫直接套用 schema.sql 即可）
-- 執行方式（本機測試請務必加 --local）：
--   npx wrangler d1 execute twin-village-live-chat --local --file=migrations/0002.sql

-- 1. 補齊既有已撤銷或已過期但尚未填寫 revoked_at 的 AI 入場券，避免建立唯一索引失敗
UPDATE agent_tokens
SET revoked_at = COALESCE(revoked_at, created_at)
WHERE revoked = 1 AND revoked_at IS NULL;

UPDATE agent_tokens
SET revoked = 1,
    revoked_at = expires_at,
    waiting_id = NULL,
    waiting_since = NULL
WHERE revoked_at IS NULL
  AND expires_at <= CAST(strftime('%s', 'now') AS INTEGER) * 1000;

-- 若既有資料中同一 owner_id 曾因並發留下多張未撤銷 token，僅保留最新 1 張，其餘標記撤銷
UPDATE agent_tokens
SET revoked = 1,
    revoked_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000,
    waiting_id = NULL,
    waiting_since = NULL
WHERE revoked_at IS NULL
  AND token_hash NOT IN (
    SELECT token_hash FROM (
      SELECT token_hash,
             ROW_NUMBER() OVER (PARTITION BY owner_id ORDER BY created_at DESC, rowid DESC) AS rn
      FROM agent_tokens
      WHERE revoked_at IS NULL
    )
    WHERE rn = 1
  );

-- 2. 每位真人僅允許 1 張有效中的 AI 入場券（部分唯一索引，阻擋並發核發多張 token）
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_agent
  ON agent_tokens(owner_id)
  WHERE revoked_at IS NULL;

-- 3. 真人發言限速欄位（每位真人每 1 秒最多 1 則）
ALTER TABLE members ADD COLUMN last_post_at INTEGER;

-- 4. AI 單房點名游標表（wait_for_mention 指定單一房間時獨立記錄游標，不推進全域游標）
CREATE TABLE IF NOT EXISTS agent_mention_cursors (
  token_hash TEXT NOT NULL,
  room_id TEXT NOT NULL,
  last_mention_id INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (token_hash, room_id)
);
