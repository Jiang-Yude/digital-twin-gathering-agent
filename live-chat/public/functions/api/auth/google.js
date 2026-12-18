// POST /api/auth/google - 使用 Google Identity Services ID Token（JWT RS256）登入並核發 session

import { generateId, generateToken, sha256Hex } from '../../../lib/crypto.js';
import {
  countRoomHumans,
  isMemberInRoom,
  listRoomsForHuman,
  sanitizeName,
} from '../../../lib/chat.js';
import {
  errorResponse,
  jsonResponse,
  optionsResponse,
  readJsonBody,
} from '../../../lib/http.js';
import { MAX_AI_STREAK, TOKEN_TTL_MS } from '../../../lib/rules.js';
import { computeSessionForRoom } from '../../../lib/session.js';

const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const JWKS_CACHE_TTL_SEC = 3600;
const CLOCK_SKEW_SEC = 60;

function base64UrlToUint8Array(b64url) {
  if (
    typeof b64url !== 'string' ||
    !b64url ||
    b64url.length % 4 === 1 ||
    !/^[A-Za-z0-9_-]+$/.test(b64url)
  ) {
    throw new Error('INVALID_BASE64URL');
  }
  const padded =
    b64url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64url.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeBase64UrlJson(b64url) {
  const bytes = base64UrlToUint8Array(b64url);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  return JSON.parse(text);
}

async function fetchGoogleJwks(forceRefresh = false) {
  const cache = typeof caches !== 'undefined' && caches.default ? caches.default : null;
  const cacheKey = new Request(GOOGLE_JWKS_URL, { method: 'GET' });

  if (cache && !forceRefresh) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) {
        const data = await cached.json();
        if (data && Array.isArray(data.keys)) {
          return data;
        }
      }
    } catch {
      // 快取讀取失敗時改為直接向 Google 取得公鑰
    }
  }

  const res = await fetch(GOOGLE_JWKS_URL, { method: 'GET' });
  if (!res.ok) {
    throw new Error(`JWKS_FETCH_FAILED_${res.status}`);
  }
  const text = await res.text();
  const data = JSON.parse(text);
  if (!data || !Array.isArray(data.keys)) {
    throw new Error('INVALID_JWKS');
  }

  if (cache) {
    try {
      const toCache = new Response(text, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': `public, max-age=${JWKS_CACHE_TTL_SEC}`,
        },
      });
      await cache.put(cacheKey, toCache);
    } catch {
      // 快取寫入失敗不影響驗證流程
    }
  }

  return data;
}

async function findGoogleJwkByKid(kid) {
  const jwks = await fetchGoogleJwks(false);
  let matched = jwks.keys.find((k) => k && k.kid === kid && k.kty === 'RSA');
  if (matched) return matched;

  // 若 Google 剛輪替金鑰，略過快取重新拉一次 JWKS
  const refreshed = await fetchGoogleJwks(true);
  matched = refreshed.keys.find((k) => k && k.kid === kid && k.kty === 'RSA');
  return matched || null;
}

async function verifyGoogleIdToken(credential, expectedClientId) {
  if (typeof credential !== 'string') return null;
  const parts = credential.trim().split('.');
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = parts;
  let header;
  let payload;
  let signatureBytes;
  try {
    header = decodeBase64UrlJson(headerB64);
    payload = decodeBase64UrlJson(payloadB64);
    signatureBytes = base64UrlToUint8Array(sigB64);
  } catch {
    return null;
  }

  if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    return null;
  }

  if (!payload || typeof payload !== 'object') {
    return null;
  }

  // 檢查 aud、iss、exp、email_verified、sub
  if (payload.aud !== expectedClientId) {
    return null;
  }
  if (payload.iss !== 'https://accounts.google.com' && payload.iss !== 'accounts.google.com') {
    return null;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (
    typeof payload.exp !== 'number' ||
    !Number.isFinite(payload.exp) ||
    payload.exp + CLOCK_SKEW_SEC < nowSec
  ) {
    return null;
  }
  if (
    typeof payload.nbf === 'number' &&
    Number.isFinite(payload.nbf) &&
    payload.nbf - CLOCK_SKEW_SEC > nowSec
  ) {
    return null;
  }
  if (payload.email_verified !== true) {
    return null;
  }
  const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
  if (!sub) {
    return null;
  }

  let jwk;
  try {
    jwk = await findGoogleJwkByKid(header.kid);
  } catch {
    return null;
  }
  if (!jwk) {
    return null;
  }

  try {
    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      cryptoKey,
      signatureBytes,
      signingInput
    );
    if (!valid) return null;
  } catch {
    return null;
  }

  return {
    sub,
    hd: typeof payload.hd === 'string' ? payload.hd.trim().toLowerCase() : '',
    email: typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '',
    name:
      typeof payload.name === 'string' && payload.name.trim()
        ? payload.name.trim()
        : typeof payload.given_name === 'string'
        ? payload.given_name.trim()
        : '',
  };
}

