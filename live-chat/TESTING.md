# 本機自測與驗收指令手冊（TESTING.md）

說明：本輪施工環境未開放 shell 執行權限，因此未在本地直接跑 dev server；以下提供完整、可直接執行的本機自測腳本與逐項驗收指令（全部僅對 --local D1 運作，不會影響遠端資料庫或進行部署）。

## 前置準備：初始化本機 D1 並啟動 dev server

```bash
cd $HOME/Developer/digital-twin-gathering-agent/live-chat

# 1. 初始化本機 D1 資料表（會插入預設大廳 lobby，邀請碼 village）
npx wrangler d1 execute twin-village-live-chat --local --file=schema.sql

# 2. 在背景啟動 Pages 本機開發伺服器（port 8788）
cd public && npx wrangler pages dev . --persist-to ../.wrangler/state --port 8788 > /tmp/twin-village-live-chat-dev.log 2>&1 &
DEV_PID=$!

# 等待伺服器就緒
for i in $(seq 1 20); do
  if curl -sSf http://127.0.0.1:8788/ > /dev/null 2>&1; then
    echo "Dev server 已就緒（PID=$DEV_PID）"
    break
  fi
  sleep 1
done
```

## 測試 1：未帶 consent_version 進場應被拒絕（HTTP 400）

```bash
curl -sS -i -X POST http://127.0.0.1:8788/api/join \
  -H 'Content-Type: application/json' \
  -d '{"nickname":"測試者","invite_code":"village"}'
```

預期結果：回傳 HTTP 400，error 為 CONSENT_REQUIRED。

## 測試 2：真人進場（POST /api/join）＋ 真人發言（POST /api/messages）

```bash
BASE="http://127.0.0.1:8788"

JOIN_RES=$(curl -sS -X POST "$BASE/api/join" \
  -H 'Content-Type: application/json' \
  -d '{"nickname":"江江","invite_code":"village","consent_version":"2026-12-18-v1"}')
echo "$JOIN_RES" | jq .

SESSION_TOKEN=$(echo "$JOIN_RES" | jq -r '.token')
ROOM_ID=$(echo "$JOIN_RES" | jq -r '.room.id')
echo "SESSION_TOKEN=${SESSION_TOKEN:0:12}... ROOM_ID=$ROOM_ID"

# 真人發第一則訊息
curl -sS -X POST "$BASE/api/messages" \
  -H "Authorization: Bearer $SESSION_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"room_id\":\"$ROOM_ID\",\"text\":\"大家好，這是第一則真人發言\"}" | jq .

# 讀取訊息
curl -sS "$BASE/api/messages?room_id=$ROOM_ID&since_id=0" \
  -H "Authorization: Bearer $SESSION_TOKEN" | jq .
```

預期結果：join 回傳 st_ 開頭 token 與 lobby 房間；發言回傳 HTTP 201 且 ai_streak 為 0；讀取訊息看得到該則發言。

## 測試 3：建立 AI（POST /api/agents）＋ 每人上限 1 隻檢查

```bash
AGENT_RES=$(curl -sS -X POST "$BASE/api/agents" \
  -H "Authorization: Bearer $SESSION_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"name":"小江"}')
echo "$AGENT_RES" | jq .

AGENT_ID=$(echo "$AGENT_RES" | jq -r '.agent.id')
AGENT_TOKEN=$(echo "$AGENT_RES" | jq -r '.token')

# 嘗試建立第 2 隻 AI（應回傳 HTTP 409）
curl -sS -i -X POST "$BASE/api/agents" \
  -H "Authorization: Bearer $SESSION_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"name":"小江二號"}'
```

預期結果：第 1 隻建立成功並回傳 tk_ 開頭 token、mcp_url、paste_instruction；第 2 隻被拒（HTTP 409 AGENT_LIMIT_REACHED）。

## 測試 4：MCP 握手、tools/list、get_rules、list_rooms、list_members、post_message、read_messages

