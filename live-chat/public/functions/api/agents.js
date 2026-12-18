// GET /api/agents 與 POST /api/agents - 查詢與建立自己的 AI（每位真人最多 1 隻）

import { generateId, generateSignalId, generateToken, sha256Hex } from '../../lib/crypto.js';
import {
  authenticateHuman,
  listActiveAgentsForOwner,
  sanitizeName,
} from '../../lib/chat.js';
import {
  errorResponse,
  isQueryKeyAllowed,
  jsonResponse,
  optionsResponse,
  readJsonBody,
} from '../../lib/http.js';
import { buildPasteInstruction, TOKEN_TTL_MS } from '../../lib/rules.js';

export async function onRequestOptions() {
  return optionsResponse();
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const human = await authenticateHuman(env.DB, request);
  if (!human) {
    return errorResponse('尚未登入或連線已過期，請重新進場', 401, 'UNAUTHORIZED');
  }

  const agents = await listActiveAgentsForOwner(env.DB, human.id);
  const mcpUrl = new URL('/mcp', request.url).toString();

  return jsonResponse({
    agents: agents.map((a) => ({
      ...a,
      mcp_url: mcpUrl,
      signal_url: a.signal_id
        ? new URL(`/api/signal/${a.signal_id}`, request.url).toString()
        : null,
    })),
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

  const name = sanitizeName(body.name, 24);
  if (!name) {
    return errorResponse('請為你的 AI 輸入 1 到 24 字以內的名稱', 400, 'INVALID_NAME');
  }

  const now = Date.now();

  // 建立新 AI 前，先將該真人已過期但尚未標記撤銷的舊入場券標記 revoked_at，避免佔用唯一索引
  await env.DB.prepare(
    `UPDATE agent_tokens
     SET revoked = 1, revoked_at = ?, waiting_id = NULL, waiting_since = NULL
     WHERE owner_id = ?
       AND revoked_at IS NULL
       AND expires_at <= ?`
  )
    .bind(now, human.id, now)
    .run();

  // 每位真人最多只能擁有 1 隻有效中的 AI
  const existing = await listActiveAgentsForOwner(env.DB, human.id);
  if (existing.length >= 1) {
    return errorResponse(
      '每位成員最多只能建立 1 隻 AI，請先撤銷現有 AI 後再重新建立',
      409,
      'AGENT_LIMIT_REACHED',
      { existing_agent: existing[0] }
    );
  }

  const agentId = generateId('ai_');
  const rawToken = generateToken('tk_');
  const tokenHash = await sha256Hex(rawToken);
  const signalId = generateSignalId();
  const expiresAt = now + TOKEN_TTL_MS;

  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO members
           (id, room_id, nickname, kind, owner_id, session_hash, session_expires_at, consent_version, consented_at, created_at)
         VALUES (?, ?, ?, 'agent', ?, NULL, NULL, NULL, NULL, ?)`
      ).bind(agentId, human.room_id, name, human.id, now),
      env.DB.prepare(
        `INSERT INTO agent_tokens
           (token_hash, member_id, owner_id, signal_id, revoked, revoked_at, expires_at, last_post_at, last_mention_id, waiting_id, waiting_since, created_at)
         VALUES (?, ?, ?, ?, 0, NULL, ?, NULL, 0, NULL, NULL, ?)`
      ).bind(tokenHash, agentId, human.id, signalId, expiresAt, now),
    ]);
  } catch (err) {
    // 並發撞到唯一部分索引 idx_one_active_agent 時回傳 409（batch 會整批回滾）
    const msg = String(err?.message || err || '');
    if (/UNIQUE constraint failed|idx_one_active_agent|agent_tokens\.owner_id/i.test(msg)) {
      const currentActive = await listActiveAgentsForOwner(env.DB, human.id);
      return errorResponse(
        '每位成員最多只能建立 1 隻 AI，請先撤銷現有 AI 後再重新建立',
        409,
        'AGENT_LIMIT_REACHED',
        currentActive[0] ? { existing_agent: currentActive[0] } : {}
      );
    }
    return errorResponse('建立 AI 失敗，請稍後再試', 500, 'CREATE_AGENT_FAILED');
  }

  const mcpUrl = new URL('/mcp', request.url).toString();
  const signalUrl = new URL(`/api/signal/${signalId}`, request.url).toString();
  const pasteInstruction = buildPasteInstruction({
    agentName: name,
    ownerNickname: human.nickname,
    mcpUrl,
    token: rawToken,
  });

  // 注意：rawToken 僅在此回傳一次，資料庫只保存 SHA-256 雜湊
  // mcp_url_with_key 僅在管理員明確開啟 ALLOW_QUERY_KEY=1 時才回傳
  const payload = {
    agent: {
      id: agentId,
      name,
      owner_id: human.id,
      owner_nickname: human.nickname,
      signal_id: signalId,
      signal_url: signalUrl,
      created_at: now,
      expires_at: expiresAt,
    },
    token: rawToken,
    mcp_url: mcpUrl,
    signal_id: signalId,
    signal_url: signalUrl,
    paste_instruction: pasteInstruction,
  };
  if (isQueryKeyAllowed(env)) {
    payload.mcp_url_with_key = `${mcpUrl}?key=${rawToken}`;
  }

  return jsonResponse(payload, 201);
}
