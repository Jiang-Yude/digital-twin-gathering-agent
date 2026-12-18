// GET /api/signal/:id - 無金鑰 AI 值班訊號查詢（給 Muse hook 輪詢使用）
// 不需驗證；絕不回傳 token、訊息內容、人名或房名；一次查詢最多 2–3 個簡單 SELECT

import { jsonResponse, optionsResponse } from '../../../lib/http.js';
import {
  computeSessionsForRooms,
  summarizeDutyFromSessions,
  DEFAULT_NO_SESSION_RETIRE_HOURS,
} from '../../../lib/session.js';

export async function onRequestOptions() {
  return optionsResponse();
}

export async function onRequestGet(context) {
  const { env, params } = context;
  const signalId = typeof params.id === 'string' ? params.id.trim() : '';

  if (!signalId || signalId.length > 64) {
    return jsonResponse({ gone: true }, 404);
  }

  const now = Date.now();

  // SELECT 1：查訊號對應的有效 AI 入場券
  const tokenRow = await env.DB.prepare(
    `SELECT token_hash, member_id, owner_id, last_mention_id, created_at
     FROM agent_tokens
     WHERE signal_id = ?
       AND revoked = 0
       AND revoked_at IS NULL
       AND expires_at > ?`
  )
    .bind(signalId, now)
    .first();

  if (!tokenRow) {
    return jsonResponse({ gone: true }, 404);
  }

  const globalCursor = Number(tokenRow.last_mention_id || 0);
  const likePattern = `%"${tokenRow.member_id}"%`;

  // SELECT 2（待處理點名）＋ SELECT 3（主人所在房間的小聚時段）單批查詢
  const [mentionsRes, roomsRes] = await env.DB.batch([
    env.DB.prepare(
      `SELECT msg.id, msg.mention_ids
       FROM messages msg
       INNER JOIN room_members rm
         ON rm.room_id = msg.room_id AND rm.member_id = ?
       LEFT JOIN agent_mention_cursors c
         ON c.token_hash = ? AND c.room_id = msg.room_id
       WHERE msg.id > MAX(?, COALESCE(c.last_mention_id, 0))
         AND msg.member_id != ?
         AND msg.mention_ids LIKE ?
       ORDER BY msg.id ASC
       LIMIT 10`
    ).bind(
      tokenRow.owner_id,
      tokenRow.token_hash,
      globalCursor,
      tokenRow.member_id,
      likePattern
    ),
    env.DB.prepare(
      `SELECT r.id, r.session_start, r.session_end, r.session_ended_at, r.session_hard_stop, r.session_effective_end
       FROM room_members rm
       INNER JOIN rooms r ON r.id = rm.room_id
       WHERE rm.member_id = ?
         AND r.session_start IS NOT NULL
         AND r.session_end IS NOT NULL`
    ).bind(tokenRow.owner_id),
  ]);

  let pending = false;
  for (const row of mentionsRes.results || []) {
    try {
      const parsed = JSON.parse(row.mention_ids || '[]');
      if (Array.isArray(parsed) && parsed.includes(tokenRow.member_id)) {
        pending = true;
        break;
      }
    } catch {
      // 忽略格式異常的舊資料
    }
  }

  const roomRows = roomsRes.results || [];
  const sessionMap = await computeSessionsForRooms(env.DB, roomRows, now);
  // 這隻 AI 建立之前就已結束的舊場次不算（例如大廳昨天的場次），免得新貼的值班設定一上線就被關掉
  const createdAt = Number(tokenRow.created_at || 0);
  const relevant = Array.from(sessionMap.values()).filter(
    (x) => !(x && x.standby_until !== null && x.standby_until < createdAt)
  );
  const duty = summarizeDutyFromSessions(relevant, now);

  // 人跟 AI 一起進場、一起退場：這場小聚結束（含待命、最晚硬上限）就叫值班腳本自己停用，
  // 結束後才來的點名不再叫醒；從沒排過時段的 AI 建立超過 N 小時（預設 24）也停用。下次活動主人再貼一次值班設定。
  const retireHours = Number(env.AGENT_NO_SESSION_RETIRE_HOURS) > 0
    ? Number(env.AGENT_NO_SESSION_RETIRE_HOURS)
    : DEFAULT_NO_SESSION_RETIRE_HOURS;
  const retire =
    duty.all_finished ||
    (!duty.any_session && now - Number(tokenRow.created_at || now) > retireHours * 3600 * 1000);
  if (retire) {
    return jsonResponse({ gone: true, reason: 'session_over' });
  }

  return jsonResponse({
    pending,
    active: duty.active,
    next_check_secs: duty.next_check_secs,
    ends_at: duty.ends_at,
  });
}
