# The Intelligent Inventory Dashboard — Backend Service

> **Bản dịch tiếng Việt để đọc lại.** Bản gốc (bản nộp chính thức) là [../../README.md](../../README.md).
> Lệnh, tên file, endpoint và thuật ngữ kỹ thuật được giữ nguyên tiếng Anh.

Một REST API cho phép quản lý đại lý (dealership manager) xem kho xe gần thời gian thực, đánh dấu **xe tồn lâu
(aging stock)** (> 90 ngày), ghi lại các **hành động** đã thực hiện với chúng, và cho họ biết **cái gì cần chú ý
và nên làm gì tiếp theo**.

Đây là **Part 2** của assignment. Tôi chọn xây dựng **backend** (Node.js 22 · TypeScript · Fastify 5 ·
PostgreSQL 16 · Prisma 6). Phía client được giả lập bằng một **hợp đồng OpenAPI 3.1**, một **bộ smoke-test bằng
cURL** và một **bộ request `.http`**. Kiến trúc phía sau nằm ở
[docs/SYSTEM_DESIGN.md](../SYSTEM_DESIGN.md) (Part 1; bản tiếng Việt: [SYSTEM_DESIGN.vi.md](SYSTEM_DESIGN.vi.md)).

| Yêu cầu | Được hiện thực bằng |
| --- | --- |
| **R1** Hiển thị tồn kho: danh sách có thể lọc | `GET /api/v1/vehicles`: lọc theo make, model, khoảng tuổi, chỉ-aging, status và tìm theo VIN/số stock. Sắp xếp theo các trường trong whitelist, phân trang offset kèm tổng số. `GET /vehicles/facets` cung cấp dữ liệu cho dropdown bộ lọc. |
| **R2** Aging stock (> 90 ngày) | `daysInStock` được **database suy ra** từ `stocked_at` và "hôm nay" theo giờ địa phương của đại lý (không lưu gì, nên không bao giờ cũ). Mỗi xe có cờ `isAging`. `?aging=true` lọc ra aging stock. `GET /inventory/summary` trả về KPI: số aging, %, tuổi trung bình, nhóm tuổi, chi phí lưu kho và độ tươi dữ liệu. |
| **R3** Ghi và lưu một hành động | `POST /vehicles/:id/actions` ghi vào lịch sử append-only (được thực thi bằng DB trigger) và cập nhật con trỏ latest-action trong cùng transaction dưới row lock. Cần `Idempotency-Key`, chỉ MANAGER được dùng, và giới hạn theo tenant. `GET /vehicles/:id/actions` trả về timeline. |
| **"Intelligent"** (thiết kế §4) | Cấp độ rủi ro với cảnh báo sớm dựa trên model benchmark, chi phí lưu kho, hàng đợi chú ý theo ưu tiên (`GET /insights/attention`), hành động gợi ý có giải thích (bộ luật có phiên bản RULE-1…4), và hiệu quả hành động (`GET /insights/action-effectiveness`). |

---

## 1. Khởi động nhanh (Docker — một lệnh)

Yêu cầu: **Docker** với Compose v2. Cổng sử dụng: `3000` (API) và `5440` (Postgres).

```bash
docker compose up -d --build        # postgres → migrate + seed (one-shot) → api
./backend/examples/smoke.sh         # 20 kiểm tra end-to-end trên API đang chạy (cần Node để parse JSON)
```

- API: <http://localhost:3000/api/v1>
- Tài liệu API tương tác (Swagger UI): <http://localhost:3000/docs>
- Health: `/healthz`, `/readyz` · Metric Prometheus: `/metrics`

Seed tạo ra một tập đoàn đại lý **hư cấu** ("Northgate Motor Group": London `LDN`, Manchester `MAN`, Leeds
`LDS`). Gồm khoảng 180 xe đang tồn mỗi rooftop trải đều mọi cấp độ rủi ro, 12 tháng lịch sử bán hàng (dùng cho
benchmark), và lịch sử hành động. Mọi ngày tháng đều tương đối so với hôm nay. Tài khoản dev:

