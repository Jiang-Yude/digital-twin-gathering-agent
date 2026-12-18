// GET /api/rooms 與 POST /api/rooms - 查詢已加入房間與開新小群

import { generateId, generateInviteCode } from '../../lib/crypto.js';
import {
  authenticateHuman,
  listRoomsForHuman,
  sanitizeName,
} from '../../lib/chat.js';
import {
  errorResponse,
  jsonResponse,
  optionsResponse,
  readJsonBody,
} from '../../lib/http.js';
import { MAX_AI_STREAK } from '../../lib/rules.js';
import { computeRoomSession } from '../../lib/session.js';

export async function onRequestOptions() {
  return optionsResponse();
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const human = await authenticateHuman(env.DB, request);
  if (!human) {
    return errorResponse('尚未登入或連線已過期，請重新進場', 401, 'UNAUTHORIZED');
  }

  const rooms = await listRoomsForHuman(env.DB, human.id);
  return jsonResponse({ rooms });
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

  const name = sanitizeName(body.name, 32);
  if (!name) {
    return errorResponse('請輸入 1 到 32 字以內的房間名稱', 400, 'INVALID_ROOM_NAME');
  }

  const now = Date.now();
  const roomId = generateId('rm_');
  let inviteCode = null;

  // 嘗試產生不重複的邀請碼
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = generateInviteCode(8);
    try {
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO rooms (id, name, invite_code, created_by, ai_streak, created_at)
           VALUES (?, ?, ?, ?, 0, ?)`
        ).bind(roomId, name, candidate, human.id, now),
        env.DB.prepare(
          `INSERT OR IGNORE INTO room_members (room_id, member_id, joined_at)
           VALUES (?, ?, ?)`
        ).bind(roomId, human.id, now),
      ]);
      inviteCode = candidate;
      break;
    } catch (err) {
      if (attempt === 4) {
        return errorResponse('建立小群失敗，請稍後再試', 500, 'CREATE_ROOM_FAILED');
      }
    }
  }

  return jsonResponse(
    {
      room: {
        id: roomId,
        name,
        invite_code: inviteCode,
        created_by: human.id,
        ai_streak: 0,
        ai_streak_limit: MAX_AI_STREAK,
        session: computeRoomSession(null, [], now),
        created_at: now,
      },
    },
    201
  );
}
