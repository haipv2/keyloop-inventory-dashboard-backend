#!/usr/bin/env bash
# End-to-end smoke test / client stub for the API (stands in for the React SPA).
# Walks the manager journey with cURL and asserts status codes:
#   login → KPIs → filter aging stock → attention queue → log action → idempotent retry → history → RBAC → tenancy.
#
#   ./examples/smoke.sh                 # against http://localhost:3000
#   BASE_URL=https://staging.example ./examples/smoke.sh
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:3000}"
API="$BASE_URL/api/v1"
PASS=0

json() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s);const r=new Function("d","return "+process.argv[1])(v);console.log(typeof r==="object"?JSON.stringify(r):r)})' "$1"; }
check() { # check <name> <expected-status> <actual-status>
  if [[ "$2" == "$3" ]]; then PASS=$((PASS + 1)); printf '  \033[32m✔\033[0m %s (%s)\n' "$1" "$3"
  else printf '  \033[31m✘\033[0m %s: expected %s, got %s\n' "$1" "$2" "$3"; exit 1; fi
}
req() { # req <method> <path> [token] [body] [extra curl args...] → prints body to $OUT, returns status
  local method=$1 path=$2 token=${3:-} body=${4:-}; shift 4 || shift $#
  local args=(-s -o "$OUT" -w '%{http_code}' -X "$method" "$API$path" -H 'content-type: application/json')
  [[ -n "$token" ]] && args+=(-H "authorization: Bearer $token")
  [[ -n "$body" ]] && args+=(-d "$body")
  curl "${args[@]}" "$@"
}
OUT=$(mktemp); trap 'rm -f "$OUT"' EXIT
uuid() { node -e 'console.log(crypto.randomUUID())'; }

echo "Smoke test against $API"

code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE_URL/readyz"); check "readiness" 200 "$code"

code=$(req POST /auth/dev-login "" '{"email":"manager.ldn@example.com"}'); check "manager login" 200 "$code"
MANAGER=$(json 'd.accessToken' < "$OUT")
code=$(req POST /auth/dev-login "" '{"email":"viewer.ldn@example.com"}'); check "viewer login" 200 "$code"
VIEWER=$(json 'd.accessToken' < "$OUT")
code=$(req POST /auth/dev-login "" '{"email":"manager.man@example.com"}'); check "other-dealership login" 200 "$code"
OTHER=$(json 'd.accessToken' < "$OUT")

code=$(req GET /inventory/summary "$MANAGER"); check "KPI summary" 200 "$code"
echo "     $(json '`${d.totalVehicles} vehicles, ${d.agingVehicles} aging (${d.agingPercentage}%), ${d.agingWithoutAction} without a plan, aging holding cost ${d.holdingCost.agingTotal} ${d.holdingCost.currency}`' < "$OUT")"

code=$(req GET "/vehicles?aging=true&sort=daysInStock:desc&pageSize=5" "$MANAGER"); check "aging stock list" 200 "$code"
VEHICLE=$(json 'd.data[0].id' < "$OUT")
echo "     oldest: $(json '`${d.data[0].stockNumber} ${d.data[0].make} ${d.data[0].model}, ${d.data[0].daysInStock} days, ${d.data[0].riskTier}`' < "$OUT")"

code=$(req GET "/vehicles?make=Ford&minAgeDays=30&maxAgeDays=120&pageSize=3" "$MANAGER"); check "filter make + age range" 200 "$code"
code=$(req GET /vehicles/facets "$MANAGER"); check "filter facets" 200 "$code"

code=$(req GET "/insights/attention?limit=5" "$MANAGER"); check "attention queue" 200 "$code"
echo "     top: $(json 'd.data.map(v=>`${v.stockNumber}[${v.priorityScore}] → ${v.recommendation ? v.recommendation.actionType : "-"}`).join(", ")' < "$OUT")"

KEY=$(uuid)
BODY='{"actionType":"PRICE_REDUCTION_PLANNED","note":"Reduce by £750 this weekend"}'
code=$(req POST "/vehicles/$VEHICLE/actions" "$MANAGER" "$BODY" -H "idempotency-key: $KEY"); check "log action" 201 "$code"
ACTION=$(json 'd.id' < "$OUT")
code=$(req POST "/vehicles/$VEHICLE/actions" "$MANAGER" "$BODY" -H "idempotency-key: $KEY"); check "retry same Idempotency-Key" 201 "$code"
check "retry returned the original action id" "$ACTION" "$(json 'd.id' < "$OUT")"

code=$(req GET "/vehicles/$VEHICLE/actions" "$MANAGER"); check "action history" 200 "$code"
code=$(req GET "/vehicles/$VEHICLE" "$MANAGER"); check "vehicle detail" 200 "$code"
check "latest action is the vehicle's current status" "$ACTION" "$(json 'd.latestAction.id' < "$OUT")"

code=$(req POST "/vehicles/$VEHICLE/actions" "$VIEWER" '{"actionType":"HOLD"}' -H "idempotency-key: $(uuid)"); check "viewer cannot log actions" 403 "$code"
code=$(req GET "/vehicles/$VEHICLE" "$OTHER"); check "other dealership cannot see vehicle" 404 "$code"
code=$(req GET "/vehicles?sort=bogus" "$MANAGER"); check "invalid query rejected" 400 "$code"
code=$(req GET "/vehicles" ""); check "unauthenticated rejected" 401 "$code"
code=$(req GET /insights/action-effectiveness "$MANAGER"); check "action effectiveness" 200 "$code"

echo "All $PASS checks passed."