// 僅在記憶體比對 email 是否在 ADMIN_EMAILS 名單中，絕不將 email 寫入資料庫
// 只認 Google 自己能擔保的信箱：@gmail.com，或 Workspace 網域帳號（token 帶 hd 且與信箱網域相同）。
// 外部信箱掛在 Google 帳號上時 email_verified 只代表「曾經驗證過」，信箱易主有風險，一律不給管理員。
function computeRoleFromEmail(email, env, hd = '') {
  const raw = env && typeof env.ADMIN_EMAILS === 'string' ? env.ADMIN_EMAILS : '';
  if (!raw || !email) return null;
  const target = email.trim().toLowerCase();
  if (!target) return null;
  const domain = target.split('@')[1] || '';
  const googleVouched = domain === 'gmail.com' || (hd && hd === domain);
  if (!googleVouched) return null;
  const list = raw
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  return list.includes(target) ? 'admin' : null;
}

function fallbackGoogleNickname(rawName) {
  if (typeof rawName !== 'string') return '成員';
  const cleaned = rawName.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!cleaned) return '成員';
  return Array.from(cleaned).slice(0, 24).join('').trim() || '成員';
}

export async function onRequestOptions() {
  return optionsResponse();
}

export async function onRequestPost(context) {
  const { request, env } = context;

  const expectedClientId =
    env && typeof env.GOOGLE_CLIENT_ID === 'string' ? env.GOOGLE_CLIENT_ID.trim() : '';
  if (!expectedClientId) {
    return errorResponse('目前尚未啟用 Google 登入', 503, 'GOOGLE_AUTH_DISABLED');
  }

  const body = await readJsonBody(request);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return errorResponse('請提供有效的 JSON 請求內容', 400, 'INVALID_JSON');
  }

  const credential = typeof body.credential === 'string' ? body.credential.trim() : '';
  if (!credential) {
    return errorResponse('缺少 Google 登入憑證，請重新登入', 401, 'INVALID_GOOGLE_TOKEN');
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

  // 暱稱選填：若有主動輸入則檢查長度，未填則沿用既有暱稱或改用 Google 名字
  let explicitNickname = '';
  if (body.nickname !== undefined && body.nickname !== null && String(body.nickname).trim() !== '') {
    explicitNickname = sanitizeName(String(body.nickname), 24);
    if (!explicitNickname) {
      return errorResponse('請輸入 1 到 24 字以內的暱稱', 400, 'INVALID_NICKNAME');
    }
  }

  const verified = await verifyGoogleIdToken(credential, expectedClientId);
  if (!verified) {
    return errorResponse('Google 登入驗證失敗或已過期，請重新登入', 401, 'INVALID_GOOGLE_TOKEN');
  }

  // 每次登入重新計算管理員身分（絕不儲存 email）
  const role = computeRoleFromEmail(verified.email, env, verified.hd);
  const isAdmin = role === 'admin';

  // 有 invite_code 就加入該房間，沒有就進大廳
  const inviteCode =
    typeof body.invite_code === 'string' ? body.invite_code.trim().toLowerCase() : '';
  const room = inviteCode
    ? await env.DB.prepare(
        `SELECT id, name, invite_code, created_by, max_humans, ai_streak,
                session_start, session_end, session_ended_at, session_hard_stop, session_effective_end, created_at
         FROM rooms
         WHERE LOWER(invite_code) = ?`
      )
        .bind(inviteCode)
        .first()
    : await env.DB.prepare(
        `SELECT id, name, invite_code, created_by, max_humans, ai_streak,
                session_start, session_end, session_ended_at, session_hard_stop, session_effective_end, created_at
         FROM rooms
         WHERE id = 'lobby'`
      ).first();

  if (!room) {
    return errorResponse('找不到對應的房間邀請碼，請確認後再試', 404, 'ROOM_NOT_FOUND');
  }

  const existing = await env.DB.prepare(
    `SELECT id, room_id, nickname, kind, google_sub, role, created_at
     FROM members
     WHERE google_sub = ? AND kind = 'human'`
  )
    .bind(verified.sub)
    .first();

  const now = Date.now();
  const sessionToken = generateToken('st_');
  const sessionHash = await sha256Hex(sessionToken);
  const expiresAt = now + TOKEN_TTL_MS;

  let memberId;
  let finalNickname;
  let memberCreatedAt;

  if (existing) {
    memberId = existing.id;
    memberCreatedAt = existing.created_at;
    finalNickname =
      explicitNickname || existing.nickname || fallbackGoogleNickname(verified.name);

    const isHost = Boolean(room.created_by && room.created_by === memberId);
    const alreadyInRoom = await isMemberInRoom(env.DB, memberId, room.id);
    const isExempt = isAdmin || isHost || alreadyInRoom || room.max_humans == null;

    if (!isExempt) {
      // 原子檢查真人上限並寫入 room_members（管理員、桌長、已在房內者不受限）
      const joinRes = await env.DB.prepare(
        `INSERT OR IGNORE INTO room_members (room_id, member_id, joined_at)
         SELECT r.id, ?, ?
         FROM rooms r
         WHERE r.id = ?
           AND (
             r.max_humans IS NULL
             OR EXISTS (SELECT 1 FROM room_members WHERE room_id = r.id AND member_id = ?)
             OR (
               SELECT COUNT(*)
               FROM room_members rm2
               INNER JOIN members m2 ON m2.id = rm2.member_id AND m2.kind = 'human'
               WHERE rm2.room_id = r.id
             ) < r.max_humans
           )
         RETURNING room_id`
      )
        .bind(memberId, now, room.id, memberId)
        .first();

      if (!joinRes) {
        const nowInRoom = await isMemberInRoom(env.DB, memberId, room.id);
        if (!nowInRoom) {
          return errorResponse(
            `這個小群已滿（上限 ${room.max_humans} 人）`,
            409,
            'ROOM_FULL'
          );
        }
      }
    }

    const stmts = [
      env.DB.prepare(
        `UPDATE members
         SET room_id = ?,
             nickname = ?,
             role = ?,
             session_hash = ?,
             session_expires_at = ?,
             consent_version = ?,
             consented_at = ?
         WHERE id = ? AND kind = 'human'`
      ).bind(
        room.id,
        finalNickname,
        role,
        sessionHash,
        expiresAt,
        consentVersion,
        now,
        memberId
      ),
    ];
    if (isExempt) {
      stmts.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO room_members (room_id, member_id, joined_at)
           VALUES (?, ?, ?)`
        ).bind(room.id, memberId, now)
      );
    }
    await env.DB.batch(stmts);
  } else {
    memberId = generateId('u_');
    memberCreatedAt = now;
    finalNickname = explicitNickname || fallbackGoogleNickname(verified.name);
    const exemptFlag = isAdmin || room.max_humans == null ? 1 : 0;

    let insertMemberRes;
    try {
      [insertMemberRes] = await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO members
             (id, room_id, nickname, kind, owner_id, google_sub, role, session_hash, session_expires_at, consent_version, consented_at, created_at)
           SELECT ?, r.id, ?, 'human', NULL, ?, ?, ?, ?, ?, ?, ?
           FROM rooms r
           WHERE r.id = ?
             AND (
               ? = 1
               OR r.max_humans IS NULL
               OR (
                 SELECT COUNT(*)
                 FROM room_members rm2
                 INNER JOIN members m2 ON m2.id = rm2.member_id AND m2.kind = 'human'
                 WHERE rm2.room_id = r.id
               ) < r.max_humans
             )
           RETURNING id`
        ).bind(
          memberId,
          finalNickname,
          verified.sub,
          role,
          sessionHash,
          expiresAt,
          consentVersion,
          now,
          now,
          room.id,
          exemptFlag
        ),
        env.DB.prepare(
          `INSERT OR IGNORE INTO room_members (room_id, member_id, joined_at)
           SELECT ?, m.id, ?
           FROM members m
           WHERE m.id = ?`
        ).bind(room.id, now, memberId),
      ]);
    } catch (err) {
      const msg = String(err?.message || err || '');
      if (/UNIQUE constraint failed|idx_members_google_sub|members\.google_sub/i.test(msg)) {
        return errorResponse('偵測到重複的同時登入請求，請再試一次', 409, 'CONCURRENT_LOGIN');
      }
      return errorResponse('Google 登入失敗，請稍後再試', 500, 'GOOGLE_LOGIN_FAILED');
    }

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
  }

  const rooms = await listRoomsForHuman(env.DB, memberId);
  const currentRoomObj =
    rooms.find((r) => r.id === room.id) || {
      id: room.id,
      name: room.name,
      invite_code: room.invite_code,
      created_by: room.created_by ?? null,
      is_host: Boolean(room.created_by && room.created_by === memberId),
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
      nickname: finalNickname,
      kind: 'human',
      role,
      google: true,
      consent_version: consentVersion,
      consented_at: now,
      created_at: memberCreatedAt,
    },
    room: currentRoomObj,
    rooms,
  });
}