| Email | Vai trò |
| --- | --- |
| `manager.ldn@example.com` / `manager.man@example.com` / `manager.lds@example.com` | MANAGER (xem + ghi hành động) |
| `viewer.ldn@example.com` | VIEWER (chỉ đọc) |

Tùy chọn bổ sung:

```bash
# Observability: Jaeger (trace, http://localhost:16686) + Prometheus (http://localhost:9090) kèm alert rule
OTEL_EXPORTER_OTLP_ENDPOINT=http://jaeger:4318 docker compose --profile observability up -d

# Job import DMS: feed một phần có 2 dòng cố tình không hợp lệ → 4 dòng upsert, 2 bị từ chối (exit code 2)
docker compose --profile jobs run --rm importer --dealership LDN --file data/sample-feed-ldn.csv --partial
# Cùng file đó dưới dạng snapshot *đầy đủ* → mass-removal guard hủy và không áp dụng gì (exit code 1)
docker compose --profile jobs run --rm importer --dealership LDN --file data/sample-feed-ldn.csv

# Job benchmark hằng đêm (median / p75 số ngày để bán theo make/model, theo đại lý và toàn tập đoàn)
docker compose --profile jobs run --rm benchmarks

docker compose down            # dừng (dữ liệu giữ trong ./db-data)
rm -rf db-data                 # xóa database
```

> "Data as of" chuyển sang cũ (`dataIsStale: true`) sau 60 phút kể từ lần đồng bộ DMS gần nhất. Đây là chủ ý:
> trong một buổi demo kéo dài, chạy importer để làm mới.

## 2. Phát triển local (không container hóa API)

Yêu cầu: **Node.js 22** và **npm**. Docker chỉ dùng cho Postgres và integration test.

```bash
docker compose up -d db migrate         # database ở localhost:5440, đã migrate + seed
cd backend
npm ci
cp .env.example .env                    # mặc định trỏ tới localhost:5440
npx prisma generate
npm run dev                             # http://localhost:3000, tự reload khi đổi code (pipe qua `npx pino-pretty` để log dễ đọc)
```

| Script | Mục đích |
| --- | --- |
| `npm run dev` | Chạy API với live reload (`tsx watch`) |
| `npm run build` / `npm start` | Compile ra `dist/` và chạy (OpenTelemetry được preload qua `--import`) |
| `npm run typecheck` | `tsc --noEmit` (strict, `noUncheckedIndexedAccess`) |
| `npm test` | Tất cả test (unit + integration) |
| `npm run test:unit` / `npm run test:integration` | Một bộ test |
| `npm run test:coverage` | Test + báo cáo coverage V8 (`coverage/index.html`) |
| `npm run db:migrate` | Áp dụng migration (`prisma migrate deploy`) |
| `npm run db:seed` / `npm run db:reset` | Seed dữ liệu demo (bỏ qua nếu đã có dữ liệu) / xóa và seed lại |
| `npm run import -- --dealership LDN --file data/sample-feed-ldn.csv --partial` | Chạy import DMS |
| `npm run benchmarks` | Tính lại model benchmark |
| `npm run openapi` | Sinh lại [docs/openapi.json](../openapi.json) từ route schema |

## 3. Kiểm thử

```bash
cd backend
npm test                 # 111 test: unit (~1 s) + integration (~30 s, gồm cả thời gian khởi động container)
npm run test:coverage    # ≈ 92 % dòng / 86 % nhánh
```

- **Unit test** ([backend/test/unit](../../backend/test/unit)) bao phủ logic nghiệp vụ thuần với clock cố định và
  dữ liệu cố định: luật aging bao gồm biên ngày 90/91, múi giờ quanh nửa đêm và DST, cấp độ rủi ro và cảnh báo
  sớm, fallback benchmark, phép tính chi phí lưu kho, chấm điểm ưu tiên, mọi luật gợi ý và thứ tự của chúng,
  hiệu quả hành động, validate dòng import và validate cấu hình.
