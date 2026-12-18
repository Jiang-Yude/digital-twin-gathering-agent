// 核心資料庫操作、驗證、點名解析與留存清理邏輯

import { sha256Hex } from './crypto.js';
import { extractBearerToken, extractMcpToken } from './http.js';
import {
  CLEANUP_BATCH_LIMIT,
  CLEANUP_EVERY_WRITES,
  MAX_AI_STREAK,
  RETENTION_MS,
} from './rules.js';
import { computeRoomSession, computeSessionsForRooms } from './session.js';

// 計算字元數（正確處理中文字與 emoji）
export function countChars(str) {
  return Array.from(str).length;
}

// 驗證文字暱稱或房名
export function sanitizeName(raw, maxLen = 24) {
  if (typeof raw !== 'string') return '';
  // 移除控制字元並去除前後空白
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!cleaned || countChars(cleaned) > maxLen) return '';
  return cleaned;
}

// 驗證真人 session token，回傳真人成員資料
export async function authenticateHuman(db, request) {
  const token = extractBearerToken(request);
  if (!token) return null;
  const hash = await sha256Hex(token);
  const now = Date.now();
  const row = await db
    .prepare(
      `SELECT id, room_id, nickname, kind, google_sub, role, session_hash, consent_version, consented_at, created_at
       FROM members
       WHERE session_hash = ?
         AND kind = 'human'
         AND (session_expires_at IS NULL OR session_expires_at > ?)`
    )
    .bind(hash, now)
    .first();
  return row || null;
}

// 驗證 AI agent token（預設僅接受 Authorization: Bearer；僅在 ALLOW_QUERY_KEY === '1' 時接受 ?key=），回傳 AI 與主人資料
export async function authenticateAgent(db, request, env = null) {
  const token = extractMcpToken(request, env);
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  const row = await db
    .prepare(
      `SELECT
         t.token_hash,
         t.member_id AS agent_id,
         t.owner_id,
         t.expires_at,
         t.last_post_at,
         t.last_mention_id,
         a.nickname AS agent_name,
         o.nickname AS owner_nickname
       FROM agent_tokens t
       INNER JOIN members a ON a.id = t.member_id AND a.kind = 'agent'
       INNER JOIN members o ON o.id = t.owner_id AND o.kind = 'human'
       WHERE t.token_hash = ?
         AND t.revoked = 0
         AND t.revoked_at IS NULL
         AND t.expires_at > ?`
    )
    .bind(tokenHash, now)
    .first();
  if (!row) return null;
  return {
    tokenHash: row.token_hash,
    agentId: row.agent_id,
    agentName: row.agent_name,
    ownerId: row.owner_id,
    ownerNickname: row.owner_nickname,
    expiresAt: row.expires_at,
    lastPostAt: row.last_post_at,
    lastMentionId: row.last_mention_id || 0,
  };
}

// 檢查真人（或其 AI 的主人）是否已加入指定房間
export async function isMemberInRoom(db, humanId, roomId) {
  const row = await db
    .prepare('SELECT 1 AS ok FROM room_members WHERE room_id = ? AND member_id = ?')
    .bind(roomId, humanId)
    .first();
  return Boolean(row);
}

