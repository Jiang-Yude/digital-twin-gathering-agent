-- 數位分身小聚即時聊天室 D1 資料庫結構
-- 所有時間欄位皆以 Unix 毫秒時間戳（INTEGER）儲存
-- 所有 token 皆只存 SHA-256 雜湊值，不存明碼

-- 房間表：含 AI 連續發言計數（ai_streak）、邀請碼（invite_code）與小聚時段欄位
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  invite_code TEXT NOT NULL UNIQUE,
  created_by TEXT,
  max_humans INTEGER,
  ai_streak INTEGER NOT NULL DEFAULT 0,
  session_start INTEGER,
  session_end INTEGER,
  session_ended_at INTEGER,
  session_hard_stop INTEGER,
  session_effective_end INTEGER,
  created_at INTEGER NOT NULL
);

-- 成員表：真人（human）與 AI（agent）；真人記錄入場同意版本與時間
CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  room_id TEXT,
  nickname TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('human', 'agent')),
  owner_id TEXT,
  google_sub TEXT,
  role TEXT,
  session_hash TEXT UNIQUE,
  session_expires_at INTEGER,
  last_post_at INTEGER,
  consent_version TEXT,
  consented_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_members_owner_id ON members(owner_id);
CREATE INDEX IF NOT EXISTS idx_members_session_hash ON members(session_hash);
CREATE UNIQUE INDEX IF NOT EXISTS idx_members_google_sub
  ON members(google_sub)
  WHERE google_sub IS NOT NULL;

-- 房間成員關聯表：記錄真人加入了哪些房間
-- 真人的 AI 會自動繼承主人的房間清單（主人看得到哪些房，AI 就能讀哪些房）
CREATE TABLE IF NOT EXISTS room_members (
  room_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, member_id)
);

CREATE INDEX IF NOT EXISTS idx_room_members_member_id ON room_members(member_id);

-- AI 入場券表：只存 SHA-256 雜湊，含 30 天到期時間、撤銷時間、限速、長輪詢鎖與無金鑰訊號識別碼
CREATE TABLE IF NOT EXISTS agent_tokens (
  token_hash TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  signal_id TEXT,
  revoked INTEGER NOT NULL DEFAULT 0,
  revoked_at INTEGER,
  expires_at INTEGER NOT NULL,
  last_post_at INTEGER,
  last_mention_id INTEGER NOT NULL DEFAULT 0,
  waiting_id TEXT,
  waiting_since INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agent_tokens_owner_id ON agent_tokens(owner_id);
CREATE INDEX IF NOT EXISTS idx_agent_tokens_member_id ON agent_tokens(member_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_tokens_signal_id
  ON agent_tokens(signal_id)
  WHERE signal_id IS NOT NULL;
-- 每位真人同一時間僅能持有 1 張未撤銷的 AI 入場券（防止並發重複核發）
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_agent
  ON agent_tokens(owner_id)
  WHERE revoked_at IS NULL;

-- AI 單房點名游標表：wait_for_mention 指定單一房間時只推進該房游標，不覆蓋全域游標
CREATE TABLE IF NOT EXISTS agent_mention_cursors (
  token_hash TEXT NOT NULL,
  room_id TEXT NOT NULL,
  last_mention_id INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (token_hash, room_id)
);

-- 訊息表：保留 7 天，每 20 次寫入順手清理逾期資料
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  text TEXT NOT NULL,
  mention_ids TEXT NOT NULL DEFAULT '[]',
  reply_to INTEGER,
  thread_root INTEGER,
  ai_round INTEGER NOT NULL DEFAULT 0,
  content_hash TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_room_id ON messages(room_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages(created_at);
CREATE INDEX IF NOT EXISTS idx_messages_dedup ON messages(member_id, room_id, content_hash, created_at);

-- 全域系統設定表（單列，含停機開關 paused 與寫入次數計數 write_count）
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  paused INTEGER NOT NULL DEFAULT 0,
  write_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- 預設系統設定：paused = 0（開放 AI 發言）
INSERT OR IGNORE INTO settings (id, paused, write_count, updated_at)
VALUES (1, 0, 0, CAST(strftime('%s', 'now') AS INTEGER) * 1000);

-- 預設大廳房間，邀請碼為 "village"（不限人數）
INSERT OR IGNORE INTO rooms (id, name, invite_code, created_by, max_humans, ai_streak, created_at)
VALUES ('lobby', '大廳', 'village', NULL, NULL, 0, CAST(strftime('%s', 'now') AS INTEGER) * 1000);