- **Integration test** ([backend/test/integration](../../backend/test/integration)) chạy app thật qua
  `fastify.inject` trên một **PostgreSQL 16 thật** do **Testcontainers** khởi động và migrate bằng migration
  thật. Không mock, nên SQL aging, index, constraint và trigger là những gì thực sự được kiểm chứng. Chúng bao
  phủ:
  - lọc, sắp xếp và phân trang
  - aging do DB tính thay đổi theo clock
  - múi giờ của đại lý
  - số liệu KPI
  - **cô lập tenant** (đọc và ghi)
  - RBAC
  - retry idempotent và double-submit đồng thời
  - nhiều writer đồng thời (con trỏ latest vẫn đúng)
  - trigger append-only
  - hàng đợi chú ý, hiệu quả hành động và benchmark
  - mọi cơ chế bảo vệ của import (dòng bị từ chối, mass-removal guard, feed rỗng, partial vs complete)
  - health, metric, request ID và tài liệu OpenAPI

  Docker phải đang chạy. Để dùng một database có sẵn **rỗng, dùng một lần** thay thế:
  `TEST_DATABASE_URL=postgresql://… npm run test:integration`.
- **Smoke test end-to-end**: [backend/examples/smoke.sh](../../backend/examples/smoke.sh) điều khiển API đã deploy
  qua HTTP bằng cURL, theo hành trình của manager. `BASE_URL=… ./backend/examples/smoke.sh` để nhắm tới bất kỳ
  môi trường nào.
- **CI**: [.github/workflows/backend.yml](../../.github/workflows/backend.yml) chạy typecheck, test kèm coverage,
  build, và build Docker image trên mỗi PR.

## 4. API

Hợp đồng đầy đủ là [docs/openapi.json](../openapi.json), được sinh từ chính các Zod schema dùng để validate
request và serialise response, nên tài liệu không thể lệch khỏi code. Xem tại `/docs`. Để có các request từng
bước, xem [backend/examples/requests.http](../../backend/examples/requests.http) (VS Code REST Client /
JetBrains).

| Method & path | Mục đích |
| --- | --- |
| `POST /api/v1/auth/dev-login` `{ email }` | **Chỉ dùng cho dev.** Cấp JWT cho một user đã seed. Thay thế cho SSO/OIDC (A4) và không thể bật ở production. |
| `GET /api/v1/vehicles?make=&model=&minAgeDays=&maxAgeDays=&aging=&status=&q=&sort=daysInStock:desc&page=&pageSize=` | Danh sách tồn kho (R1, R2). Mỗi xe kèm các trường insight. |
| `GET /api/v1/vehicles/facets` | Make → model kèm số lượng |
| `GET /api/v1/vehicles/:id` | Chi tiết: hành động mới nhất, cấp độ rủi ro, chi phí lưu kho, benchmark, gợi ý |
| `GET /api/v1/vehicles/:id/actions` | Lịch sử hành động, mới nhất trước (R3) |
| `POST /api/v1/vehicles/:id/actions` + header `Idempotency-Key` | Ghi một hành động (R3) → `201`. Retry với cùng key trả về hành động gốc (`Idempotent-Replayed: true`). |
| `GET /api/v1/inventory/summary` | Header KPI |
| `GET /api/v1/insights/attention?limit=20` | Hàng đợi "Needs attention" |
| `GET /api/v1/insights/action-effectiveness` | Kết quả theo loại hành động và theo luật gợi ý |
| `POST /api/v1/telemetry/client-events` | Lỗi SPA và web-vitals (§7.4) |

```bash
API=http://localhost:3000/api/v1
TOKEN=$(curl -s -X POST $API/auth/dev-login -H 'content-type: application/json' \
  -d '{"email":"manager.ldn@example.com"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).accessToken')

curl -s "$API/inventory/summary" -H "authorization: Bearer $TOKEN"
curl -s "$API/vehicles?aging=true&make=Ford&sort=daysInStock:desc&pageSize=10" -H "authorization: Bearer $TOKEN"
curl -s "$API/insights/attention?limit=5" -H "authorization: Bearer $TOKEN"

curl -s -X POST "$API/vehicles/<vehicle-id>/actions" -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -H "idempotency-key: $(uuidgen)" \
  -d '{"actionType":"PRICE_REDUCTION_PLANNED","note":"Reduce by £750","source":"SUGGESTED","ruleId":"RULE-3"}'
```

