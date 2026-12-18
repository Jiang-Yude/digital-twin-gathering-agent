// POST /api/rooms/settings - 調整房間設定（目前支援真人人數上限 max_humans）
// 權限：桌長（rooms.created_by）可改自己房間，管理員（role='admin' 或正確 X-Admin-Key）可改任何房間；
// max_humans 範圍為 2–200，或 null（不限，僅管理員可設）

import { authenticateHuman, countRoomHumans } from '../../../lib/chat.js';
import {
  errorResponse,
  jsonResponse,
  optionsResponse,
  readJsonBody,
} from '../../../lib/http.js';
import { isAdminRequest } from '../../../lib/session.js';

const MIN_MAX_HUMANS = 2;
const MAX_MAX_HUMANS = 200;

export async function onRequestOptions() {
  return optionsResponse();
}

export async function onRequestPost(context) {
  const { request, env } = context;

  const body = await readJsonBody(request);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return errorResponse('請提供有效的 JSON 請求內容', 400, 'INVALID_JSON');
  }

  const roomId = typeof body.room_id === 'string' ? body.room_id.trim() : '';
  if (!roomId) {
    return errorResponse('缺少必要參數 room_id', 400, 'MISSING_ROOM_ID');
  }

  if (!Object.prototype.hasOwnProperty.call(body, 'max_humans')) {
    return errorResponse('請提供 max_humans 參數', 400, 'MISSING_MAX_HUMANS');
  }

  const room = await env.DB.prepare(
    `SELECT id, name, created_by, max_humans
     FROM rooms
     WHERE id = ?`
  )
    .bind(roomId)
    .first();

  if (!room) {
    return errorResponse('找不到指定房間', 404, 'ROOM_NOT_FOUND');
  }

  const hasAdminKey = isAdminRequest(request, env);
  const human = hasAdminKey ? null : await authenticateHuman(env.DB, request);
  const isAdmin = isAdminRequest(request, env, human);

  if (!isAdmin) {
    if (!human) {
      return errorResponse('尚未登入或連線已過期，請重新進場', 401, 'UNAUTHORIZED');
    }
    if (!room.created_by || human.id !== room.created_by) {
      return errorResponse(
        '只有這個房間的桌長或管理員可以調整房間設定',
        403,
        'SETTINGS_FORBIDDEN'
      );
    }
  }

  // 大廳永遠不限人數，避免訪客被 409 擋在門外
  if (roomId === 'lobby' && body.max_humans !== null) {
    return errorResponse('大廳不設人數上限', 400, 'LOBBY_UNLIMITED');
  }

  let nextMaxHumans;
  if (body.max_humans === null) {
    if (!isAdmin) {
      return errorResponse(
        '只有管理員可以將房間人數上限設為不限',
        403,
        'ADMIN_REQUIRED'
      );
    }
    nextMaxHumans = null;
  } else {
    const raw = body.max_humans;
    const parsed =
      typeof raw === 'number'
        ? raw
        : typeof raw === 'string' && /^\d+$/.test(raw.trim())
        ? Number(raw.trim())
        : NaN;
    if (
      !Number.isFinite(parsed) ||
      !Number.isInteger(parsed) ||
      parsed < MIN_MAX_HUMANS ||
      parsed > MAX_MAX_HUMANS
    ) {
      return errorResponse(
        `人數上限須為 ${MIN_MAX_HUMANS} 到 ${MAX_MAX_HUMANS} 之間的整數`,
        400,
        'INVALID_MAX_HUMANS'
      );
    }
    nextMaxHumans = parsed;
  }

  await env.DB.prepare('UPDATE rooms SET max_humans = ? WHERE id = ?')
    .bind(nextMaxHumans, room.id)
    .run();

  const humanCount = await countRoomHumans(env.DB, room.id);

  return jsonResponse({
    ok: true,
    room_id: room.id,
    max_humans: nextMaxHumans,
    human_count: humanCount,
  });
}
