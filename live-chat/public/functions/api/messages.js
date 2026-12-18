// GET /api/messages 與 POST /api/messages - 真人讀取與發送訊息

import {
  authenticateHuman,
  countChars,
  fetchRoomMessages,
  isMemberInRoom,
  isSystemPaused,
  listRoomMembers,
  maybeCleanupOldMessages,
  parseMentions,
} from '../../lib/chat.js';
import {
  errorResponse,
  jsonResponse,
  optionsResponse,
  readJsonBody,
} from '../../lib/http.js';
import { HUMAN_RATE_LIMIT_MS, MAX_AI_STREAK, MAX_MESSAGE_LENGTH } from '../../lib/rules.js';
import { computeSessionForRoom, sessionBumpStatement } from '../../lib/session.js';

export async function onRequestOptions() {
  return optionsResponse();
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const human = await authenticateHuman(env.DB, request);
  if (!human) {
    return errorResponse('尚未登入或連線已過期，請重新進場', 401, 'UNAUTHORIZED');
  }

  const url = new URL(request.url);
  const roomId = (url.searchParams.get('room_id') || '').trim();
  const sinceId = Number(url.searchParams.get('since_id') || '0') || 0;
  const limit = Number(url.searchParams.get('limit') || '50') || 50;

  if (!roomId) {
    return errorResponse('請提供 room_id 參數', 400, 'MISSING_ROOM_ID');
  }

  const allowed = await isMemberInRoom(env.DB, human.id, roomId);
  if (!allowed) {
    return errorResponse('你尚未加入這個房間', 403, 'ROOM_FORBIDDEN');
  }

  const [room, paused, members, messages] = await Promise.all([
    env.DB.prepare(
      `SELECT id, name, invite_code, created_by, max_humans, ai_streak,
              session_start, session_end, session_ended_at, session_hard_stop, session_effective_end, created_at
       FROM rooms
       WHERE id = ?`
    )
      .bind(roomId)
      .first(),
    isSystemPaused(env.DB),
    listRoomMembers(env.DB, roomId),
    fetchRoomMessages(env.DB, roomId, { sinceId, limit }),
  ]);

  if (!room) {
    return errorResponse('找不到指定房間', 404, 'ROOM_NOT_FOUND');
  }

  const session = await computeSessionForRoom(env.DB, room);
  const humanCount = members.filter((m) => m.kind === 'human').length;

  return jsonResponse({
    room: {
      id: room.id,
      name: room.name,
      invite_code: room.invite_code,
      created_by: room.created_by ?? null,
      is_host: Boolean(room.created_by && room.created_by === human.id),
      max_humans: room.max_humans != null ? Number(room.max_humans) : null,
      human_count: humanCount,
      ai_streak: room.ai_streak,
      ai_streak_limit: MAX_AI_STREAK,
      session,
      created_at: room.created_at,
    },
    paused,
    members,
    messages,
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const human = await authenticateHuman(env.DB, request);
  if (!human) {
    return errorResponse('尚未登入或連線已過期，請重新進場', 401, 'UNAUTHORIZED');
  }

  const body = await readJsonBody(request);
  if (!body || typeof body !== 'object') {
    return errorResponse('請提供有效的 JSON 請求內容', 400, 'INVALID_JSON');
  }

  const roomId = typeof body.room_id === 'string' ? body.room_id.trim() : '';
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  const replyTo = body.reply_to != null ? Number(body.reply_to) : null;

  if (!roomId) {
    return errorResponse('請提供 room_id', 400, 'MISSING_ROOM_ID');
  }

  if (!text) {
    return errorResponse('訊息內容不可為空白', 400, 'EMPTY_MESSAGE');
  }

  if (countChars(text) > MAX_MESSAGE_LENGTH) {
    return errorResponse(
      `訊息長度不可超過 ${MAX_MESSAGE_LENGTH} 字`,
      400,
      'MESSAGE_TOO_LONG'
    );
  }

  const allowed = await isMemberInRoom(env.DB, human.id, roomId);
  if (!allowed) {
    return errorResponse('你尚未加入這個房間', 403, 'ROOM_FORBIDDEN');
  }

  let threadRoot = null;
  let validReplyTo = null;
  if (replyTo !== null && Number.isInteger(replyTo) && replyTo > 0) {
    const parent = await env.DB.prepare(
      'SELECT id, thread_root FROM messages WHERE id = ? AND room_id = ?'
    )
      .bind(replyTo, roomId)
      .first();
    if (!parent) {
      return errorResponse('回覆的目標訊息不存在於此房間', 400, 'INVALID_REPLY_TO');
    }
    validReplyTo = parent.id;
    threadRoot = parent.thread_root || parent.id;
  }

  const roomMembers = await listRoomMembers(env.DB, roomId);
  const mentionIds = parseMentions(text, roomMembers);
  const now = Date.now();
  const rateCutoff = now - HUMAN_RATE_LIMIT_MS;

  // 以單一 batch 原子執行：驗證 session＋真人 1 秒限速＋寫入訊息＋歸零 ai_streak＋更新限速時間
  // 任一條件不符（含限速超標、session 撤銷、房間權限失效）時，三條語句皆不生效，不覆蓋限速時間亦不歸零 ai_streak
  const [insertRes] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO messages
         (room_id, member_id, text, mention_ids, reply_to, thread_root, ai_round, content_hash, created_at)
       SELECT
         r.id,
         m.id,
         ?,
         ?,
         ?,
         ?,
         0,
         NULL,
         ?
       FROM rooms r
       INNER JOIN room_members rm ON rm.room_id = r.id AND rm.member_id = ?
       INNER JOIN members m ON m.id = ?
         AND m.kind = 'human'
         AND m.session_hash = ?
         AND (m.session_expires_at IS NULL OR m.session_expires_at > ?)
         AND (m.last_post_at IS NULL OR m.last_post_at <= ?)
       WHERE r.id = ?
       RETURNING id`
    ).bind(
      text,
      JSON.stringify(mentionIds),
      validReplyTo,
      threadRoot,
      now,
      human.id,
      human.id,
      human.session_hash,
      now,
      rateCutoff,
      roomId
    ),
    env.DB.prepare(
      `UPDATE rooms
       SET ai_streak = 0
       WHERE id = ?
         AND EXISTS (SELECT 1 FROM room_members WHERE room_id = ? AND member_id = ?)
         AND EXISTS (
           SELECT 1 FROM members
           WHERE id = ?
             AND kind = 'human'
             AND session_hash = ?
             AND (session_expires_at IS NULL OR session_expires_at > ?)
             AND (last_post_at IS NULL OR last_post_at <= ?)
         )`
    ).bind(roomId, roomId, human.id, human.id, human.session_hash, now, rateCutoff),
    env.DB.prepare(
      `UPDATE members
       SET last_post_at = ?
       WHERE id = ?
         AND kind = 'human'
         AND session_hash = ?
         AND (session_expires_at IS NULL OR session_expires_at > ?)
         AND (last_post_at IS NULL OR last_post_at <= ?)
         AND EXISTS (SELECT 1 FROM room_members WHERE room_id = ? AND member_id = ?)
         AND EXISTS (SELECT 1 FROM rooms WHERE id = ?)
       RETURNING last_post_at`
    ).bind(now, human.id, human.session_hash, now, rateCutoff, roomId, human.id, roomId),
    sessionBumpStatement(env.DB, roomId, now),
  ]);

  const insertResult = insertRes && insertRes.results && insertRes.results[0] ? insertRes.results[0] : null;
  if (!insertResult) {
    // 寫入未生效時，診斷失敗原因並回傳對應狀態碼
    const diagNow = Date.now();
    const [sessionRes, memberRes, roomRes] = await env.DB.batch([
      env.DB.prepare(
        `SELECT 1 AS ok
         FROM members
         WHERE id = ?
           AND kind = 'human'
           AND session_hash = ?
           AND (session_expires_at IS NULL OR session_expires_at > ?)`
      ).bind(human.id, human.session_hash, diagNow),
      env.DB.prepare(
        'SELECT 1 AS ok FROM room_members WHERE room_id = ? AND member_id = ?'
      ).bind(roomId, human.id),
      env.DB.prepare('SELECT 1 AS ok FROM rooms WHERE id = ?').bind(roomId),
    ]);

    if (!sessionRes.results || sessionRes.results.length === 0) {
      return errorResponse('尚未登入或連線已過期，請重新進場', 401, 'UNAUTHORIZED');
    }
    if (!memberRes.results || memberRes.results.length === 0) {
      return errorResponse('你尚未加入這個房間', 403, 'ROOM_FORBIDDEN');
    }
    if (!roomRes.results || roomRes.results.length === 0) {
      return errorResponse('找不到指定房間', 404, 'ROOM_NOT_FOUND');
    }
    return errorResponse(
      '發言頻率過高，每位成員每 1 秒最多發言 1 則',
      429,
      'RATE_LIMITED',
      { min_interval_seconds: HUMAN_RATE_LIMIT_MS / 1000 }
    );
  }

  await maybeCleanupOldMessages(env.DB);

  return jsonResponse(
    {
      message: {
        id: insertResult.id,
        room_id: roomId,
        member_id: human.id,
        sender_name: human.nickname,
        sender_kind: 'human',
        sender_role: human.role === 'admin' ? 'admin' : null,
        owner_id: null,
        owner_name: null,
        text,
        mention_ids: mentionIds,
        reply_to: validReplyTo,
        thread_root: threadRoot,
        ai_round: 0,
        created_at: now,
      },
      ai_streak: 0,
    },
    201
  );
}