Một xe ví dụ trong danh sách (đã rút gọn):

```json
{
  "stockNumber": "LDN00484", "make": "Volkswagen", "model": "Golf", "listPrice": 21350,
  "stockedAt": "2026-05-13", "daysInStock": 197, "isAging": true, "ageBucket": "90+",
  "latestAction": null, "riskTier": "CRITICAL", "priorityScore": 81,
  "holdingCost": { "daily": 12.8, "total": 2522, "currency": "GBP" },
  "reasons": [
    { "code": "AGING_NO_PLAN", "label": "Aging, no plan" },
    { "code": "SLOWER_THAN_MODEL", "label": "5.8× this model's usual time to sell" }
  ],
  "recommendation": {
    "actionType": "TRANSFER_TO_BRANCH", "ruleId": "RULE-2", "rulesetVersion": "2026.11.1",
    "reasons": ["Sells in 21 days at Northgate Motors Leeds vs 34 days here", "197 days in stock"]
  },
  "benchmark": { "scope": "DEALERSHIP", "medianDaysToSell": 34, "p75DaysToSell": 38, "sampleSize": 27 }
}
```

Mọi lỗi dùng chung một envelope, và `requestId` cũng được trả về trong header `X-Request-Id`:
`{ "error": { "code": "VALIDATION_ERROR", "message": "…", "details": [...], "requestId": "…" } }`.
Mã trạng thái: `400` lỗi validate · `401` không có/sai token · `403` VIEWER cố ghi · `404` không tìm thấy **hoặc
xe của đại lý khác** · `409` xe đã bán / Idempotency-Key bị dùng lại cho request khác · `429` bị rate limit.

## 5. Cấu trúc dự án

```text
backend/
  prisma/schema.prisma, migrations/   mô hình dữ liệu + SQL migration (gồm trigger append-only, CHECK, partial unique)
  src/
    config/insights.ts                ngưỡng & trọng số insights (tier, mốc RULE-1…4, trọng số ưu tiên)
    repositories/                     toàn bộ SQL; mọi truy vấn lọc theo dealership_id (cô lập tenant nằm ở đây)
    services/agingService.ts          AgingService — nơi DUY NHẤT sở hữu luật aging (thuần, clock inject được)
    services/insightsRules.ts         bộ luật insights — tier, chi phí lưu kho, ưu tiên, RULE-1…4, hiệu quả (thuần)
    services/                         Inventory / Insights / Action service (điều phối, transaction, span)
    routes/v1.ts, schemas/api.ts      tầng HTTP + hợp đồng Zod (validate, serialise, OpenAPI)
    plugins/                          auth & tenancy guard, error envelope, metric request + làm giàu trace
    observability/                    danh mục Prometheus, bộ làm mới business gauge
    jobs/                             DMS importer (có cơ chế bảo vệ), benchmark job
    cli/                              entrypoint cho import / benchmarks / seed / openapi
    app.ts, server.ts, tracing.ts     composition root, vòng đời process, khởi tạo OpenTelemetry
  test/unit, test/integration         bộ test Vitest (Testcontainers Postgres cho integration)
  examples/smoke.sh, requests.http    giả lập client / bộ test harness
docker-compose.yml, ops/              stack local, cấu hình scrape Prometheus + alert rule
docs/SYSTEM_DESIGN.md, openapi.json   thiết kế Part 1, hợp đồng API được sinh tự động
```

## 6. Xây dựng cho tương lai

#### Khả năng mở rộng (Scalability)

- API là stateless (JWT, không session), nên scale ngang sau load balancer. Kích thước connection pool được đặt
  qua `connection_limit` trong `DATABASE_URL`.
