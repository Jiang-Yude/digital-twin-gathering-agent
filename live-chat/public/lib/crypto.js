// 加密與隨機值工具（僅使用 Web Crypto API，無外部套件）

const INVITE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

// 將 Uint8Array 轉為無填充的 base64url 字串
function toBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

// 產生高熵隨機 token（32 位元組，預設前綴 tk_）
export function generateToken(prefix = 'tk_') {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `${prefix}${toBase64Url(bytes)}`;
}

// 產生短隨機識別碼（12 位元組）
export function generateId(prefix = '') {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `${prefix}${toBase64Url(bytes)}`;
}

// 產生無金鑰訊號識別碼（18 位元組 -> 精準 24 字元 base64url）
export function generateSignalId() {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

// 產生好唸好輸入的房間邀請碼（預設 8 碼小寫英數，避開易混淆字元）
export function generateInviteCode(length = 8) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let code = '';
  for (let i = 0; i < length; i++) {
    code += INVITE_ALPHABET[bytes[i] % INVITE_ALPHABET.length];
  }
  return code;
}

// 計算 UTF-8 字串的 SHA-256 十六進位雜湊值
export async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i++) {
    hex += view[i].toString(16).padStart(2, '0');
  }
  return hex;
}
