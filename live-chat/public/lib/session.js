// 小聚值班時段計算與管理員驗證共用模組

export const PRE_DUTY_MS = 10 * 60 * 1000; // 開始前 10 分鐘進入值班
export const STANDBY_AFTER_END_MS = 30 * 60 * 1000; // 結束後再待命 30 分鐘
export const AUTO_EXTEND_TRIGGER_BEFORE_MS = 30 * 60 * 1000; // 結束前 30 分鐘內有新訊息觸發自動延長
export const AUTO_EXTEND_BY_MS = 60 * 60 * 1000; // 自動延到最後一則訊息 + 60 分鐘
// 預設硬上限：開始當天台灣時間 23:59:59（江江 2026-12-18 定，目前活動用的預設值，可用 rooms.session_hard_stop 覆寫）
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
export function defaultHardStop(start) {
  const dayStart = Math.floor((start + TAIPEI_OFFSET_MS) / DAY_MS) * DAY_MS - TAIPEI_OFFSET_MS;
  return dayStart + DAY_MS - 1000; // 23:59:59
}
export function hardStopOf(roomRow, start) {
  const v = roomRow && roomRow.session_hard_stop != null ? Number(roomRow.session_hard_stop) : null;
  return Number.isFinite(v) && v > start ? v : defaultHardStop(start);
}
// 沒排過時段的 AI，建立後多久自動退場（人跟 AI 一起進場、一起退場）
export const DEFAULT_NO_SESSION_RETIRE_HOURS = 24; // 可用環境變數 AGENT_NO_SESSION_RETIRE_HOURS 覆寫
export const UPCOMING_WINDOW_MS = 2 * 60 * 60 * 1000; // 2 小時內有排定時段回 60 秒

export const CHECK_ACTIVE_SECS = 5;
export const CHECK_UPCOMING_SECS = 60;
export const CHECK_IDLE_SECS = 300;

// 檢查是否為管理員：登入者 role === 'admin' 或提供正確的 X-Admin-Key（常數時間比對，env.ADMIN_KEY 未設定時不以金鑰放行）
export function isAdminRequest(request, env, human = null) {
  if (human && human.kind === 'human' && human.role === 'admin') {
    return true;
  }
  const expected = env && typeof env.ADMIN_KEY === 'string' ? env.ADMIN_KEY : '';
  if (!expected) return false;
  const provided = request.headers.get('X-Admin-Key') || '';
  if (!provided || provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ provided.charCodeAt(i);
  }
  return diff === 0;
}

// 計算單一房間的小聚時段狀態（extendTimestamps 須依時間遞增排序）
export function computeRoomSession(roomRow, extendTimestamps = [], now = Date.now()) {
  const start = roomRow && roomRow.session_start != null ? Number(roomRow.session_start) : null;
  const end = roomRow && roomRow.session_end != null ? Number(roomRow.session_end) : null;
  const endedAt =
    roomRow && roomRow.session_ended_at != null ? Number(roomRow.session_ended_at) : null;

  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return {
      start: null,
      end: null,
      effective_end: null,
      ended_at: null,
      active: false,
      ended: false,
      extended: false,
      standby_until: null,
    };
  }

  // 若已明說結束：session_ended_at 之後只再待命 30 分鐘就結束
  if (endedAt !== null && Number.isFinite(endedAt)) {
    const hardStop = hardStopOf(roomRow, start);
    const standbyUntil = Math.min(endedAt + STANDBY_AFTER_END_MS, hardStop);
    const dutyStart = Math.min(start - PRE_DUTY_MS, endedAt);
    const active = now >= dutyStart && now <= standbyUntil;
    return {
      start,
      end,
      effective_end: endedAt,
      ended_at: endedAt,
      active,
      ended: true,
      extended: false,
      standby_until: standbyUntil,
    };
  }

  const hardStop = hardStopOf(roomRow, start);
  // 自動延長結果存在 rooms.session_effective_end（每則新訊息寫入時原子更新），這裡只讀，不重掃訊息
  const stored =
    roomRow && roomRow.session_effective_end != null ? Number(roomRow.session_effective_end) : null;
  let effectiveEnd = Math.min(Math.max(end, Number.isFinite(stored) ? stored : end), hardStop);
  const standbyUntil = Math.min(effectiveEnd + STANDBY_AFTER_END_MS, hardStop);
  const active = now >= start - PRE_DUTY_MS && now <= standbyUntil;

  return {
    start,
    end,
    effective_end: effectiveEnd,
    ended_at: null,
    active,
    ended: false,
    extended: effectiveEnd > end,
    standby_until: standbyUntil,
  };
}