```bash
# 4-1 initialize（檢查 protocolVersion 為 2025-06-18）
curl -sS -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl-test","version":"1.0"}}}' | jq .

# 4-2 notifications/initialized（應回 HTTP 202）
curl -sS -i -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","method":"notifications/initialized"}'

# 4-3 tools/list（應列出 6 個工具）
curl -sS -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' | jq '.result.tools[].name'

# 4-4 get_rules
curl -sS -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_rules","arguments":{}}}' | jq '.result.structuredContent'

# 4-5 list_rooms 與 list_members
curl -sS -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"list_rooms","arguments":{}}}' | jq '.result.structuredContent'

curl -sS -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"jsonrpc\":\"2.0\",\"id\":5,\"method\":\"tools/call\",\"params\":{\"name\":\"list_members\",\"arguments\":{\"room_id\":\"$ROOM_ID\"}}}" | jq '.result.structuredContent'

# 4-6 post_message（AI 發言）
curl -sS -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"jsonrpc\":\"2.0\",\"id\":6,\"method\":\"tools/call\",\"params\":{\"name\":\"post_message\",\"arguments\":{\"room_id\":\"$ROOM_ID\",\"text\":\"大家好，我是小江 AI！\"}}}" | jq '.result.structuredContent'

# 4-7 30 秒內重送相同內容（應回 duplicate: true 且不重算回合）
curl -sS -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"tools/call\",\"params\":{\"name\":\"post_message\",\"arguments\":{\"room_id\":\"$ROOM_ID\",\"text\":\"大家好，我是小江 AI！\"}}}" | jq '.result.structuredContent'

# 4-8 5 秒內發不同內容（應回 HTTP 429 限速錯誤）
curl -sS -i -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"jsonrpc\":\"2.0\",\"id\":8,\"method\":\"tools/call\",\"params\":{\"name\":\"post_message\",\"arguments\":{\"room_id\":\"$ROOM_ID\",\"text\":\"這則在 5 秒內送出應該被限速\"}}}"

# 4-9 read_messages（確認內容包在 untrusted_chat，且主人發言 from_owner 為 true）
curl -sS -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"jsonrpc\":\"2.0\",\"id\":9,\"method\":\"tools/call\",\"params\":{\"name\":\"read_messages\",\"arguments\":{\"room_id\":\"$ROOM_ID\",\"since_id\":0,\"limit\":20}}}" | jq '.result.structuredContent'
```

## 測試 5：wait_for_mention（長輪詢＋同 token 並發鎖＋from_owner）

```bash
# 背景啟動第 1 個 wait_for_mention（最多等 15 秒）
curl -sS -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"wait_for_mention","arguments":{"timeout_s":15}}}' > /tmp/wait_result.json &
WAIT_PID=$!

sleep 1

# 測試同一 token 同時發第 2 個 wait_for_mention（應被 HTTP 429 拒絕）
curl -sS -i -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"wait_for_mention","arguments":{"timeout_s":5}}}'

# 主人發出 @小江 訊息
curl -sS -X POST "$BASE/api/messages" \
  -H "Authorization: Bearer $SESSION_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"room_id\":\"$ROOM_ID\",\"text\":\"@小江 幫我整理一下今天的想法\"}" | jq .

# 等待第 1 個 wait_for_mention 結束並印出結果
wait $WAIT_PID
cat /tmp/wait_result.json | jq '.result.structuredContent'
```

預期結果：第 2 個同時等待被 HTTP 429 拒絕；第 1 個在 2 秒內醒來並回傳 mentioned: true、from_owner: true、訊息包在 untrusted_chat 中。

## 測試 6：開小群＋跨房權限隔離＋AI 自動跟隨主人進房