- Lộ trình scale ở thiết kế §9.3: read replica → cache summary → phân trang keyset → partition theo đại lý. Mỗi
  bước được kích hoạt bởi một metric, và không bước nào thay đổi API.

#### Hiệu năng

- Truy vấn khớp với các composite index: `(dealership_id, status, stocked_at)` bao phủ danh sách, lọc aging và
  sắp xếp theo tuổi; `(dealership_id, make, model)` bao phủ facet.
- Bộ lọc tuổi là điều kiện khoảng trên `stocked_at`, không bao giờ là một hàm áp lên cột.
- Một trang danh sách tốn số truy vấn cố định: page, count, benchmark và action facts. Không có N+1.
- Hàng đợi chú ý được lọc trước bằng SQL chỉ còn các xe có khả năng đủ điều kiện.
- Đo ở local: danh sách p50 ≈ 10 ms trên dữ liệu seed.

#### Độ tin cậy

- Ghi idempotent (`Idempotency-Key` cộng unique index) cũng xử lý được double-submit đồng thời.
- Row lock tuần tự hóa các writer trên mỗi xe. Timestamp của hành động được lấy *sau khi* đã giữ lock, nên con
  trỏ latest luôn là dòng mới nhất.
- Luật append-only được chính database thực thi (một trigger), không chỉ bằng code.
- Bảo vệ khi import: transaction theo từng đại lý, từ chối theo từng dòng, mass-removal guard, và báo cáo độ cũ
  trung thực.
- Graceful shutdown chờ các request đang xử lý xong. Readiness kiểm tra DB và migration đã được áp dụng.
- Cấu hình được validate khi khởi động, và dev login bị từ chối khi `NODE_ENV=production`.

#### Khả năng bảo trì

- Modular monolith phân tầng. Luật nghiệp vụ là hàm thuần không có I/O, unit-test với clock cố định.
- Một Zod schema cho mỗi hợp đồng điều khiển cả validate, serialise và OpenAPI.
- TypeScript strict.
- Bộ luật có phiên bản (`rulesetVersion`), và mọi ngưỡng cùng trọng số nằm trong một object cấu hình.

#### Observability

- Log pino có cấu trúc mang `requestId`, `traceId`/`spanId`, `dealershipId` và `userId` (giả danh, không bao giờ
  là email). Header authorization và email được che. Truy vấn chậm (> 200 ms) được log ở mức `warn`.
- Metric RED của Prometheus theo route template, histogram truy vấn DB, và business gauge: xe aging, xe aging
  chưa có kế hoạch, thời điểm import gần nhất, gợi ý được hiển thị so với được chấp nhận theo luật. Gauge được
  làm mới theo timer, không bao giờ khi scrape.
- Trace OpenTelemetry bao phủ HTTP → service span → Prisma/SQL (đã kiểm chứng trên Jaeger).
- Alert rule Prometheus cho đốt error budget, latency p95, import DMS bị cũ và aging stock chưa có kế hoạch.

### Khác biệt so với tài liệu thiết kế, và những gì chưa xây dựng

- **Frontend** (React SPA) không được xây dựng, theo đúng assignment. Nó được giả lập bằng hợp đồng OpenAPI, bộ
  smoke harness và bộ `.http`. API đã có những gì SPA cần (facet, summary, `telemetry/client-events`).
- **SSO / OIDC** được giả lập bằng `POST /auth/dev-login`, ký token cho các user đã seed. Thay bằng một OIDC
  provider chỉ thay đổi phần xác thực token trong `plugins/auth.ts`.
- **Observability stack**: compose đi kèm Jaeger và Prometheus. Grafana, Loki và OTel Collector ở §2.2 được bỏ
  qua để demo nhẹ. Log là JSON trên stdout, sẵn sàng cho bất kỳ shipper nào, và trace dùng OTLP, nên trỏ tới một
  Collector hoặc SaaS chỉ là thay đổi cấu hình.
- **Lập lịch**: importer và benchmark job ở đây là container chạy theo yêu cầu. Ở production chúng sẽ là cron
  hoặc scheduler.