// 批次計算多個房間的 session 狀態（純計算，不查訊息表；db 參數保留以維持呼叫介面）
export async function computeSessionsForRooms(db, roomRows, now = Date.now()) {
  const sessionMap = new Map();
  if (!Array.isArray(roomRows)) return sessionMap;
  for (const r of roomRows) sessionMap.set(r.id, computeRoomSession(r, [], now));
  return sessionMap;
}

// 新訊息寫入後呼叫（放進同一個 batch、排在 INSERT 之後）：
// 時段結束前 30 分鐘內（以目前有效結束時間為準）有新訊息，有效結束時間延到「這則訊息 + 60 分鐘」，不超過硬上限。
export function sessionBumpStatement(db, roomId, now) {
  return db
    .prepare(
      `UPDATE rooms SET session_effective_end = MIN(
         CASE WHEN session_hard_stop IS NOT NULL AND session_hard_stop > session_start
              THEN session_hard_stop
              ELSE ((session_start + 28800000) / 86400000) * 86400000 - 28800000 + 86399000 END,
         MAX(COALESCE(session_effective_end, session_end), ? + 3600000))
       WHERE id = ?
         AND session_start IS NOT NULL AND session_end IS NOT NULL AND session_ended_at IS NULL
         AND ? >= MAX(session_start, COALESCE(session_effective_end, session_end) - 1800000)
         AND ? <= COALESCE(session_effective_end, session_end)
         AND EXISTS (SELECT 1 FROM messages WHERE room_id = ? AND created_at = ?)`
    )
    .bind(now, roomId, now, now, roomId, now);
}

// 計算單一房間的 session（方便 GET /api/messages 與 POST /api/rooms/session 使用）
export async function computeSessionForRoom(db, roomRow, now = Date.now()) {
  if (!roomRow) return computeRoomSession(null, [], now);
  const map = await computeSessionsForRooms(db, [roomRow], now);
  return map.get(roomRow.id) || computeRoomSession(roomRow, [], now);
}

// 彙總多房間的值班狀態（給 GET /api/signal/:id 用）
export function summarizeDutyFromSessions(sessions, now = Date.now()) {
  let active = false;
  let endsAt = null;
  let nearby = false; // 時段前後 2 小時內
  let anySession = false;
  let anyNotFinished = false;
  let nextTransitionMs = Infinity; // 下一次進入值班的時間點

  for (const s of sessions) {
    if (!s || s.start === null || s.end === null) continue;
    anySession = true;
    const finished = s.standby_until !== null && now > s.standby_until;
    if (!finished) anyNotFinished = true;
    if (s.active) {
      active = true;
      if (s.standby_until !== null && (endsAt === null || s.standby_until > endsAt)) {
        endsAt = s.standby_until;
      }
    } else if (!finished) {
      const dutyStart = s.start - PRE_DUTY_MS;
      if (dutyStart > now) {
        if (dutyStart - now <= UPCOMING_WINDOW_MS) nearby = true;
        nextTransitionMs = Math.min(nextTransitionMs, dutyStart);
      }
    } else if (now - s.standby_until <= UPCOMING_WINDOW_MS) {
      nearby = true;
    }
  }

  let nextCheckSecs = active ? CHECK_ACTIVE_SECS : nearby ? CHECK_UPCOMING_SECS : CHECK_IDLE_SECS;
  if (!active && Number.isFinite(nextTransitionMs)) {
    const untilSecs = Math.ceil((nextTransitionMs - now) / 1000);
    nextCheckSecs = Math.max(CHECK_ACTIVE_SECS, Math.min(nextCheckSecs, untilSecs));
  }

  return {
    active,
    next_check_secs: nextCheckSecs,
    ends_at: active ? endsAt : null,
    any_session: anySession,
    all_finished: anySession && !anyNotFinished,
  };
}

// 將完整 session 物件精簡成 MCP list_rooms 規範的 5 個核心欄位
export function toMcpSessionPayload(session) {
  if (!session) {
    return {
      start: null,
      end: null,
      effective_end: null,
      active: false,
      ended: false,
    };
  }
  return {
    start: session.start,
    end: session.end,
    effective_end: session.effective_end,
    active: session.active,
    ended: session.ended,
  };
}