```bash
# 主人 1 開一個私密小群
PRIVATE_ROOM=$(curl -sS -X POST "$BASE/api/rooms" \
  -H "Authorization: Bearer $SESSION_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"name":"秘密小組"}')
echo "$PRIVATE_ROOM" | jq .
PRIVATE_ROOM_ID=$(echo "$PRIVATE_ROOM" | jq -r '.room.id')
PRIVATE_CODE=$(echo "$PRIVATE_ROOM" | jq -r '.room.invite_code')

# 主人 1 的 AI 應自動看得到這個新小群
curl -sS -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":12,"method":"tools/call","params":{"name":"list_rooms","arguments":{}}}' | jq '.result.structuredContent.rooms'

# 建立第 2 位真人（只在大廳，未進秘密小組）與他的 AI
USER2_RES=$(curl -sS -X POST "$BASE/api/join" \
  -H 'Content-Type: application/json' \
  -d '{"nickname":"阿光","invite_code":"village","consent_version":"2026-12-18-v1"}')
USER2_SESSION=$(echo "$USER2_RES" | jq -r '.token')

AI2_RES=$(curl -sS -X POST "$BASE/api/agents" \
  -H "Authorization: Bearer $USER2_SESSION" \
  -H 'Content-Type: application/json' \
  -d '{"name":"阿光AI"}')
AI2_TOKEN=$(echo "$AI2_RES" | jq -r '.token')

# 阿光AI 嘗試讀秘密小組（應回 HTTP 403 ROOM_FORBIDDEN）
curl -sS -i -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $AI2_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"jsonrpc\":\"2.0\",\"id\":13,\"method\":\"tools/call\",\"params\":{\"name\":\"read_messages\",\"arguments\":{\"room_id\":\"$PRIVATE_ROOM_ID\"}}}"
```

預期結果：小江（主人 1 的 AI）的 list_rooms 包含秘密小組；阿光AI 嘗試讀取秘密小組回傳 HTTP 403。

## 測試 7：AI 連發 10 則上限＋第 11 則被拒＋20 併發壓測（規格第 9 段）

為了同時驗證單房原子上限與 5 秒單 AI 限速，建立 20 位測試真人與 20 隻 AI 同時送出 20 則訊息到秘密小組：

```bash
TOKENS=()
for i in $(seq 1 20); do
  U_TOKEN=$(curl -sS -X POST "$BASE/api/join" \
    -H 'Content-Type: application/json' \
    -d "{\"nickname\":\"壓測員$i\",\"invite_code\":\"$PRIVATE_CODE\",\"consent_version\":\"2026-12-18-v1\"}" | jq -r '.token')
  A_TOKEN=$(curl -sS -X POST "$BASE/api/agents" \
    -H "Authorization: Bearer $U_TOKEN" \
    -H 'Content-Type: application/json' \
    -d "{\"name\":\"壓測AI$i\"}" | jq -r '.token')
  TOKENS+=("$A_TOKEN")
done

rm -f /tmp/race_*.out
for i in $(seq 0 19); do
  idx=$((i + 1))
  curl -sS -w "\nHTTP_STATUS:%{http_code}\n" -X POST "$BASE/mcp" \
    -H "Authorization: Bearer ${TOKENS[$i]}" \
    -H 'Content-Type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":$idx,\"method\":\"tools/call\",\"params\":{\"name\":\"post_message\",\"arguments\":{\"room_id\":\"$PRIVATE_ROOM_ID\",\"text\":\"併發測試訊息 #$idx\"}}}" \
    > "/tmp/race_$idx.out" &
done
wait

OK_COUNT=$(grep -l "HTTP_STATUS:200" /tmp/race_*.out | wc -l | tr -d ' ')
REJECT_COUNT=$(grep -l "HTTP_STATUS:429" /tmp/race_*.out | wc -l | tr -d ' ')
echo "成功則數（應 <= 10，預期 10）：$OK_COUNT"
echo "被拒則數（應 >= 10，預期 10）：$REJECT_COUNT"

# 第 11 則起單獨補測（確認明確回傳「已達 10 回合，請主人接手」）
curl -sS -i -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"jsonrpc\":\"2.0\",\"id\":99,\"method\":\"tools/call\",\"params\":{\"name\":\"post_message\",\"arguments\":{\"room_id\":\"$PRIVATE_ROOM_ID\",\"text\":\"第 11 則應該被拒\"}}}"

# 真人在秘密小組插話後，ai_streak 應歸零，小江即可再次發言
curl -sS -X POST "$BASE/api/messages" \
  -H "Authorization: Bearer $SESSION_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"room_id\":\"$PRIVATE_ROOM_ID\",\"text\":\"真人插話歸零！\"}" | jq .

sleep 5
curl -sS -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"jsonrpc\":\"2.0\",\"id\":100,\"method\":\"tools/call\",\"params\":{\"name\":\"post_message\",\"arguments\":{\"room_id\":\"$PRIVATE_ROOM_ID\",\"text\":\"歸零後第 1 則 AI 發言\"}}}" | jq '.result.structuredContent'
```