- **Bổ sung ngoài thiết kế**:
  - cơ chế "plan in progress": không đưa gợi ý mới khi một hành động được ghi chưa tới 14 ngày vẫn đang có hiệu
    lực, tránh việc hệ thống liên tục nhắc một manager vừa mới hành động
  - phần phân tích kết quả `byRule` trong hiệu quả hành động
  - cột `dealerships.code` và `currency`
  - `app_users.display_name`
  - các endpoint health ở root thay vì dưới `/api/v1`
- **Chưa hiện thực**: intelligence Phase 2 (I6 dự đoán ML, I7 bản tóm tắt LLM), ghi đè ngưỡng theo từng đại lý
  (hiện tại ngưỡng là cấu hình toàn cục), và SSE push (polling là MVP theo §5.4).

---

## 7. Câu chuyện hợp tác với AI

Tôi xây dựng service này với **Claude Code** (một trợ lý lập trình dạng agent làm việc trực tiếp trong
repository). Tôi dùng nó như một người hiện thực nhanh mà tôi chỉ đạo và kiểm tra, không phải như một nhà tiên
tri. Phần này mô tả cách tôi định hướng nó, cách tôi kiểm chứng và tinh chỉnh output của nó, và cách tôi đảm bảo
chất lượng cuối cùng.

### 7.1 Chiến lược: đưa cho AI một spec chính xác và một số quyết định cố định

- **Spec trước, code sau.** Part 1 tạo ra [docs/SYSTEM_DESIGN.md](../SYSTEM_DESIGN.md): yêu cầu ánh xạ tới
  endpoint, mô hình dữ liệu, sơ đồ sequence, luật gợi ý với ngưỡng chính xác, và danh mục observability. Prompt
  hiện thực đơn giản là "đọc tài liệu thiết kế, rồi hiện thực Part 2". Vì thiết kế đã giải quyết mọi câu hỏi
  quan trọng (tuổi từ `stocked_at`, hành động append-only, tenancy từ token, idempotency, bảo vệ import), việc
  của AI là chuyển đổi, không phải sáng tạo. Đó là chỗ nó đáng tin cậy nhất.
- **Ngữ cảnh repository.** `CLAUDE.md` và `.claude/PROJECT.md` / `.claude/.env` cho trợ lý biết đề bài và stack
  đã khai báo, nên lựa chọn của nó nằm trong React/Node/TypeScript và các quy ước của dự án.
- **Ràng buộc rõ ràng.**
  - Cố định ở các major ổn định, phổ biến: Prisma 6, TypeScript 5.9, Vitest 4. Các major mới nhất trên
    registry còn rất mới (Prisma 7/8-rc, TypeScript 7), và hiểu biết của trợ lý về API của chúng sẽ yếu hơn.
  - Không có hạ tầng mà quy mô không biện minh được: không Redis, không queue, không microservices.
  - Module domain thuần với clock được inject, để các luật lõi có thể test một cách xác định.
  - Raw SQL cho truy vấn aging và tổng hợp, để "hôm nay" là một tham số thay vì `current_date` của DB.

### 7.2 Kiểm chứng và tinh chỉnh output

Tôi không tin bất kỳ đoạn code sinh ra nào một cách mặc nhiên. Mỗi tầng được kiểm tra với thực tế trước khi đi
tiếp:

1. **Compiler là reviewer đầu tiên.** TypeScript strict với `noUncheckedIndexedAccess` bắt được lệch hợp đồng
   từ sớm. Ví dụ, nó phát hiện nhóm tuổi của summary bị khai báo kiểu `string` thay vì enum.
2. **Chạy hệ thống thật.**
   - Tôi chạy stack trong Docker và gọi thử mọi endpoint bằng cURL: luồng thành công, 400/401/403/404/409, một
     `Idempotency-Key` bị phát lại, và một key bị dùng lại với body khác.
   - Tôi chạy importer với một feed có các dòng cố tình sai, rồi chạy như một snapshot "đầy đủ" để xác nhận
     mass-removal guard hủy thao tác.
   - Tôi xem trace thật trên Jaeger và metric thật trên Prometheus thay vì giả định instrumentation hoạt động.
