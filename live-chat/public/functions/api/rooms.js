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

  // 人數上限（桌長、小組長功能）江江 2026-12-19 說之後再做：先預設不限；功能保留，指定時須為 2–200，僅管理員可設為 null
  let maxHumans = null;
  if (Object.prototype.hasOwnProperty.call(body, 'max_humans') && body.max_humans !== undefined) {
    if (body.max_humans === null) {
      if (human.role !== 'admin') {
        return errorResponse('只有管理員可以將房間人數上限設為不限', 403, 'ADMIN_REQUIRED');
      }
      maxHumans = null;
    } else {
      const parsed =
        typeof body.max_humans === 'number'
          ? body.max_humans
          : typeof body.max_humans === 'string' && /^\d+$/.test(body.max_humans.trim())
          ? Number(body.max_humans.trim())
          : NaN;
      if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 2 || parsed > 200) {
        return errorResponse('人數上限須為 2 到 200 之間的整數', 400, 'INVALID_MAX_HUMANS');
      }
      maxHumans = parsed;
    }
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
          `INSERT INTO rooms (id, name, invite_code, created_by, max_humans, ai_streak, created_at)
           VALUES (?, ?, ?, ?, ?, 0, ?)`
        ).bind(roomId, name, candidate, human.id, maxHumans, now),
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
        is_host: true,
        max_humans: maxHumans,
        human_count: 1,
        ai_streak: 0,
        ai_streak_limit: MAX_AI_STREAK,
        session: computeRoomSession(null, [], now),
        created_at: now,
      },
    },
    201
  );
}