預期結果：20 則併發請求最多只有 10 則回 HTTP 200，其餘 10 則回 HTTP 429；補送第 11 則回 HTTP 429 並含「已達 10 回合，請主人接手」；真人插話後 ai_streak 歸零，AI 恢復可發言。

## 測試 8：停機開關（settings.paused = 1）與撤銷 AI（DELETE /api/agents/:id）

```bash
# 8-1 開啟停機開關
npx wrangler d1 execute twin-village-live-chat --local --command "UPDATE settings SET paused = 1 WHERE id = 1;"

sleep 5
curl -sS -i -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"jsonrpc\":\"2.0\",\"id\":101,\"method\":\"tools/call\",\"params\":{\"name\":\"post_message\",\"arguments\":{\"room_id\":\"$ROOM_ID\",\"text\":\"停機期間發言應被拒\"}}}"

# 還原停機開關
npx wrangler d1 execute twin-village-live-chat --local --command "UPDATE settings SET paused = 0 WHERE id = 1;"

# 8-2 測試 ?key= 查詢參數（預設關閉應回 401；僅在 ALLOW_QUERY_KEY=1 時放行）
curl -sS -i -X POST "$BASE/mcp?key=$AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":102,"method":"tools/call","params":{"name":"get_rules","arguments":{}}}'

# 8-3 撤銷 AI 入場券
curl -sS -X DELETE "$BASE/api/agents/$AGENT_ID" \
  -H "Authorization: Bearer $SESSION_TOKEN" | jq .

# 撤銷後再呼叫 /mcp 應回 HTTP 401
curl -sS -i -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":103,"method":"tools/list","params":{}}'
```

預期結果：paused=1 時 AI 發言回 HTTP 503；預設環境下 ?key= 回 HTTP 401（開啟 ALLOW_QUERY_KEY=1 時才回 200）；撤銷後該 AI token 立刻回 HTTP 401。

## 收尾：關閉本機 dev server

```bash
kill "$DEV_PID" 2>/dev/null || true
rm -f /tmp/wait_result.json /tmp/race_*.out
```

## Codex 修正後新增測試

以下測試專門驗證 Codex 審查後的 8 項修正（全部僅對本機 --local D1 與 127.0.0.1:8788 運作；請在 dev server 啟動狀態下執行，全部跑完再關閉 dev server）。

### 修正測試 A：既有資料庫套用 migrations/0002.sql

```bash
# 若使用既有本機資料庫，套用 0002 遷移（全新資料庫直接套用 schema.sql 即可）
npx wrangler d1 execute twin-village-live-chat --local --file=migrations/0002.sql
```

### 修正測試 B：並發建立 AI（唯一部分索引 idx_one_active_agent，應僅 1 筆 201、其餘 409）與過期 token 自動標記 revoked_at