3. **Test trên database thật.** Integration test dùng Testcontainers Postgres và migration thật, vì logic rủi ro
   nhất (phép tính aging, xử lý múi giờ, locking, trigger append-only) nằm trong SQL, và mock sẽ che giấu chính
   những bug đó.
4. **Kiểm tra lại chính các test.** Tôi cố tình gây đột biến (mutation) để xác nhận bộ test bắt được lỗi hồi
   quy:
   - đổi luật aging từ `>` sang `>=` làm 4 test thất bại
   - bỏ bộ lọc `dealership_id` khỏi truy vấn chi tiết xe làm test cô lập tenant thất bại

   Cả hai đều đã được hoàn tác.
5. **Rà soát hành vi nghiệp vụ, không chỉ code.** Đọc output thật trên dữ liệu seed đã làm lộ ra những vấn đề
   mà chưa test nào hỏi tới. Mỗi vấn đề đã được sửa và được ghim lại bằng một test:
   - **Race condition trong luồng ghi hành động.** `created_at` mặc định lấy thời điểm *bắt đầu transaction*,
     trong khi các writer được tuần tự hóa bởi row lock. Một transaction bắt đầu trước nhưng lấy được lock sau
     sẽ trở thành hành động "mới nhất" trong khi mang timestamp *cũ hơn*. Cách sửa: lấy `clock_timestamp()` sau
     khi đã giữ lock. Được bao phủ bởi test concurrent-writers.
   - **Lỗ hổng sản phẩm trong các gợi ý.** Ngay sau khi manager ghi "Transfer to branch", cùng chiếc xe đó vẫn
     gợi ý "Transfer to branch". Tôi thêm luật "plan in progress" (không gợi ý mới trong 14 ngày sau một hành
     động) và test cho nó.
   - **Một false positive trong chính test harness của tôi.** Đoạn `[[ a == b ]] && check …` trong smoke script
     âm thầm pass khi giá trị không khớp dưới `set -e`. Nó đã được viết lại để so sánh giá trị một cách tường
     minh.
   - **Một mặc định về bảo mật.** `trustProxy: true` cho phép client giả mạo `X-Forwarded-For` và lách rate
     limiter khi không có proxy phía trước. Giờ nó là cấu hình opt-in.
   - **Các vấn đề nhỏ nhưng có thật:** cảnh báo deprecation của Fastify (chuyển sang `logController`), dòng log
     "request completed" thiếu `dealershipId` (reply logger chưa được bind lại), compose build cùng một image bốn
     lần, và một lỗi crash khi npm resolve peer dependency (khắc phục bằng `legacy-peer-deps`).

### 7.3 Đảm bảo chất lượng cuối cùng

- **Truy vết được:** mọi endpoint, luật và cơ chế bảo vệ đều trỏ về một mục trong thiết kế (comment trích dẫn số
  §). Các khác biệt được liệt kê rõ ở trên thay vì bị giấu đi.
- **Các cổng bắt buộc phải qua:** `npm run typecheck`, 111 unit và integration test (≈ 92 % line coverage, với
  các module luật nghiệp vụ gần 100 %), smoke test 20 bước trên bản build container, và các bước tương tự trên
  CI.
- **Con người chịu trách nhiệm:** tôi rà soát code sinh ra cho những thứ mà trợ lý AI hay làm sai một cách tinh
  vi:
  - giới hạn tenant trên *mọi* truy vấn, kể cả luồng ghi
  - SQL injection (mọi giá trị đều được tham số hóa, `ORDER BY` lấy từ whitelist, ký tự đại diện `LIKE` được
    escape)
  - lỗi lệch một (off-by-one) ở biên aging và ở múi giờ
  - ngữ nghĩa của transaction và locking
  - secret lọt vào log

  Bất cứ điều gì tôi không thể kiểm chứng đều đã bị loại bỏ hoặc ghi lại như một giới hạn đã biết.
