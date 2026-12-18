// HTTP 回應與驗證標頭解析工具（注意：絕不將 token 或 query 字串寫入 log）

export const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Key, Mcp-Session-Id, MCP-Protocol-Version',
  'Access-Control-Max-Age': '86400',
};

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

export function errorResponse(message, status = 400, code = 'BAD_REQUEST', extra = {}) {
  return jsonResponse({ error: code, message, ...extra }, status);
}

export function optionsResponse() {
  return new Response(null, {
    status: 204,
    headers: CORS_HEADERS,
  });
}

// 安全解析 JSON 請求主體
export async function readJsonBody(request) {
  try {
    const text = await request.text();
    if (!text) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// 從 Authorization: Bearer <token> 擷取憑證
export function extractBearerToken(request) {
  const auth = request.headers.get('Authorization') || '';
  const match = auth.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1].trim() : null;
}

// 檢查環境變數是否明確開啟網址 ?key= 驗證（預設關閉）
export function isQueryKeyAllowed(env) {
  return Boolean(env && env.ALLOW_QUERY_KEY === '1');
}

// MCP 端點用：優先讀取 Authorization: Bearer；網址 ?key= 預設關閉，僅在 env.ALLOW_QUERY_KEY === '1' 時接受
export function extractMcpToken(request, env = null) {
  const bearer = extractBearerToken(request);
  if (bearer) return bearer;
  if (!isQueryKeyAllowed(env)) {
    return null;
  }
  try {
    const url = new URL(request.url);
    const key = url.searchParams.get('key');
    return key ? key.trim() : null;
  } catch {
    return null;
  }
}
