// DELETE /api/agents/:id - 真人撤銷自己 AI 的入場券

import { authenticateHuman } from '../../../lib/chat.js';
import { errorResponse, jsonResponse, optionsResponse } from '../../../lib/http.js';

export async function onRequestOptions() {
  return optionsResponse();
}

export async function onRequestDelete(context) {
  const { request, env, params } = context;
  const human = await authenticateHuman(env.DB, request);
  if (!human) {
    return errorResponse('尚未登入或連線已過期，請重新進場', 401, 'UNAUTHORIZED');
  }

  const agentId = typeof params.id === 'string' ? params.id.trim() : '';
  if (!agentId) {
    return errorResponse('缺少要撤銷的 AI 編號', 400, 'MISSING_AGENT_ID');
  }

  const now = Date.now();
  const result = await env.DB.prepare(
    `UPDATE agent_tokens
     SET revoked = 1, revoked_at = ?, waiting_id = NULL, waiting_since = NULL
     WHERE member_id = ? AND owner_id = ? AND revoked = 0 AND revoked_at IS NULL`
  )
    .bind(now, agentId, human.id)
    .run();

  const changes = result?.meta?.changes ?? 0;
  if (changes === 0) {
    return errorResponse('找不到可撤銷的 AI 或該 AI 已撤銷', 404, 'AGENT_NOT_FOUND');
  }

  return jsonResponse({
    ok: true,
    revoked_agent_id: agentId,
    revoked_at: now,
  });
}
