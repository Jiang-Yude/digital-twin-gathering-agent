// POST /api/logout - 真人登出並由後端撤銷目前 session

import { authenticateHuman } from '../../lib/chat.js';
import { errorResponse, jsonResponse, optionsResponse } from '../../lib/http.js';

export async function onRequestOptions() {
  return optionsResponse();
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const human = await authenticateHuman(env.DB, request);
  if (!human) {
    return errorResponse('尚未登入或連線已過期，請重新進場', 401, 'UNAUTHORIZED');
  }

  const now = Date.now();
  await env.DB.prepare(
    `UPDATE members
     SET session_hash = NULL, session_expires_at = ?
     WHERE id = ?
       AND kind = 'human'
       AND session_hash = ?`
  )
    .bind(now, human.id, human.session_hash)
    .run();

  return jsonResponse({
    ok: true,
    logged_out_at: now,
  });
}