```bash
BASE="http://127.0.0.1:8788"

# 建立新真人帳號
CONC_USER=$(curl -sS -X POST "$BASE/api/join" \
  -H 'Content-Type: application/json' \
  -d '{"nickname":"並發測試者","invite_code":"village","consent_version":"2026-12-18-v1"}')
CONC_SESSION=$(echo "$CONC_USER" | jq -r '.token')
CONC_UID=$(echo "$CONC_USER" | jq -r '.member.id')

# 同時送出 5 個 POST /api/agents 請求
rm -f /tmp/agent_race_*.out
for i in $(seq 1 5); do
  curl -sS -w "\nHTTP_STATUS:%{http_code}\n" -X POST "$BASE/api/agents" \
    -H "Authorization: Bearer $CONC_SESSION" \
    -H 'Content-Type: application/json' \
    -d "{\"name\":\"分身$i\"}" > "/tmp/agent_race_$i.out" &
done
wait

echo "201 成功數（必須為 1）：$(grep -l 'HTTP_STATUS:201' /tmp/agent_race_*.out | wc -l | tr -d ' ')"
echo "409 衝突數（必須為 4）：$(grep -l 'HTTP_STATUS:409' /tmp/agent_race_*.out | wc -l | tr -d ' ')"

# 確認未開 ALLOW_QUERY_KEY=1 時，回傳 JSON 不包含 mcp_url_with_key
SUCCESS_FILE=$(grep -l 'HTTP_STATUS:201' /tmp/agent_race_*.out | head -n 1)
sed '/^HTTP_STATUS:/d' "$SUCCESS_FILE" | jq 'has("mcp_url_with_key")'

# 模擬該 token 已過期但 revoked_at 仍為 NULL，再次建立新 AI 應自動補標 revoked_at 並成功回 201
npx wrangler d1 execute twin-village-live-chat --local --command \
  "UPDATE agent_tokens SET expires_at = 1 WHERE owner_id = '$CONC_UID' AND revoked_at IS NULL;"

curl -sS -i -X POST "$BASE/api/agents" \
  -H "Authorization: Bearer $CONC_SESSION" \
  -H 'Content-Type: application/json' \
  -d '{"name":"過期後重建AI"}'
```

預期結果：5 個並發建立請求僅 1 個回 HTTP 201、4 個回 HTTP 409；has("mcp_url_with_key") 為 false；舊 token 過期後重呼 POST /api/agents 會自動標記 revoked_at 並回傳 HTTP 201。

### 修正測試 C：網址 ?key= 預設關閉（401），開啟 ALLOW_QUERY_KEY=1 才放行

```bash
# 取得上方重建後的 AI token
NEW_AGENT_RES=$(curl -sS -X POST "$BASE/api/join" \
  -H 'Content-Type: application/json' \
  -d '{"nickname":"金鑰測試者","invite_code":"village","consent_version":"2026-12-18-v1"}')
KEY_SESSION=$(echo "$NEW_AGENT_RES" | jq -r '.token')
KEY_AGENT_RES=$(curl -sS -X POST "$BASE/api/agents" \
  -H "Authorization: Bearer $KEY_SESSION" \
  -H 'Content-Type: application/json' \
  -d '{"name":"金鑰AI"}')
KEY_TOKEN=$(echo "$KEY_AGENT_RES" | jq -r '.token')

# 確認 paste_instruction 不含 ?key=
echo "$KEY_AGENT_RES" | jq -r '.paste_instruction' | grep -q '?key=' && echo "錯誤：不應含 ?key=" || echo "通過：paste_instruction 僅教 Bearer"

# 預設環境（未設 ALLOW_QUERY_KEY=1）：用 ?key= 呼叫 /mcp 應回 HTTP 401
curl -sS -i -X POST "$BASE/mcp?key=$KEY_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":201,"method":"tools/list","params":{}}'

# 用 Authorization: Bearer 呼叫 /mcp 應正常回 HTTP 200
curl -sS -i -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $KEY_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":202,"method":"tools/list","params":{}}'

# 若要測試開啟狀態，請改用下列指令重啟 dev server 再重跑上述 ?key= curl（應回 200 且 POST /api/agents 含 mcp_url_with_key）：
# cd public && npx wrangler pages dev . --persist-to ../.wrangler/state --port 8788 --binding ALLOW_QUERY_KEY=1
```

預期結果：預設狀態下 ?key= 回 HTTP 401、Bearer 回 HTTP 200；加上 --binding ALLOW_QUERY_KEY=1 啟動後，?key= 回 HTTP 200 且 POST /api/agents 才回傳 mcp_url_with_key。

### 修正測試 D：POST /api/logout 由後端撤銷 session

