// POST /api/rooms/join - 已登入真人以邀請碼加入其他小群（其 AI 會自動同步獲得該房權限）

import { authenticateHuman } from '../../../lib/chat.js';
import {
  errorResponse,
  jsonResponse,
  optionsResponse,
  readJsonBody,
} from '../../../lib/http.js';
import { MAX_AI_STREAK } from '../../../lib/rules.js';
import { computeSessionForRoom } from '../../../lib/session.js';

export async function onRequestOptions() {
  return optionsResponse();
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

  const inviteCode =
    typeof body.invite_code === 'string' ? body.invite_code.trim().toLowerCase() : '';
  if (!inviteCode) {
    return errorResponse('請輸入房間邀請碼', 400, 'INVALID_INVITE_CODE');
  }

  const consentVersion =
    typeof body.consent_version === 'string' ? body.consent_version.trim() : '';
  if (!consentVersion || consentVersion.length > 64) {
    return errorResponse(
      '請先勾選並同意「本聊天室的發言會被其他成員的 AI 讀取」告知聲明',
      400,
      'CONSENT_REQUIRED'
    );
  }

  const room = await env.DB.prepare(
    `SELECT id, name, invite_code, created_by, ai_streak,
            session_start, session_end, session_ended_at, session_hard_stop, session_effective_end, created_at
     FROM rooms
     WHERE LOWER(invite_code) = ?`
  )
    .bind(inviteCode)
    .first();

  if (!room) {
    return errorResponse('找不到對應的房間邀請碼，請確認後再試', 404, 'ROOM_NOT_FOUND');
  }

  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO room_members (room_id, member_id, joined_at)
       VALUES (?, ?, ?)`
    ).bind(room.id, human.id, now),
    env.DB.prepare(
      `UPDATE members SET consent_version = ?, consented_at = ? WHERE id = ?`
    ).bind(consentVersion, now, human.id),
  ]);

  const session = await computeSessionForRoom(env.DB, room, now);

  return jsonResponse({
    room: {
      id: room.id,
      name: room.name,
      invite_code: room.invite_code,
      created_by: room.created_by ?? null,
      ai_streak: room.ai_streak,
      ai_streak_limit: MAX_AI_STREAK,
      session,
      created_at: room.created_at,
    },
  });
}
