// GET /api/me - 取得目前登入真人的資訊、已加入房間清單與有效 AI

import {
  authenticateHuman,
  listActiveAgentsForOwner,
  listRoomsForHuman,
} from '../../lib/chat.js';
import { errorResponse, jsonResponse, optionsResponse } from '../../lib/http.js';

export async function onRequestOptions() {
  return optionsResponse();
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const human = await authenticateHuman(env.DB, request);
  if (!human) {
    return errorResponse('尚未登入或連線已過期，請重新進場', 401, 'UNAUTHORIZED');
  }

  const [rooms, agents] = await Promise.all([
    listRoomsForHuman(env.DB, human.id),
    listActiveAgentsForOwner(env.DB, human.id),
  ]);

  const mcpUrl = new URL('/mcp', request.url).toString();

  return jsonResponse({
    member: {
      id: human.id,
      room_id: human.room_id,
      nickname: human.nickname,
      kind: human.kind,
      role: human.role === 'admin' ? 'admin' : null,
      google: Boolean(human.google_sub),
      consent_version: human.consent_version,
      consented_at: human.consented_at,
      created_at: human.created_at,
    },
    rooms,
    agents: agents.map((a) => ({
      ...a,
      mcp_url: mcpUrl,
      signal_url: a.signal_id
        ? new URL(`/api/signal/${a.signal_id}`, request.url).toString()
        : null,
    })),
  });
}