// 計算指定房間目前的真人成員數（不含 AI）
export async function countRoomHumans(db, roomId) {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM room_members rm
       INNER JOIN members m ON m.id = rm.member_id AND m.kind = 'human'
       WHERE rm.room_id = ?`
    )
    .bind(roomId)
    .first();
  return Number(row?.cnt || 0);
}

// 列出真人（或 AI 的主人）已加入的所有房間（含桌長、人數上限、真人數與小聚時段狀態）
export async function listRoomsForHuman(db, humanId) {
  const now = Date.now();
  const result = await db
    .prepare(
      `SELECT r.id, r.name, r.invite_code, r.created_by, r.max_humans, r.ai_streak,
              r.session_start, r.session_end, r.session_ended_at, r.session_hard_stop, r.session_effective_end, r.created_at,
              (SELECT COUNT(*)
               FROM room_members rm2
               INNER JOIN members m2 ON m2.id = rm2.member_id AND m2.kind = 'human'
               WHERE rm2.room_id = r.id) AS human_count
       FROM rooms r
       INNER JOIN room_members rm ON rm.room_id = r.id
       WHERE rm.member_id = ?
       ORDER BY rm.joined_at ASC`
    )
    .bind(humanId)
    .all();
  const rows = result.results || [];
  const sessions = await computeSessionsForRooms(db, rows, now);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    invite_code: r.invite_code,
    created_by: r.created_by ?? null,
    is_host: Boolean(r.created_by && r.created_by === humanId),
    max_humans: r.max_humans != null ? Number(r.max_humans) : null,
    human_count: Number(r.human_count || 0),
    ai_streak: r.ai_streak,
    ai_streak_limit: MAX_AI_STREAK,
    session: sessions.get(r.id) || computeRoomSession(r, [], now),
    created_at: r.created_at,
  }));
}

// 列出房間內所有真人與其有效 AI
export async function listRoomMembers(db, roomId) {
  const now = Date.now();
  const result = await db
    .prepare(
      `SELECT m.id, m.nickname, m.kind, m.role, m.owner_id, NULL AS owner_nickname, m.created_at
       FROM room_members rm
       INNER JOIN members m ON m.id = rm.member_id
       WHERE rm.room_id = ? AND m.kind = 'human'
       UNION ALL
       SELECT a.id, a.nickname, a.kind, NULL AS role, a.owner_id, o.nickname AS owner_nickname, a.created_at
       FROM room_members rm
       INNER JOIN members o ON o.id = rm.member_id AND o.kind = 'human'
       INNER JOIN members a ON a.owner_id = o.id AND a.kind = 'agent'
       INNER JOIN agent_tokens t ON t.member_id = a.id
       WHERE rm.room_id = ?
         AND t.revoked = 0
         AND t.revoked_at IS NULL
         AND t.expires_at > ?
       ORDER BY kind DESC, created_at ASC`
    )
    .bind(roomId, roomId, now)
    .all();
  return result.results || [];
}

// 解析訊息文字中的 @名字，依暱稱長度由長到短比對，避免前綴重複命中
export function parseMentions(text, roomMembers) {
  if (!text || !text.includes('@') || !roomMembers || roomMembers.length === 0) {
    return [];
  }
  const lowerText = text.toLowerCase();
  const sorted = [...roomMembers].sort(
    (a, b) => countChars(b.nickname) - countChars(a.nickname)
  );
  const occupied = new Array(text.length).fill(false);
  const matchedIds = new Set();

  for (const member of sorted) {
    const needle = `@${member.nickname.toLowerCase()}`;
    if (needle.length <= 1) continue;
    let startPos = 0;
    while (startPos < lowerText.length) {
      const idx = lowerText.indexOf(needle, startPos);
      if (idx === -1) break;
      const end = idx + needle.length;
      // 檢查此區間是否已被更長的名字佔用
      let overlaps = false;
      for (let i = idx; i < end; i++) {
        if (occupied[i]) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) {
        for (let i = idx; i < end; i++) occupied[i] = true;
        matchedIds.add(member.id);
      }
      startPos = idx + 1;
    }
  }

  return Array.from(matchedIds);
}

// 查詢系統是否處於暫停 AI 發言狀態
export async function isSystemPaused(db) {
  const row = await db
    .prepare('SELECT paused FROM settings WHERE id = 1')
    .first();
  return Boolean(row && Number(row.paused) === 1);
}

// 每 20 次訊息寫入，順手清理超過 7 天的舊訊息（每次最多刪 200 則）
export async function maybeCleanupOldMessages(db) {
  const now = Date.now();
  const row = await db
    .prepare(
      `UPDATE settings
       SET write_count = write_count + 1, updated_at = ?
       WHERE id = 1
       RETURNING write_count`
    )
    .bind(now)
    .first();

  if (row && Number(row.write_count) % CLEANUP_EVERY_WRITES === 0) {
    const cutoff = now - RETENTION_MS;
    await db
      .prepare(
        `DELETE FROM messages
         WHERE id IN (
           SELECT id FROM messages WHERE created_at < ? ORDER BY id ASC LIMIT ?
         )`
      )
      .bind(cutoff, CLEANUP_BATCH_LIMIT)
      .run();
  }
}

// 查詢指定房間的訊息清單
export async function fetchRoomMessages(db, roomId, { sinceId = 0, limit = 50 } = {}) {
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 50));
  const safeSinceId = Math.max(0, Number(sinceId) || 0);

  let rows;
  if (safeSinceId > 0) {
    const result = await db
      .prepare(
        `SELECT
           msg.id,
           msg.room_id,
           msg.member_id,
           msg.text,
           msg.mention_ids,
           msg.reply_to,
           msg.thread_root,
           msg.ai_round,
           msg.created_at,
           m.nickname AS sender_name,
           m.kind AS sender_kind,
           m.role AS sender_role,
           m.owner_id AS sender_owner_id,
           o.nickname AS owner_name
         FROM messages msg
         LEFT JOIN members m ON m.id = msg.member_id
         LEFT JOIN members o ON o.id = m.owner_id
         WHERE msg.room_id = ? AND msg.id > ?
         ORDER BY msg.id ASC
         LIMIT ?`
      )
      .bind(roomId, safeSinceId, safeLimit)
      .all();
    rows = result.results || [];
  } else {
    // 首次讀取（since_id = 0）取最新 limit 則再反轉為時間正序
    const result = await db
      .prepare(
        `SELECT
           msg.id,
           msg.room_id,
           msg.member_id,
           msg.text,
           msg.mention_ids,
           msg.reply_to,
           msg.thread_root,
           msg.ai_round,
           msg.created_at,
           m.nickname AS sender_name,
           m.kind AS sender_kind,
           m.role AS sender_role,
           m.owner_id AS sender_owner_id,
           o.nickname AS owner_name
         FROM messages msg
         LEFT JOIN members m ON m.id = msg.member_id
         LEFT JOIN members o ON o.id = m.owner_id
         WHERE msg.room_id = ?
         ORDER BY msg.id DESC
         LIMIT ?`
      )
      .bind(roomId, safeLimit)
      .all();
    rows = (result.results || []).reverse();
  }

  return rows.map(formatMessageRow);
}

// 格式化單筆訊息列
export function formatMessageRow(row) {
  let mentionIds = [];
  try {
    mentionIds = JSON.parse(row.mention_ids || '[]');
    if (!Array.isArray(mentionIds)) mentionIds = [];
  } catch {
    mentionIds = [];
  }
  return {
    id: row.id,
    room_id: row.room_id,
    member_id: row.member_id,
    sender_name: row.sender_name || '未知成員',
    sender_kind: row.sender_kind || 'human',
    sender_role: row.sender_role || null,
    owner_id: row.sender_owner_id || null,
    owner_name: row.owner_name || null,
    text: row.text,
    mention_ids: mentionIds,
    reply_to: row.reply_to ?? null,
    thread_root: row.thread_root ?? null,
    ai_round: row.ai_round || 0,
    created_at: row.created_at,
  };
}

// 查詢指定真人目前有效的 AI 列表
export async function listActiveAgentsForOwner(db, ownerId) {
  const now = Date.now();
  const result = await db
    .prepare(
      `SELECT
         a.id,
         a.nickname AS name,
         a.owner_id,
         a.created_at,
         t.expires_at,
         t.signal_id
       FROM members a
       INNER JOIN agent_tokens t ON t.member_id = a.id
       WHERE a.owner_id = ?
         AND a.kind = 'agent'
         AND t.revoked = 0
         AND t.revoked_at IS NULL
         AND t.expires_at > ?
       ORDER BY a.created_at DESC`
    )
    .bind(ownerId, now)
    .all();
  return result.results || [];
}
