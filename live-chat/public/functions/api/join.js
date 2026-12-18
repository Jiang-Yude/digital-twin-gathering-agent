// POST /api/join - 真人憑暱稱、邀請碼與同意聲明進場

import { generateId, generateToken, sha256Hex } from '../../lib/crypto.js';
import { countRoomHumans, listRoomsForHuman, sanitizeName } from '../../lib/chat.js';
import {
  errorResponse,
  jsonResponse,
  optionsResponse,
  readJsonBody,
} from '../../lib/http.js';
import { MAX_AI_STREAK, TOKEN_TTL_MS } from '../../lib/rules.js';
import { computeSessionForRoom } from '../../lib/session.js';

export async function onRequestOptions() {
  return optionsResponse();
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const body = await readJsonBody(request);
  if (!body || typeof body !== 'object') {
    return errorResponse('請提供有效的 JSON 請求內容', 400, 'INVALID_JSON');
  }

  const nickname = sanitizeName(body.nickname, 24);
  if (!nickname) {
    return errorResponse('請輸入 1 到 24 字以內的暱稱', 400, 'INVALID_NICKNAME');
  }

  const inviteCode =
    typeof body.invite_code === 'string' ? body.invite_code.trim().toLowerCase() : '';
  if (!inviteCode) {
    return errorResponse('請輸入房間邀請碼', 400, 'INVALID_INVITE_CODE');
  }

  // 強制驗證同意版本（規格第 9 段第 8 點）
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
    `SELECT id, name, invite_code, created_by, max_humans, ai_streak,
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
  const memberId = generateId('u_');
  const sessionToken = generateToken('st_');
  const sessionHash = await sha256Hex(sessionToken);
  const expiresAt = now + TOKEN_TTL_MS;

  const [insertMemberRes] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO members
         (id, room_id, nickname, kind, owner_id, session_hash, session_expires_at, consent_version, consented_at, created_at)
       SELECT ?, r.id, ?, 'human', NULL, ?, ?, ?, ?, ?
       FROM rooms r
       WHERE r.id = ?
         AND (
           r.max_humans IS NULL
           OR (
             SELECT COUNT(*)
             FROM room_members rm2
             INNER JOIN members m2 ON m2.id = rm2.member_id AND m2.kind = 'human'
             WHERE rm2.room_id = r.id
           ) < r.max_humans
         )
       RETURNING id`
    ).bind(memberId, nickname, sessionHash, expiresAt, consentVersion, now, now, room.id),
    env.DB.prepare(
      `INSERT OR IGNORE INTO room_members (room_id, member_id, joined_at)
       SELECT ?, m.id, ?
       FROM members m
       WHERE m.id = ?`
    ).bind(room.id, now, memberId),
  ]);

  const inserted =
    insertMemberRes && insertMemberRes.results && insertMemberRes.results[0]
      ? insertMemberRes.results[0]
      : null;
  if (!inserted) {
    return errorResponse(
      `這個小群已滿（上限 ${room.max_humans} 人）`,
      409,
      'ROOM_FULL'
    );
  }

  const rooms = await listRoomsForHuman(env.DB, memberId);
  const currentRoomObj =
    rooms.find((r) => r.id === room.id) || {
      id: room.id,
      name: room.name,
      invite_code: room.invite_code,
      created_by: room.created_by ?? null,
      is_host: false,
      max_humans: room.max_humans != null ? Number(room.max_humans) : null,
      human_count: await countRoomHumans(env.DB, room.id),
      ai_streak: room.ai_streak,
      ai_streak_limit: MAX_AI_STREAK,
      session: await computeSessionForRoom(env.DB, room, now),
      created_at: room.created_at,
    };

  return jsonResponse({
    token: sessionToken,
    member: {
      id: memberId,
      room_id: room.id,
      nickname,
      kind: 'human',
      role: null,
      google: false,
      consent_version: consentVersion,
      consented_at: now,
      created_at: now,
    },
    room: currentRoomObj,
    rooms,
  });
}
