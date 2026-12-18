// POST /api/rooms/session - 設定、延長或結束房間的小聚值班時段
// 權限：一般房間桌長（rooms.created_by）或管理員（role='admin' 或正確 X-Admin-Key）可操作；大廳（created_by IS NULL）僅限管理員

import { authenticateHuman } from '../../../lib/chat.js';
import {
  errorResponse,
  jsonResponse,
  optionsResponse,
  readJsonBody,
} from '../../../lib/http.js';
import {
  computeSessionForRoom,
  hardStopOf,
  isAdminRequest,
} from '../../../lib/session.js';

const MAX_SCHEDULE_SPAN_MS = 24 * 60 * 60 * 1000;

function parseTimestampMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.round(raw);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      return Number(trimmed);
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return NaN;
}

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

  const room = await env.DB.prepare(
    `SELECT id, name, created_by, session_start, session_end, session_ended_at, session_hard_stop, session_effective_end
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

  if (room.created_by === null) {
    // 大廳（created_by 為 null）只有管理員（role='admin' 或正確 X-Admin-Key）能設
    if (!isAdmin) {
      return errorResponse(
        '大廳的小聚時段僅限管理員設定',
        403,
        'ADMIN_REQUIRED'
      );
    }
  } else if (!isAdmin) {
    if (!human) {
      return errorResponse('尚未登入或連線已過期，請重新進場', 401, 'UNAUTHORIZED');
    }
    if (human.id !== room.created_by) {
      return errorResponse(
        '只有這個房間的桌長或管理員可以調整小聚時段',
        403,
        'SESSION_FORBIDDEN'
      );
    }
  }

  const now = Date.now();
  const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : 'set';

  if (action === 'end') {
    if (room.session_start == null || room.session_end == null) {
      return errorResponse('這個房間尚未排定小聚時段', 400, 'SESSION_NOT_SET');
    }

    await env.DB.prepare(
      'UPDATE rooms SET session_ended_at = ? WHERE id = ?'
    )
      .bind(now, room.id)
      .run();

    const updatedRoom = { ...room, session_ended_at: now };
    const session = await computeSessionForRoom(env.DB, updatedRoom, now);

    return jsonResponse({
      ok: true,
      room_id: room.id,
      action: 'end',
      session,
    });
  }

  if (action === 'extend') {
    if (room.session_start == null || room.session_end == null) {
      return errorResponse('請先設定小聚時段，再延長時間', 400, 'SESSION_NOT_SET');
    }

    const minutes =
      body.minutes === undefined || body.minutes === null ? 30 : Number(body.minutes);
    if (!Number.isFinite(minutes) || !Number.isInteger(minutes) || minutes < 1 || minutes > 480) {
      return errorResponse('延長分鐘數需為 1 到 480 之間的整數', 400, 'INVALID_MINUTES');
    }

    // 一條 SQL 原子計算：以「當下」的有效結束時間為基準延長，夾在硬上限內，回傳實際寫入值（避免與自動延長互相覆蓋）
    const hardStopSql = `CASE WHEN session_hard_stop IS NOT NULL AND session_hard_stop > session_start
              THEN session_hard_stop
              ELSE ((session_start + 28800000) / 86400000) * 86400000 - 28800000 + 86399000 END`;
    const updated = await env.DB.prepare(
      `UPDATE rooms
         SET session_end = MIN(${hardStopSql}, MAX(?, COALESCE(session_effective_end, session_end)) + ?),
             session_effective_end = NULL,
             session_ended_at = NULL
       WHERE id = ?
         AND MAX(?, COALESCE(session_effective_end, session_end)) < ${hardStopSql}
       RETURNING session_start, session_end, session_ended_at, session_hard_stop, session_effective_end`
    )
      .bind(now, minutes * 60 * 1000, room.id, now)
      .first();

    if (!updated) {
      return errorResponse('已到這場小聚的最晚結束時間，不能再延長', 400, 'HARD_STOP_REACHED');
    }

    const before = Math.max(now, Number(room.session_effective_end || room.session_end || now));
    const actualMinutes = Math.max(0, Math.round((Number(updated.session_end) - before) / 60000));
    const updatedRoom = { ...room, ...updated };
    const session = await computeSessionForRoom(env.DB, updatedRoom, now);

    return jsonResponse({
      ok: true,
      room_id: room.id,
      action: 'extend',
      minutes: actualMinutes,
      requested_minutes: minutes,
      capped: actualMinutes < minutes,
      session,
    });
  }

  if (action !== 'set') {
    return errorResponse(`不支援的操作類型：${action}`, 400, 'INVALID_ACTION');
  }

  const startMs = parseTimestampMs(body.start);
  const endMs = parseTimestampMs(body.end);

  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return errorResponse('請提供有效的開始與結束時間（毫秒時間戳）', 400, 'INVALID_TIME_RANGE');
  }
  if (endMs <= startMs) {
    return errorResponse('結束時間必須晚於開始時間', 400, 'INVALID_TIME_RANGE');
  }
  if (endMs - startMs > MAX_SCHEDULE_SPAN_MS) {
    return errorResponse('單次排定的小聚時段不可超過 24 小時', 400, 'SESSION_TOO_LONG');
  }

  // 選填：自訂硬上限（不填＝開始當天台灣時間 23:59:59）
  // 省略 hard_stop＝沿用房間原本的設定；明確傳 null＝改回預設；傳時間要晚於開始時間
  let hardStopMs;
  if (body.hard_stop === undefined) {
    hardStopMs = room.session_hard_stop != null && Number(room.session_hard_stop) > startMs
      ? Number(room.session_hard_stop)
      : null;
  } else if (body.hard_stop === null) {
    hardStopMs = null;
  } else {
    const hardStopRaw = parseTimestampMs(body.hard_stop);
    if (!Number.isFinite(hardStopRaw) || hardStopRaw <= startMs) {
      return errorResponse('最晚結束時間必須晚於開始時間', 400, 'INVALID_HARD_STOP');
    }
    hardStopMs = hardStopRaw;
  }

  const effectiveHardStop = hardStopOf({ session_hard_stop: hardStopMs }, startMs);
  if (endMs > effectiveHardStop) {
    return errorResponse('結束時間不能晚於這場小聚的最晚結束時間（預設開始當天 23:59:59）', 400, 'END_AFTER_HARD_STOP');
  }
  // 同一場（開始時間沒變）重存時保留已自動延長的結果，換新場次才清掉
  const keepEffective =
    room.session_start != null && Number(room.session_start) === startMs && room.session_effective_end != null
      ? Number(room.session_effective_end)
      : null;

  await env.DB.prepare(
    'UPDATE rooms SET session_start = ?, session_end = ?, session_ended_at = NULL, session_hard_stop = ?, session_effective_end = ? WHERE id = ?'
  )
    .bind(startMs, endMs, hardStopMs, keepEffective, room.id)
    .run();

  const updatedRoom = {
    ...room,
    session_start: startMs,
    session_end: endMs,
    session_ended_at: null,
    session_hard_stop: hardStopMs,
    session_effective_end: keepEffective,
  };
  const session = await computeSessionForRoom(env.DB, updatedRoom, now);

  return jsonResponse({
    ok: true,
    room_id: room.id,
    action: 'set',
    session,
  });
}