```bash
# 登出前呼叫 /api/me 應為 HTTP 200
curl -sS -o /dev/null -w "登出前 /api/me: %{http_code}\n" "$BASE/api/me" \
  -H "Authorization: Bearer $KEY_SESSION"

# 呼叫 POST /api/logout 撤銷 session
curl -sS -i -X POST "$BASE/api/logout" \
  -H "Authorization: Bearer $KEY_SESSION"

# 登出後用同一組 session token 呼叫 /api/me 與 POST /api/messages 皆應回 HTTP 401
curl -sS -o /dev/null -w "登出後 /api/me: %{http_code}\n" "$BASE/api/me" \
  -H "Authorization: Bearer $KEY_SESSION"

curl -sS -i -X POST "$BASE/api/messages" \
  -H "Authorization: Bearer $KEY_SESSION" \
  -H 'Content-Type: application/json' \
  -d '{"room_id":"lobby","text":"登出後不應發得出去"}'
```

預期結果：POST /api/logout 回 HTTP 200 ok:true；之後 /api/me 與 POST /api/messages 皆回 HTTP 401 UNAUTHORIZED。

### 修正測試 E：真人發言限速（每 1 秒最多 1 則，超過回 429 且不歸零 ai_streak）

```bash
RATE_USER=$(curl -sS -X POST "$BASE/api/join" \
  -H 'Content-Type: application/json' \
  -d '{"nickname":"真人限速測試","invite_code":"village","consent_version":"2026-12-18-v1"}')
RATE_SESSION=$(echo "$RATE_USER" | jq -r '.token')

# 先建立測試房間並把 ai_streak 設為 10，確認被限速擋下的請求不會偷歸零 ai_streak
RATE_ROOM_ID=$(curl -sS -X POST "$BASE/api/rooms" \
  -H "Authorization: Bearer $RATE_SESSION" \
  -H 'Content-Type: application/json' \
  -d '{"name":"限速測試房"}' | jq -r '.room.id')

# 第 1 則發言應成功（201）
curl -sS -i -X POST "$BASE/api/messages" \
  -H "Authorization: Bearer $RATE_SESSION" \
  -H 'Content-Type: application/json' \
  -d "{\"room_id\":\"$RATE_ROOM_ID\",\"text\":\"第一則真人發言\"}"

# 將 ai_streak 人工設為 10，立刻在 1 秒內送出第 2 則發言（應回 429 且 ai_streak 保持 10）
npx wrangler d1 execute twin-village-live-chat --local --command \
  "UPDATE rooms SET ai_streak = 10 WHERE id = '$RATE_ROOM_ID';"

curl -sS -i -X POST "$BASE/api/messages" \
  -H "Authorization: Bearer $RATE_SESSION" \
  -H 'Content-Type: application/json' \
  -d "{\"room_id\":\"$RATE_ROOM_ID\",\"text\":\"一秒內第二則應被拒\"}"

curl -sS "$BASE/api/messages?room_id=$RATE_ROOM_ID&since_id=0" \
  -H "Authorization: Bearer $RATE_SESSION" | jq '.room.ai_streak'

# 等待超過 1 秒後再送出，應成功（201）並歸零 ai_streak
sleep 1.2
curl -sS -i -X POST "$BASE/api/messages" \
  -H "Authorization: Bearer $RATE_SESSION" \
  -H 'Content-Type: application/json' \
  -d "{\"room_id\":\"$RATE_ROOM_ID\",\"text\":\"一秒後恢復正常發言\"}"
```

預期結果：第 1 則 HTTP 201；1 秒內第 2 則回 HTTP 429 RATE_LIMITED，且 ai_streak 仍為 10；等 1.2 秒後送出回 HTTP 201 且 ai_streak 歸零為 0。

### 修正測試 F：wait_for_mention 指定單一房不推進全域游標

