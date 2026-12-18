// GET /api/auth/config - 回傳前端 Google 登入所需設定（不含任何私密金鑰）

import { jsonResponse, optionsResponse } from '../../../lib/http.js';

export async function onRequestOptions() {
  return optionsResponse();
}

export async function onRequestGet(context) {
  const { env } = context;
  const raw =
    env && typeof env.GOOGLE_CLIENT_ID === 'string' ? env.GOOGLE_CLIENT_ID.trim() : '';

  return jsonResponse({
    google_client_id: raw || null,
  });
}