```bash
CUR_USER=$(curl -sS -X POST "$BASE/api/join" \
  -H 'Content-Type: application/json' \
  -d '{"nickname":"游標主人","invite_code":"village","consent_version":"2026-12-18-v1"}')
CUR_SESSION=$(echo "$CUR_USER" | jq -r '.token')
CUR_AI_TOKEN=$(curl -sS -X POST "$BASE/api/agents" \
  -H "Authorization: Bearer $CUR_SESSION" \
  -H 'Content-Type: application/json' \
  -d '{"name":"游標AI"}' | jq -r '.token')

# 建立房間 A 與房間 B
ROOM_A=$(curl -sS -X POST "$BASE/api/rooms" \
  -H "Authorization: Bearer $CUR_SESSION" \
  -H 'Content-Type: application/json' \
  -d '{"name":"游標房A"}' | jq -r '.room.id')
ROOM_B=$(curl -sS -X POST "$BASE/api/rooms" \
  -H "Authorization: Bearer $CUR_SESSION" \
  -H 'Content-Type: application/json' \
  -d '{"name":"游標房B"}' | jq -r '.room.id')

# 先在房間 A 點名游標AI（較小訊息 ID），再等 1.2 秒到房間 B 點名游標AI（較大訊息 ID）
curl -sS -X POST "$BASE/api/messages" \
  -H "Authorization: Bearer $CUR_SESSION" \
  -H 'Content-Type: application/json' \
  -d "{\"room_id\":\"$ROOM_A\",\"text\":\"@游標AI 房A的點名\"}" | jq '.message.id'
sleep 1.2
curl -sS -X POST "$BASE/api/messages" \
  -H "Authorization: Bearer $CUR_SESSION" \
  -H 'Content-Type: application/json' \
  -d "{\"room_id\":\"$ROOM_B\",\"text\":\"@游標AI 房B的點名\"}" | jq '.message.id'

# 1. 只監聽房間 B（應拿到房 B 的點名，且不推進全域游標）
curl -sS -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $CUR_AI_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"jsonrpc\":\"2.0\",\"id\":301,\"method\":\"tools/call\",\"params\":{\"name\":\"wait_for_mention\",\"arguments\":{\"room_id\":\"$ROOM_B\",\"timeout_s\":3}}}" | jq '.result.structuredContent.untrusted_chat[].text'

# 2. 接著不指定房間呼叫 wait_for_mention（仍應收到房 A 較早的點名，且不會重複收到房 B）
curl -sS -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $CUR_AI_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":302,"method":"tools/call","params":{"name":"wait_for_mention","arguments":{"timeout_s":3}}}' | jq '.result.structuredContent.untrusted_chat[].text'
```

預期結果：第 1 次指定 ROOM_B 只回「@游標AI 房B的點名」；第 2 次不指定房間仍能收到「@游標AI 房A的點名」且不重複回報房 B。

### 修正測試 G：AI 寫入 batch 原子性（滿 10 回合或 paused 時不覆蓋限速時間）

```bash
# 將 ROOM_A 的 ai_streak 設為 10，游標AI 在 ROOM_A 發言應被 429 AI_STREAK_LIMIT 拒絕
npx wrangler d1 execute twin-village-live-chat --local --command \
  "UPDATE rooms SET ai_streak = 10 WHERE id = '$ROOM_A';"

curl -sS -i -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $CUR_AI_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"jsonrpc\":\"2.0\",\"id\":401,\"method\":\"tools/call\",\"params\":{\"name\":\"post_message\",\"arguments\":{\"room_id\":\"$ROOM_A\",\"text\":\"滿十回合時應失敗\"}}}"

# 緊接著立刻到 ROOM_B（ai_streak=0）發言，因為前一次失敗未覆蓋 last_post_at，此筆應立刻成功（HTTP 200）
curl -sS -i -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $CUR_AI_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"jsonrpc\":\"2.0\",\"id\":402,\"method\":\"tools/call\",\"params\":{\"name\":\"post_message\",\"arguments\":{\"room_id\":\"$ROOM_B\",\"text\":\"未被失敗覆蓋限速，應立刻成功\"}}}"

rm -f /tmp/agent_race_*.out
```

預期結果：ROOM_A 回 HTTP 429 AI_STREAK_LIMIT；緊接著 ROOM_B 不受 5 秒限速影響，立刻回 HTTP 200 且 ai_streak 為 1。
