# Tài liệu Thiết kế Hệ thống — The Intelligent Inventory Dashboard

> **Bản dịch tiếng Việt để đọc lại.** Bản gốc (bản nộp chính thức) là [../SYSTEM_DESIGN.md](../SYSTEM_DESIGN.md).
> Thuật ngữ kỹ thuật, tên bảng/cột, tên endpoint và enum được giữ nguyên tiếng Anh để khớp với code.

| | |
| --- | --- |
| **Phiên bản** | 1.3 — bổ sung §4 Intelligence Layer (điều gì làm dashboard "thông minh") |
| **Ngày** | 2026-11-26 |
| **Phạm vi** | Part 1 — System Design |
| **Trạng thái** | Đề xuất (Proposed) |

---

## 1. Vấn đề & Mục tiêu

Quản lý đại lý (dealership manager) cần một cái nhìn gần thời gian thực về kho xe của mình để xử lý những xe
đang bán chậm. Hệ thống phải đáp ứng ba yêu cầu cốt lõi dưới đây, và — vì đây là một dashboard *thông minh* —
còn phải vượt xa việc chỉ liệt kê tồn kho: cho manager biết cái gì cần chú ý và nên làm gì (§4):

| # | Yêu cầu | Thiết kế đáp ứng thế nào |
| --- | --- | --- |
| R1 | **Hiển thị tồn kho** — danh sách có thể lọc toàn bộ xe của một đại lý (hãng, mẫu, tuổi, …) | Endpoint `GET /vehicles` phân trang, lọc phía server, dựa trên truy vấn PostgreSQL có index; UI dạng bảng dữ liệu với thanh lọc đồng bộ vào URL |
| R2 | **Nhận diện xe tồn lâu (aging stock)** — tự động đánh dấu xe tồn kho > 90 ngày | `days_in_stock` do database tính tại thời điểm truy vấn từ `stocked_at` (không bao giờ lỗi thời); ngưỡng aging là cấu hình, không phải code; có thẻ KPI riêng, badge "Aging" và bộ lọc nhanh |
| R3 | **Insight có thể hành động** — ghi lại và lưu trạng thái / hành động đề xuất cho mỗi xe aging | Bảng `vehicle_actions` chỉ-thêm (append-only, đủ lịch sử + audit), hành động mới nhất được denormalise lên list view; `POST /vehicles/:id/actions` |
| I | **"Intelligent"** (tên sản phẩm; đề bài không định nghĩa thêm) | Intelligence layer (§4): cấp độ rủi ro cảnh báo sớm, chi phí lưu kho, hàng đợi ưu tiên, hành động gợi ý có giải thích, phản hồi hiệu quả hành động; dự đoán bằng ML và bản tóm tắt bằng LLM ở Phase 2 |

### Mục tiêu phi chức năng

- **Độ tươi dữ liệu:** thay đổi tồn kho hiển thị cho manager trong vòng ~60 s; hành động của chính manager
  hiển thị ngay lập tức.
- **Hiệu năng:** truy vấn danh sách p95 < 300 ms cho đại lý có tới ~10k xe.
- **Tính đúng của "aging":** suy ra từ một nguồn sự thật duy nhất (`stocked_at`) nên không bao giờ bị lệch.
- **Cô lập tenant:** manager chỉ bao giờ thấy dữ liệu của đại lý mình.
- **Khả năng vận hành:** mọi request truy vết được đầu-cuối; log, metric và trace được liên kết với nhau.
- **Đơn giản:** một backend deploy được + một frontend tĩnh + một database. Không có hạ tầng nào mà quy mô
  không biện minh được.

### 1.1 Giả định & Làm rõ

Chỉ liệt kê những điểm chưa rõ trong đề bài, hoặc những điểm sẽ chặn thiết kế nếu để ngỏ. Thay vì chờ, mỗi
điểm đã được **quyết định dựa trên cách các công cụ quản lý tồn kho / DMS cho đại lý tương tự thường làm hiện
nay**, và thiết kế tiến hành trên cơ sở đó. Cột cuối là câu hỏi gửi khách hàng để **xác nhận (sign-off)**; một
câu trả lời "không" chỉ thay đổi một phần tách biệt (một giá trị cấu hình, một enum, một bộ lọc hoặc một
service), không thay đổi kiến trúc.

| # | Điểm chưa rõ | Quyết định | Cơ sở — thực tiễn phổ biến ở hệ thống tương tự | Xác nhận với khách |
| --- | --- | --- | --- | --- |
| A1 | "Tuổi" của xe nghĩa là gì | **Số ngày tồn kho** = số ngày lịch tròn kể từ **ngày nhập kho** (`stocked_at`), theo múi giờ của đại lý. | Các công cụ tồn kho cho đại lý đều đo aging theo *days in stock / days on lot* từ ngày nhập kho, vì đó là thứ quyết định lãi floor-plan và khấu hao. Năm sản xuất là thuộc tính riêng. | "Tuổi được tính từ ngày nhập kho ghi trong DMS — đúng không?" |
| A2 | Xe nào được tính là "tồn kho" | Danh sách và KPI chỉ gồm xe **`IN_STOCK` và `RESERVED`**. `SOLD` / `REMOVED` bị ẩn mặc định nhưng vẫn giữ lại (kèm lịch sử) và xem được qua bộ lọc status. | Các view "live stock" tiêu chuẩn loại xe đã bán; xe đã bán được giữ để báo cáo vòng quay. | "Xe đã đặt cọc / reserved có còn tính vào aging stock không?" |
| A3 | Tenancy — "tồn kho của một đại lý" | **Nhiều đại lý**; mỗi user thuộc về **một** đại lý (rooftop) và chỉ thấy kho của đại lý đó. | Hệ thống của tập đoàn đại lý là multi-rooftop với phạm vi dữ liệu theo từng site; view toàn tập đoàn là một vai trò riêng. | "Có manager nào quản lý nhiều đại lý và cần view gộp không?" |
| A4 | Người dùng là ai / đăng nhập | Vai trò **`MANAGER`** (xem + ghi hành động) và **`VIEWER`** (chỉ đọc). Đăng nhập qua **SSO (OIDC)** của tập đoàn; trong assignment được giả lập bằng user seed sẵn + JWT. | Phần mềm doanh nghiệp cho đại lý tích hợp với identity provider của tập đoàn; RBAC hai vai trò là mức tối thiểu thông thường. | "Cần tích hợp identity provider nào, và ngoài manager còn ai cần truy cập?" |
| A5 | Ý nghĩa của "real-time overview" | **Gần thời gian thực**: dữ liệu làm mới mỗi **60 s** và khi focus lại cửa sổ; hành động của chính manager hiển thị ngay. | Dashboard tồn kho thường làm mới theo nhịp phút, khớp với chu kỳ đồng bộ DMS; push chỉ dành cho dữ liệu tần suất cao. | "Độ trễ làm mới tối đa 1 phút có chấp nhận được không?" |
| A6 | Dữ liệu xe lấy từ đâu | **DMS là hệ thống gốc (system of record)**; dashboard đọc xe qua đồng bộ định kỳ (mỗi **15 phút**) và không bao giờ sửa chúng. Assignment dùng script seed / import. | Lớp dashboard/BI nằm trên DMS thay vì nhân bản dữ liệu master của xe; đồng bộ định kỳ (5–15 phút) là mẫu tích hợp phổ biến. | "DMS / định dạng export nào và tần suất đồng bộ nào có sẵn?" |
| A7 | Cần những bộ lọc nào ("e.g. make, model, age") | **Make, model** (phụ thuộc make), **khoảng tuổi**, công tắc **chỉ aging**, **status**, **tìm theo VIN / số stock**; sắp xếp theo số ngày tồn kho, giá, năm, số km. Nhóm tuổi **0–30 / 31–60 / 61–90 / 90+**. | Đây là các bộ lọc tiêu chuẩn và các nhóm aging 30 ngày tiêu chuẩn trên màn hình tồn kho của đại lý. | "Có cần bộ lọc nào khác không (ví dụ xe mới/cũ, kiểu thân xe, vị trí)?" |
| A8 | "Trạng thái hoặc hành động đề xuất" trông như thế nào | **Loại hành động định sẵn** — `PRICE_REDUCTION_PLANNED`, `PROMOTION`, `TRANSFER_TO_BRANCH`, `SEND_TO_AUCTION` (bán buôn), `HOLD`, `OTHER` — **cộng ghi chú tùy chọn** (≤ 1.000 ký tự). Mục mới nhất = trạng thái hiện tại. | Đây là các biện pháp xử lý xe tồn lâu thông thường (giảm giá, khuyến mãi, chuyển chi nhánh, bán buôn/đấu giá); danh sách cố định giúp báo cáo được. | "Danh sách hành động này có đúng quy trình của anh/chị không, hay mỗi đại lý cần tự định nghĩa?" |
| A9 | Lưu lịch sử hay ghi đè hành động | **Lịch sử append-only** (ai, làm gì, khi nào); hành động mới nhất hiển thị ở danh sách, toàn bộ timeline ở chi tiết xe. | Audit trail cho các quyết định về tồn kho là tiêu chuẩn và được kỳ vọng khi ban quản lý rà soát. | "Có cần đầy đủ lịch sử, hay chỉ trạng thái hiện tại?" |
| A10 | Quy mô | Thiết kế cho **~10k xe mỗi đại lý**, **hàng trăm đại lý**, **hàng chục user đồng thời mỗi đại lý**. | Quy mô điển hình của một tập đoàn đại lý lớn; một instance PostgreSQL + các replica API stateless phục vụ thoải mái. | "Số lượng đại lý và số xe mỗi đại lý dự kiến là bao nhiêu?" |
| A11 | "Intelligent" nghĩa là gì — đề bài nêu tên nhưng không định nghĩa | **Insight có giải thích, mang tính tư vấn** trong MVP: cấp độ rủi ro, chi phí lưu kho, hàng đợi ưu tiên, hành động gợi ý theo luật, hiệu quả hành động (§4). Dự đoán ML và bản tóm tắt tuần bằng LLM ở Phase 2. | Các công cụ cho đại lý hiện nay cung cấp cảnh báo "aged stock", số liệu chi phí lưu kho và gợi ý giá/nhập hàng; manager tin những gợi ý mà họ thấy được lý do. | "Phạm vi intelligence mang tính tư vấn, có giải thích có phải là điều mong đợi không? Chúng tôi có thể dùng 12 tháng lịch sử xe đã bán và số liệu lãi floor-plan / chi phí lưu kho của anh/chị không?" |

---

## 2. Sơ đồ Kiến trúc

### 2.1 Kiến trúc logic

```mermaid
flowchart LR
    subgraph Client["Browser"]
        SPA["React SPA<br/>(Vite · TypeScript · TanStack Query · Ant Design)"]
    end

    subgraph Edge["Edge"]
        RP["Reverse proxy / static host<br/>(Nginx)"]
    end

    subgraph API["Backend — Node.js · TypeScript"]
        direction TB
        RT["HTTP layer<br/>Fastify routes + Zod validation"]
        AU["Auth & tenancy guard<br/>(JWT → dealershipId)"]
        SV["Domain services<br/>InventoryService · AgingService<br/>ActionService · InsightsService"]
        RP2["Repository layer<br/>Prisma ORM"]
        RT --> AU --> SV --> RP2
    end

    subgraph Data["Data"]
        PG[("PostgreSQL 16<br/>vehicles · vehicle_actions<br/>dealerships · users")]
    end

    subgraph Ingest["Ingestion (batch)"]
        DMS["DMS export / seed CSV"]
        IMP["Import job<br/>(Node CLI / cron)"]
        BJ["Benchmark job<br/>(nightly)"]
        DMS --> IMP
    end

    subgraph Obs["Observability"]
        OTC["OpenTelemetry Collector"]
        PROM["Prometheus"]
        TMP["Tempo / Jaeger<br/>(traces)"]
        LOKI["Loki<br/>(logs)"]
        GRAF["Grafana<br/>dashboards + alerts"]
        OTC --> TMP
        OTC --> LOKI
        PROM --> GRAF
        TMP --> GRAF
        LOKI --> GRAF
    end

    SPA -- "HTTPS / JSON (REST, OpenAPI)" --> RP
    RP -- "/api/*" --> RT
    RP -- "static assets" --> SPA
    RP2 -- "SQL (pooled)" --> PG
    IMP -- "upsert by DMS stock id" --> PG
    BJ -- "model_benchmarks" --> PG

    API -. "OTLP traces + logs" .-> OTC
    PROM -. "scrape /metrics" .-> API
    SPA -. "web-vitals + JS errors" .-> RT
```

### 2.2 Góc nhìn triển khai (local / assignment)

```mermaid
flowchart TB
    subgraph DC["docker compose"]
        FE["frontend<br/>nginx:alpine — built SPA, proxies /api"]
        BE["backend<br/>node:22-alpine"]
        DB[("postgres:16<br/>volume → ./db-data")]
        MG["migrate (one-shot)<br/>prisma migrate deploy + seed"]
        IM["importer + benchmark job (scheduled)<br/>DMS export → upsert · nightly benchmarks"]
        OT["otel-collector"]
        PR["prometheus"]
        GR["grafana (+ tempo, loki)"]
    end
    FE --> BE --> DB
    MG --> DB
    IM --> DB
    BE -.-> OT
    PR -.-> BE
    OT -.-> GR
    PR -.-> GR
```

Các container này ánh xạ 1:1 sang triển khai cloud có quản lý (ví dụ SPA tĩnh trên CDN/object storage, backend
trên container service với 2+ replica, PostgreSQL managed, Grafana/OTel backend managed). Backend là
**stateless**, nên scale ngang phía sau load balancer.

---

## 3. Các thành phần

| Thành phần | Vai trò | Trách nhiệm chính |
| --- | --- | --- |
| **React SPA** (`frontend/`) | Dashboard cho manager | Header KPI (tổng tồn kho, số xe aging, % aging, số ngày tồn kho trung bình) với chỉ báo **"Data as of hh:mm"** chuyển màu hổ phách khi lần đồng bộ DMS gần nhất đã cũ; bảng tồn kho lọc / sắp xếp / phân trang được; bộ lọc nhanh "Aging only" và badge aging; drawer chi tiết xe với lịch sử hành động; form "Log action". Trạng thái bộ lọc nằm trên URL nên view chia sẻ được và giữ nguyên khi refresh. |
| **Server-state cache** (TanStack Query) | Giữ UI luôn mới mà không cần store tự viết | Cache kết quả truy vấn theo từng bộ lọc, refetch nền mỗi 60 s và khi focus cửa sổ, optimistic update + invalidate cache sau khi ghi hành động. |
| **Reverse proxy** (Nginx) | Một origin duy nhất cho trình duyệt | Phục vụ SPA đã build, proxy `/api/*` sang backend (không cần CORS), gzip, cache header, TLS termination ở production. |
| **HTTP layer** (Fastify) | Hợp đồng API | Định nghĩa route, validate request/response bằng Zod schema, sinh tài liệu OpenAPI, error envelope thống nhất, sinh request-ID. |
| **Auth & tenancy guard** | Cô lập | Xác thực JWT, xác định `dealershipId` + role, và inject vào mọi lời gọi service. Repository **luôn** lọc theo `dealership_id` — client không bao giờ được chọn đại lý nào để đọc. |
| **InventoryService** | R1 | Xây dựng truy vấn xe có lọc, sắp xếp, phân trang; trả về giá trị facet (các make/model khác nhau) cho dropdown bộ lọc. |
| **AgingService** | R2 | Nơi duy nhất sở hữu luật aging (`days_in_stock > AGING_THRESHOLD_DAYS`, mặc định 90). Xác định "hôm nay" theo **múi giờ của đại lý** thông qua một clock có thể inject và truyền nó vào truy vấn dưới dạng tham số, nên luật mang tính xác định và unit-test được. Tính KPI tổng hợp và nhóm tuổi (0–30, 31–60, 61–90, 90+). |
| **ActionService** | R3 | Validate và ghi hành động (enum trạng thái + ghi chú tự do), đảm bảo "xe thuộc đại lý của người gọi", tuần tự hóa các lần ghi đồng thời trên một xe, khử trùng lặp retry bằng `Idempotency-Key`, trả về lịch sử. |
| **InsightsService** | Intelligence (§4) | Module luật/thống kê thuần: cấp độ rủi ro, chi phí lưu kho, điểm ưu tiên, hành động gợi ý kèm lý do, hiệu quả hành động. |
| **Benchmark job** | Intelligence (§4) | Chạy hằng đêm: tính median / p75 số ngày để bán theo make/model cho từng đại lý (và toàn tập đoàn) từ dữ liệu bán hàng 12 tháng gần nhất vào `model_benchmarks`. |
| **Repository layer** (Prisma) | Lưu trữ | Truy vấn có kiểu, migration, connection pooling. Dùng raw SQL cho truy vấn tổng hợp/aging khi rõ ràng hơn. |
| **PostgreSQL** | Hệ thống lưu trữ chính | Xe, hành động, đại lý, user. Index được tinh chỉnh theo các mẫu lọc. |
| **Import job** | Nạp dữ liệu | Upsert xe idempotent theo bản ghi stock của DMS (`dealership_id`, `dms_stock_id`) từ file export DMS / seed; đánh dấu các xe không còn trong một feed *đầy đủ* là `SOLD`/`REMOVED` (có cơ chế bảo vệ, §5.3); ghi `dealerships.last_synced_at`. Chạy theo lịch (ví dụ mỗi 15 phút) ở production. |
| **Observability stack** | Vận hành | Thu thập log, metric và trace; dashboard và cảnh báo (xem §7). |

### 3.1 Mô hình dữ liệu

```mermaid
erDiagram
    DEALERSHIP ||--o{ VEHICLE : stocks
    DEALERSHIP ||--o{ APP_USER : employs
    VEHICLE ||--o{ VEHICLE_ACTION : "has history"
    DEALERSHIP ||--o{ MODEL_BENCHMARK : "sales stats"
    APP_USER ||--o{ VEHICLE_ACTION : logs

    DEALERSHIP {
        uuid id PK
        string name
        string timezone "IANA, e.g. Europe/London"
        timestamptz last_synced_at "last successful DMS import"
        numeric floorplan_rate_pct "holding-cost input"
        numeric daily_overhead "holding-cost input"
    }
    VEHICLE {
        uuid id PK
        uuid dealership_id FK
        string dms_stock_id "UK with dealership_id"
        string stock_number
        string vin
        string make
        string model
        string trim
        int model_year
        int mileage
        string color
        numeric list_price
        date stocked_at "drives aging"
        date sold_at "outcome for insights"
        enum status "IN_STOCK | RESERVED | SOLD | REMOVED"
        uuid latest_action_id FK "denormalised for list view"
        timestamptz updated_at
    }
    VEHICLE_ACTION {
        uuid id PK
        uuid vehicle_id FK
        uuid created_by FK
        enum action_type "PRICE_REDUCTION_PLANNED | PROMOTION | TRANSFER_TO_BRANCH | SEND_TO_AUCTION | HOLD | OTHER"
        text note
        string idempotency_key "UK with created_by"
        enum source "MANUAL | SUGGESTED"
        string rule_id "suggestion that was followed"
        timestamptz created_at
    }
    MODEL_BENCHMARK {
        uuid dealership_id FK "null = group-wide"
        string make
        string model
        int median_days_to_sell
        int p75_days_to_sell
        int sample_size
        timestamptz computed_at
    }
    APP_USER {
        uuid id PK
        uuid dealership_id FK
        string email
        enum role "MANAGER | VIEWER"
    }
```

Các quyết định thiết kế:

- **Tuổi được suy ra, không lưu trữ** (xem A1). `AgingService` tính ngày địa phương của đại lý `$today` và
  ngày cắt `$agingCutoff = $today − AGING_THRESHOLD_DAYS`, rồi truyền cả hai làm tham số truy vấn:
  `days_in_stock = $today − stocked_at`, aging ⇔ `stocked_at < $agingCutoff`. Không dùng `current_date` của
  database giúp tránh lệch một ngày quanh nửa đêm cho các đại lý ở múi giờ khác với server DB, và giúp luật
  test được với clock cố định. Một xe trở thành "aging" vào ngày thứ 91 mà không cần cron job và không có cờ
  lỗi thời, và bộ lọc tuổi là một điều kiện khoảng (range predicate) thuần trên `stocked_at`, thân thiện với
  index.
- **Định danh xe = bản ghi stock của DMS**, không phải VIN. Cùng một VIN có thể hợp lệ xuất hiện nhiều lần
  (đã bán rồi được đổi lại, chuyển giữa các rooftop), nên `vin` có index nhưng không unique; khóa tự nhiên là
  `(dealership_id, dms_stock_id)`. Xe được nhập kho lại là một bản ghi stock mới với `stocked_at` mới.
- **Hành động là append-only và bất biến.** Mỗi hành động là một dòng mới, tạo audit trail đầy đủ ("ai đã lên
  kế hoạch giảm giá và khi nào"); sửa sai là một mục mới, không bao giờ là sửa bản ghi cũ.
  `vehicles.latest_action_id` được cập nhật trong cùng transaction, dưới row lock, nên list view không cần
  lateral join cho từng dòng và các lần ghi đồng thời không thể khiến nó trỏ vào một hành động cũ hơn.
- **Index:** `(dealership_id, status, stocked_at)` (danh sách + lọc aging + sắp xếp theo tuổi),
  `(dealership_id, make, model)` (facet + lọc), unique `(dealership_id, dms_stock_id)`,
  `(dealership_id, vin)` và `(dealership_id, stock_number)` (tìm kiếm), `(vehicle_id, created_at desc)` trên
  bảng actions, unique `(created_by, idempotency_key)` trên bảng actions.

### 3.2 Hợp đồng API (REST, `/api/v1`)

| Method & path | Mục đích |
| --- | --- |
| `GET /vehicles?make=&model=&minAgeDays=&maxAgeDays=&aging=true&status=&q=&sort=daysInStock:desc&page=1&pageSize=25` | Danh sách tồn kho có lọc, phân trang (R1, R2) |
| `GET /vehicles/facets` | Các make / model khác nhau (kèm số lượng) cho dropdown bộ lọc |
| `GET /inventory/summary` | KPI: tổng, số aging, % aging, số ngày tồn kho trung bình, histogram nhóm tuổi, `dataAsOf` (lần đồng bộ DMS gần nhất) (R2) |
| `GET /insights/attention?limit=20` | Hàng đợi cần chú ý theo ưu tiên, kèm reason chip và hành động gợi ý (§4, I3–I4) |
| `GET /insights/action-effectiveness` | Kết quả theo từng loại hành động của đại lý này (§4, I5) |
| `GET /vehicles/:id` | Chi tiết xe gồm hành động mới nhất, cấp độ rủi ro, chi phí lưu kho và gợi ý |
| `GET /vehicles/:id/actions` | Lịch sử hành động (R3) |
| `POST /vehicles/:id/actions` `{ actionType, note, source?, ruleId? }` + header `Idempotency-Key` | Ghi trạng thái / hành động đề xuất (R3) → `201`; request retry với cùng key trả về hành động gốc thay vì tạo bản trùng |
| `GET /healthz`, `GET /readyz`, `GET /metrics` | Liveness, readiness (kiểm tra DB), metric Prometheus |

Dạng response danh sách: `{ data: Vehicle[], page, pageSize, total }`, trong đó mỗi `Vehicle` gồm các trường
tính toán `daysInStock`, `isAging`, `latestAction` và các trường insight `riskTier`, `holdingCost`,
`priorityScore`, `recommendation { actionType, ruleId, reasons[] }`. Lỗi dùng chung một envelope:
`{ error: { code, message, details?, requestId } }`.

---

## 4. Intelligence Layer — điều gì làm dashboard "thông minh"

Một danh sách tồn kho thông thường cho manager biết *cái gì* đang có trong kho. Intelligence layer cho họ biết
**xe nào cần chú ý, tại sao, nên làm gì tiếp theo, và các hành động trước đây có hiệu quả không**. Đây là một
thành phần riêng, rõ ràng (`InsightsService`), không phải thứ rải rác khắp UI.

Nguyên tắc thiết kế:

- **Có giải thích:** mọi cờ, điểm số và gợi ý đều hiển thị lý do ("104 ngày tồn kho · gấp 2,1× thời gian bán
  thông thường của mẫu xe này · chưa có thay đổi giá"). Manager sẽ không hành động theo một hộp đen.
- **Tư vấn, không bao giờ tự động:** hệ thống gợi ý; manager quyết định. Hệ thống không bao giờ tự đổi giá hay
  tự ghi hành động.
- **Dựa trên dữ liệu của chính đại lý:** benchmark lấy từ lịch sử bán hàng thực tế của đại lý đó (và của tập
  đoàn), không phải quy tắc ước lượng chung chung.
- **Tăng dần:** luật có giải thích và thống kê trong MVP; machine learning và bản tóm tắt bằng LLM sau này,
  đằng sau cùng một interface, khi đã đủ dữ liệu để biện minh.

### 4.1 Các năng lực

| # | Năng lực | Manager thấy gì | Cách hoạt động | Phase |
| --- | --- | --- | --- | --- |
| I1 | **Cấp độ rủi ro & cảnh báo sớm** | Mỗi xe được gắn nhãn *Fresh / Watch / At risk / Aging / Critical*; xe được cảnh báo **trước khi** chạm mốc 90 ngày | Phân cấp theo số ngày tồn kho (0–30 / 31–60 / 61–90 / 91–120 / > 120). Một xe được nâng lên *At risk* sớm nếu đã vượt **1,5× median số ngày để bán** của cùng make/model tại đại lý này (I1 dùng model benchmark, §4.3). | MVP |
| I2 | **Chi phí lưu kho** | "≈ £1.240 đã tốn để giữ xe này"; tổng chi phí lưu kho của aging stock trên header KPI | `days_in_stock × chi phí lưu kho mỗi ngày`, trong đó chi phí mỗi ngày = giá niêm yết × lãi suất floor-plan / 365 + một khoản overhead/khấu hao mỗi ngày, cả hai cấu hình theo từng đại lý | MVP |
| I3 | **Hàng đợi chú ý theo ưu tiên** | Danh sách "Needs attention", ưu tiên cao nhất trước, kèm reason chip: *Aging, chưa có kế hoạch* · *Kế hoạch ghi 21 ngày trước, vẫn chưa bán* · *Chi phí lưu kho cao* | Điểm ưu tiên (0–100) = tổng có trọng số của: số ngày vượt ngưỡng, chi phí lưu kho, chưa có hành động, hành động cũ hơn 14 ngày mà chưa bán. Trọng số là cấu hình. | MVP |
| I4 | **Hành động gợi ý tiếp theo** | Trên mỗi xe at-risk/aging: "Gợi ý: **Giảm giá** — 104 ngày tồn kho, gấp 2,1× thời gian bán thông thường của mẫu, chưa thay đổi giá". Một click điền sẵn form "Log action"; manager có thể chấp nhận, sửa hoặc bỏ qua. | Bộ luật có phiên bản, có giải thích (§4.2) | MVP |
| I5 | **Hiệu quả hành động** | "Tại đại lý này, xe bán được trung vị **11 ngày** sau khi giảm giá và **6 ngày** sau khi đưa đi đấu giá" | Với mỗi hành động đã ghi, theo dõi kết quả (đã bán? số ngày từ hành động đến khi bán). Tổng hợp theo loại hành động theo đại lý; hiển thị "chưa đủ dữ liệu" khi dưới 10 kết quả. | MVP |
| I6 | **Dự đoán số ngày để bán** | "Có khả năng bán trong ~45 ngày (± 10)" | Mô hình hồi quy (ví dụ gradient boosting) huấn luyện trên lịch sử bán hàng của tập đoàn: make, model, năm, số km, giá so với benchmark, mùa vụ, đại lý | Phase 2 |
| I7 | **Bản tóm tắt tuần bằng ngôn ngữ tự nhiên** | "Tuần này: 14 xe aging (+3), 5 xe chưa có kế hoạch, chi phí lưu kho £18k. Lo ngại lớn nhất: …" | LLM tóm tắt hàng đợi chú ý và KPI chỉ từ dữ liệu API có cấu trúc; không gửi dữ liệu khách hàng; có thể tắt | Phase 2 |

### 4.2 Luật gợi ý (MVP)

Các luật được đánh giá theo thứ tự; luật khớp đầu tiên tạo ra gợi ý kèm lý do. Ngưỡng có thể ghi đè theo từng
đại lý.

| Luật | Điều kiện | Hành động gợi ý | Lý do hiển thị |
| --- | --- | --- | --- |
| RULE-1 | > 120 ngày **và** đã ghi giảm giá từ ≥ 14 ngày trước **và** vẫn chưa bán | `SEND_TO_AUCTION` | "Đã giảm giá N ngày trước; vẫn chưa bán ở mốc D ngày" |
| RULE-2 | Aging **và** cùng make/model bán nhanh hơn ≥ 30 % ở một đại lý khác trong tập đoàn | `TRANSFER_TO_BRANCH` | "Bán trong X ngày ở <chi nhánh> so với Y ngày ở đây" |
| RULE-3 | Aging **và** chưa có lần giảm giá nào trong lịch sử của xe | `PRICE_REDUCTION_PLANNED` | "D ngày tồn kho; chưa thay đổi giá" |
| RULE-4 | *At risk* (61–90 ngày, hoặc > 1,5× benchmark của mẫu) **và** chưa ghi hành động nào | `PROMOTION` | "Chậm hơn bình thường so với mẫu này (X so với Y ngày)" |
| — | Không khớp luật nào ở trên | không gợi ý | — |

Bộ luật là cấu hình được code-review với `rulesetVersion`. Mỗi gợi ý mang `ruleId` và phiên bản của nó, và khi
manager ghi một hành động, hệ thống ghi lại việc hành động đó có xuất phát từ gợi ý hay không
(`source = SUGGESTED | MANUAL`, `rule_id`). Điều đó tạo ra một **vòng phản hồi (feedback loop)**:

1. **Tỷ lệ chấp nhận theo luật** (manager làm theo bao nhiêu lần) cho thấy luật nào được tin tưởng.
2. **Kết quả theo luật** (I5) cho thấy luật nào thực sự dẫn đến bán được xe, nên ngưỡng có thể được tinh chỉnh
   dựa trên bằng chứng.
3. Cùng lịch sử có nhãn đó (xe → hành động → kết quả) trở thành **dữ liệu huấn luyện cho I6** ở Phase 2.

### 4.3 Cách nó khớp vào kiến trúc

- **`InsightsService`** — một module domain thuần: `riskTier()`, `holdingCost()`, `priorityScore()`,
  `recommend()`. Không có I/O; đầu vào là xe, lịch sử hành động của nó, model benchmark và "hôm nay", nên mọi
  luật được unit-test với dữ liệu cố định.
- **Benchmark job** (hằng đêm, cùng scheduler với importer) — điền `model_benchmarks`
  (`dealership_id`, `make`, `model`, `median_days_to_sell`, `p75_days_to_sell`, `sample_size`, `computed_at`)
  từ các xe đã bán trong 12 tháng gần nhất. Nếu một đại lý có ít hơn 5 lần bán cho một mẫu thì dùng số liệu cấp
  tập đoàn, và dưới mức đó thì không có benchmark (khi đó phân cấp chỉ dùng số ngày tồn kho).
- **Đường đọc (read path)** — các endpoint danh sách, chi tiết và attention làm giàu mỗi xe với `riskTier`,
  `holdingCost`, `priorityScore` và `recommendation`. Phần này được tính lúc đọc từ dữ liệu hiện tại
  (benchmark là một bảng tra nhỏ theo make/model), nên insight không bao giờ lệch nhịp với tuổi của xe.
- **Dữ liệu cần có** — `vehicles.sold_at` (do importer ghi), cấu hình chi phí theo đại lý, `model_benchmarks`,
  và `vehicle_actions.source` / `rule_id`.
- **Phase 2** — mô hình ML được huấn luyện offline và ghi điểm hằng đêm vào bảng `vehicle_predictions` mà
  `InsightsService` đọc, nên không cần phục vụ mô hình online. Bản tóm tắt LLM là một lời gọi từ backend nhận
  JSON hàng đợi chú ý có cấu trúc và trả về văn bản; output được hiển thị kèm các số liệu gốc.

**Vì sao luật và thống kê trước, không phải ML:** chúng hoạt động từ ngày đầu mà không cần dữ liệu huấn luyện,
giải thích được cho manager và cho khách hàng, mang tính xác định và test được, và vòng phản hồi ở trên tạo ra
đúng loại dữ liệu có nhãn mà một mô hình ML cần sau này. ML chỉ được thêm khi chứng minh được là tốt hơn luật
trên chính dữ liệu đó.

---

## 5. Luồng dữ liệu

### 5.1 Xem và lọc tồn kho (R1 + R2)

```mermaid
sequenceDiagram
    autonumber
    actor M as Manager
    participant UI as React SPA
    participant Q as TanStack Query cache
    participant API as Fastify API
    participant S as Inventory/AgingService
    participant DB as PostgreSQL

    M->>UI: Open dashboard / change filter (make=Ford, aging=true)
    UI->>UI: Write filters to URL query string
    UI->>Q: useQuery(['vehicles', filters])
    alt cached & fresh
        Q-->>UI: cached page
    else miss / stale
        Q->>API: GET /api/v1/vehicles?make=Ford&aging=true&page=1
        API->>API: validate query (Zod) · verify JWT → dealershipId
        API->>S: listVehicles(dealershipId, filters)
        S->>S: today = clock.now() in dealership TZ · agingCutoff = today − 90
        S->>DB: SELECT …, $today − stocked_at AS days_in_stock<br/>WHERE dealership_id=$1 AND status IN (IN_STOCK,RESERVED)<br/>AND make=$2 AND stocked_at < $agingCutoff<br/>ORDER BY … LIMIT/OFFSET
        DB-->>S: rows + total
        S-->>API: DTOs (daysInStock, isAging, latestAction)
        API-->>Q: 200 JSON
        Q-->>UI: render table, aging badges
    end
    par in parallel
        UI->>API: GET /inventory/summary
        API-->>UI: KPI cards (aging count highlighted)
    end
    Note over Q: background refetch every 60 s + on window focus
```

### 5.2 Ghi một hành động cho xe aging (R3)

```mermaid
sequenceDiagram
    autonumber
    actor M as Manager
    participant UI as React SPA
    participant API as Fastify API
    participant A as ActionService
    participant DB as PostgreSQL

    M->>UI: "Log action" → PRICE_REDUCTION_PLANNED, note
    UI->>UI: optimistic update of row's latest action
    UI->>API: POST /api/v1/vehicles/{id}/actions (Idempotency-Key: uuid)
    API->>API: verify JWT · role = MANAGER (else 403) · validate body
    API->>A: recordAction(dealershipId, userId, vehicleId, dto, key)
    A->>DB: BEGIN
    A->>DB: SELECT vehicle WHERE id=$1 AND dealership_id=$2 FOR UPDATE (404 if not owned)
    A->>DB: INSERT vehicle_actions … ON CONFLICT (created_by, idempotency_key) → return existing
    A->>DB: UPDATE vehicles SET latest_action_id = …
    A->>DB: COMMIT
    A-->>API: created action
    API-->>UI: 201 Created
    UI->>UI: invalidate ['vehicles'], ['vehicle', id], ['summary']
    Note over UI,API: on error → roll back optimistic update, show toast with requestId
```

### 5.3 Nạp dữ liệu (Ingestion)

`DMS export / seed CSV → Import job → validate từng dòng → UPSERT vehicles ON CONFLICT (dealership_id,
dms_stock_id) → đánh dấu các bản ghi stock không có trong feed là SOLD/REMOVED → ghi dealerships.last_synced_at →
phát metric (số dòng import, bị từ chối, thời gian chạy)`. Vì aging được suy ra từ `stocked_at`, ingestion không
bao giờ phải tính lại các cờ.

Các cơ chế bảo vệ, vì một feed lỗi là cách dễ xảy ra nhất để làm hỏng dashboard:

- **Transaction theo từng đại lý:** lần import của một đại lý hoặc áp dụng toàn bộ, hoặc không áp dụng gì.
- **Dòng không hợp lệ bị từ chối riêng lẻ** (ghi log + đếm), không bao giờ bị âm thầm ép kiểu; phần còn lại của
  feed vẫn được áp dụng.
- **Chặn xóa hàng loạt (mass-removal guard):** "thiếu ⇒ đã bán" chỉ áp dụng cho một snapshot *đầy đủ*, và lần
  import sẽ hủy (và cảnh báo) nếu nó định xóa nhiều hơn một tỷ lệ cấu hình được của tồn kho (mặc định 20 %) —
  một file bị cắt cụt hoặc rỗng không được phép xóa sạch tồn kho của một đại lý.
- **Độ cũ hiển thị rõ ràng:** nếu đồng bộ thất bại, dashboard tiếp tục phục vụ dữ liệu tốt gần nhất và hiển thị
  "Data as of …" từ `last_synced_at`, nên manager không bao giờ nhầm dữ liệu cũ là dữ liệu hiện tại.

### 5.4 Chiến lược độ tươi dữ liệu

Tồn kho thay đổi theo nhịp phút (bán xe, xe mới về, lịch import), nên **polling mỗi 60 s bằng TanStack Query**
cho độ tươi "đủ real-time" mà không cần thêm hạ tầng. Nếu yêu cầu cập nhật đa người dùng dưới một giây xuất
hiện, hướng nâng cấp là một endpoint Server-Sent Events (`GET /events`) phát các sự kiện
`vehicle.action_logged` / `inventory.updated`, được SPA chuyển thành việc invalidate query — phần còn lại của
thiết kế không đổi.

---

## 6. Lựa chọn công nghệ

| Tầng | Lựa chọn | Lý do |
| --- | --- | --- |
| Ngôn ngữ (cả hai tầng) | **TypeScript** | Một ngôn ngữ xuyên suốt; an toàn kiểu lúc compile trên hợp đồng API; cùng mô hình tư duy cho một team nhỏ. |
| Build frontend | **Vite + React 18** | Dev server/HMR nhanh, output tĩnh đơn giản mà CDN/Nginx nào cũng host được; React là stack đã khai báo và có hệ sinh thái phong phú nhất cho UI nặng dữ liệu. |
| UI kit | **Ant Design** | `Table` cấp doanh nghiệp (sắp xếp, phân trang, lọc cột), `Form`, `Drawer`, `Statistic`, `Tag` có sẵn — đúng các thành phần dashboard cần, với mặc định accessible và hệ thống theme token. |
| Server state | **TanStack Query** | Cache, refetch nền, optimistic update và invalidation được giải quyết theo kiểu khai báo; tránh tự viết global store cho thứ về bản chất là dữ liệu server. |
| Routing / URL state | **React Router** | Trạng thái lọc trên query string → view chia sẻ được, bookmark được. |
| Runtime backend | **Node.js 22 LTS** | Stack đã khai báo; xuất sắc cho JSON API thiên về I/O; hỗ trợ dài hạn. |
| Web framework | **Fastify** | Thông lượng cao, validate và serialise dựa trên schema hạng nhất, logging **pino** tích hợp sẵn, instrumentation OpenTelemetry trưởng thành, sinh OpenAPI từ route schema. Nhẹ hơn NestJS cho một domain ba service. |
| Validation / hợp đồng | **Zod** + `fastify-type-provider-zod` → **OpenAPI** → `openapi-typescript` | Schema định nghĩa một lần, dùng cho validate runtime, tài liệu sinh tự động và client frontend có kiểu — không lệch giữa FE và BE. |
| Database | **PostgreSQL 16** | Dữ liệu quan hệ với quan hệ rõ ràng, tính toán ngày tháng mạnh cho aging, index composite/partial, transaction cho việc ghi hành động + cập nhật latest-action, có JSONB nếu cần lưu payload DMS. |
| ORM / migration | **Prisma** | Truy vấn type-safe, schema khai báo, migration có phiên bản và seeding; lối thoát raw SQL cho truy vấn tổng hợp. |
| Testing | **Vitest** + **React Testing Library** (FE), **Vitest + Supertest/`fastify.inject`** với **Testcontainers** Postgres (BE), **Playwright** (E2E) | Cùng test runner cho các tầng; integration test chạy trên Postgres thật, không mock, nên SQL aging thực sự được kiểm chứng. |
| Đóng gói | **Docker** + **docker compose** | Môi trường local tái lập được (app + DB + observability) bằng một lệnh; cùng image đưa lên cloud. |
| CI | **GitHub Actions** | Lint → type-check → test → build image trên mỗi PR. |
| Observability | **OpenTelemetry**, **pino**, **prom-client**, **Prometheus / Grafana / Tempo / Loki** | Instrumentation trung lập với nhà cung cấp; backend có thể trỏ tới bất kỳ SaaS tương thích OTLP nào (Datadog, Honeycomb, Grafana Cloud) mà không cần đổi code. |

**Các phương án đã cân nhắc:** NestJS (nhiều cấu trúc hơn, nhưng nặng hơn mức cần cho domain này), GraphQL
(không cần truy vấn linh hoạt — bộ lọc là một tập cố định, đã biết; REST đơn giản hơn để cache và quan sát),
MongoDB (dữ liệu mang tính quan hệ và aging cần truy vấn theo khoảng ngày + join), WebSockets (không cần kênh hai
chiều; polling/SSE là đủ).

---

## 7. Chiến lược Observability

Mục tiêu: với bất kỳ request chậm hoặc lỗi nào, một kỹ sư có thể đi từ cảnh báo → dashboard → trace → đúng các
dòng log trong vòng vài phút, và phía kinh doanh có thể thấy aging stock có đang được xử lý hay không.

### 7.1 Logging

- **Log JSON có cấu trúc** qua pino (logger gốc của Fastify), ghi ra stdout và được collector chuyển tới Loki.
- Mỗi dòng log mang `requestId`, `traceId`, `spanId`, `dealershipId`, `userId` (ID giả danh, không bao giờ là
  email), `route`, `statusCode`, `durationMs`.
- `requestId` được nhận từ / trả về trong header `X-Request-Id` và có trong mọi response lỗi, nên chỉ một ảnh
  chụp màn hình ticket hỗ trợ là đủ để tìm log.
- Mức log: `info` cho hoàn tất request và sự kiện nghiệp vụ (`vehicle.action_logged`, `import.completed`),
  `warn` cho lỗi validate và truy vấn chậm (> 200 ms), `error` cho exception không được xử lý (kèm stack).
- Quy tắc che (redaction) cho header `authorization` và mọi trường PII; tắt debug logging ở production.

### 7.2 Metric (Prometheus, `GET /metrics`)

| Loại | Metric | Mục đích |
| --- | --- | --- |
| RED (theo route) | `http_server_requests_total{route,method,status}`, `http_server_duration_seconds` (histogram) | Rate, errors, latency — nền tảng cho SLO |
| Runtime | Độ trễ event-loop của Node, heap, GC (collector mặc định của prom-client) | Phát hiện quá tải / rò rỉ bộ nhớ |
| Database | `db_query_duration_seconds{operation}`, pool đang dùng / đang chờ | Phát hiện truy vấn chậm và cạn pool |
| Ingestion | `import_rows_total{result=ok\|rejected}`, `import_last_success_timestamp` | Phát hiện feed DMS bị đình trệ (dữ liệu cũ) |
| **Nghiệp vụ** | `inventory_vehicles{dealership,aging}` (gauge), `vehicle_actions_logged_total{action_type}`, `aging_vehicles_without_action{dealership}`, `recommendations_shown_total{rule}`, `recommendations_accepted_total{rule}` | Cho thấy sản phẩm có đạt mục đích không: aging stock có đang tăng không, manager có đang xử lý không, và các gợi ý có được tin tưởng không (tỷ lệ chấp nhận theo luật)? Gauge được làm mới bằng một truy vấn nhẹ mỗi phút một lần, không phải mỗi lần scrape, nên việc giám sát không bao giờ tạo tải lên database. |

### 7.3 Distributed tracing

- **OpenTelemetry Node SDK** với auto-instrumentation cho HTTP, Fastify, Prisma/pg → OTLP → Collector →
  Tempo/Jaeger.
- SPA truyền W3C `traceparent` trong các lời gọi API (OTel web fetch instrumentation), nên một trace trải dài
  *click trên trình duyệt → API → SQL*.
- Span tùy chỉnh quanh các thao tác domain (`AgingService.summary`, `ActionService.recordAction`) với các thuộc
  tính như `dealership.id`, `filter.count`, `result.count`.
- Sampling: 100 % ở local; ở production là head sampling 10 % theo parent cộng với tail-sampling toàn bộ trace
  lỗi và trace chậm (> 1 s) tại collector.

### 7.4 Telemetry frontend

- React error boundary + `window.onerror` báo về `POST /api/v1/telemetry/client-errors` (hoặc Sentry).
- **web-vitals** (LCP, INP, CLS) gửi về cùng endpoint và export dưới dạng histogram.

### 7.5 Health, SLO và cảnh báo

- `/healthz` (process đang chạy) cho liveness; `/readyz` (DB truy cập được, migration đã áp dụng) cho readiness.
- **SLO:** 99,5 % request API thành công (không phải 5xx) trong 30 ngày; p95 `GET /vehicles` < 300 ms.
- **Cảnh báo (Grafana):** tốc độ đốt error budget (cửa sổ nhanh + chậm), vi phạm latency p95 trong 10 phút, DB
  pool có request chờ > 0 trong 5 phút, `import_last_success_timestamp` cũ hơn 1 giờ (dữ liệu đang cũ đi),
  readiness thất bại.
- **Dashboard:** *Service health* (RED + runtime + DB), *Ingestion*, *Business — aging stock* (xu hướng số xe
  aging theo đại lý, số hành động đã ghi, số xe aging chưa có hành động).

---

## 8. Bảo mật & các mối quan tâm xuyên suốt (tóm tắt)

- **Cô lập tenant** được thực thi phía server ở tầng repository; được bao phủ bởi integration test cố đọc/ghi
  xe của đại lý khác.
- **Phân quyền:** `MANAGER` được ghi hành động; `VIEWER` chỉ đọc.
- **Validate đầu vào** trên mọi route (Zod); chỉ dùng truy vấn tham số hóa (Prisma); trường sắp xếp theo
  whitelist.
- **Security header** (`@fastify/helmet`), rate limiting trên các endpoint ghi, HTTPS ở mọi nơi trong production.
- **Cấu hình** qua biến môi trường (`DATABASE_URL`, `AGING_THRESHOLD_DAYS`, `OTEL_EXPORTER_OTLP_ENDPOINT`,
  `JWT_SECRET`), được validate khi khởi động; không bao giờ commit secret.

---

## 9. Các quyết định chính, rủi ro & hướng phát triển

### 9.1 Các quyết định thiết kế chính và đánh đổi

| Quyết định | Lựa chọn | Phương án bị loại | Đánh đổi chấp nhận |
| --- | --- | --- | --- |
| Cờ aging | Suy ra lúc đọc từ `stocked_at` | Cột `is_aging` lưu sẵn, cập nhật bởi job hằng đêm | Tốn một chút tính toán mỗi truy vấn, đổi lại cờ không bao giờ cũ hay lệch |
| Cách tiếp cận intelligence | Luật có giải thích + thống kê bán hàng của đại lý, chỉ mang tính tư vấn | Mô hình ML / tự động đổi giá ngay từ đầu | Ban đầu kém "thông minh" hơn; nhưng được tin tưởng, test được, chạy được không cần dữ liệu huấn luyện, và tạo ra dữ liệu có nhãn mà ML cần sau này (§4.2) |
| Kiểu kiến trúc | Modular monolith (một API, các domain service tách biệt) | Microservices | Một đơn vị deploy; ranh giới service (`Inventory` / `Aging` / `Action`) được giữ sạch để có thể tách một service ra nếu nó cần scale độc lập |
| Sở hữu dữ liệu xe | DMS là nguồn sự thật; dashboard chỉ đọc dữ liệu xe | Dashboard là master dữ liệu xe riêng | Phụ thuộc vào feed DMS (giảm thiểu bằng các cơ chế bảo vệ ở §5.3); tránh hai nguồn sự thật mâu thuẫn |
| Lưu hành động | Lịch sử append-only + con trỏ latest được denormalise | Một cột `status` có thể sửa | Tốn thêm chút lưu trữ và một lần ghi kép trong transaction; đổi lại có audit trail và báo cáo |
| Độ tươi | Polling 60 s | WebSockets / SSE ngay từ đầu | Trễ tới 60 s cho thay đổi của *manager khác*; không thêm hạ tầng. SSE là nâng cấp thay thế trực tiếp (§5.4) |
| Phân trang | Offset/limit với tổng số | Phân trang keyset (cursor) | Số trang đơn giản trên UI; ổn cho ≤ 10k dòng mỗi đại lý. Chuyển sang keyset nếu một đại lý lớn vượt xa mức đó |
| KPI tổng hợp | Tính trực tiếp bằng truy vấn tổng hợp | Bảng tính sẵn / materialised | DB làm thêm chút việc mỗi request; luôn nhất quán với danh sách |

### 9.2 Rủi ro và giảm thiểu

| Rủi ro | Tác động | Giảm thiểu |
| --- | --- | --- |
| Feed DMS bị trễ, thiếu hoặc sai định dạng | Hiển thị tồn kho sai hoặc thiếu cho manager | Import theo transaction từng đại lý, validate từng dòng, chặn xóa hàng loạt, banner "Data as of", cảnh báo `import_last_success_timestamp` (§5.3, §7.5) |
| Đếm aging sai quanh nửa đêm / giữa các múi giờ | Xe hiển thị aging sớm hoặc muộn một ngày | "Hôm nay" theo giờ địa phương của đại lý được truyền làm tham số; test biên ở ngày 90/91 với clock cố định (§3.1) |
| Rò rỉ dữ liệu giữa các đại lý | Vấn đề nghiêm trọng về niềm tin / hợp đồng | `dealershipId` chỉ lấy từ token, thực thi ở tầng repository, có integration test xuyên tenant (§8) |
| Hành động bị trùng hoặc mất (double-click, retry, hai manager cùng lúc) | Lịch sử khó hiểu, sai "trạng thái hiện tại" | `Idempotency-Key`, row lock trên xe, con trỏ latest cập nhật trong cùng transaction (§5.2) |
| Gợi ý sai hoặc bị bỏ qua | Manager mất niềm tin vào tính năng "thông minh" | Chỉ tư vấn, luôn hiển thị lý do, kích thước mẫu tối thiểu cho benchmark, theo dõi tỷ lệ chấp nhận và kết quả theo luật, tinh chỉnh ngưỡng từ bằng chứng (§4.2) |
| Ngưỡng aging / danh sách hành động không khớp quy trình của khách | Phải làm lại | Cả hai đều được tách biệt (giá trị cấu hình, enum) và được liệt kê để xác nhận (A1, A8) |

### 9.3 Lộ trình scale

Mức nền (một instance PostgreSQL + 2 replica API stateless) phục vụ thoải mái quy mô ở A10. Mỗi bước dưới đây chỉ
được thực hiện khi một metric ở §7 cho thấy cần thiết, và không bước nào đòi hỏi thiết kế lại phần lõi:

1. **Tải đọc tăng** → thêm read replica PostgreSQL cho truy vấn danh sách/tổng hợp; ghi vẫn ở primary.
2. **Truy vấn tổng hợp trở nên đắt** → cache `/inventory/summary` theo đại lý trong 60 s (in-process hoặc
   Redis), invalidate khi import và khi ghi hành động.
3. **Đại lý rất lớn** → chuyển danh sách sang phân trang keyset trên `(stocked_at, id)`.
4. **Nhiều tập đoàn đại lý / khu vực** → partition `vehicles` và `vehicle_actions` theo `dealership_id`, hoặc
   triển khai theo khu vực.
5. **Cần cập nhật đa người dùng trực tiếp** → kênh SSE theo đại lý, được cấp dữ liệu bởi PostgreSQL
   `LISTEN/NOTIFY` (hoặc một message broker khi có nhiều instance API).

---

## 10. Sử dụng GenAI trong giai đoạn thiết kế

GenAI (Claude Code, một trợ lý lập trình dạng agent chạy trong repository) được dùng như một **đối tác thiết kế
và công cụ tăng tốc soạn thảo**, với mọi quyết định đều được kỹ sư rà soát và chịu trách nhiệm.

### 10.1 Cách sử dụng

1. **Dựng khung dự án & ngữ cảnh.** Repository được thiết lập với `CLAUDE.md` + `.claude/PROJECT.md` (ba yêu
   cầu cốt lõi) và `.claude/.env` (stack đã khai báo: frontend React/TypeScript, backend Node.js/TypeScript).
   Điều này cho trợ lý một ngữ cảnh cố định, rõ ràng nên output của nó bám vào đề bài thực tế thay vì các giả
   định chung chung.
2. **Phân rã yêu cầu.** Trợ lý được yêu cầu diễn đạt lại mỗi yêu cầu thành hành vi kiểm thử được và chỉ ra các
   điểm mơ hồ, ví dụ *"'Tuổi' đo từ ngày nhập kho hay năm sản xuất?"*, *"Hành động nên bị ghi đè hay giữ làm
   lịch sử?"*, *"'Real-time' là real-time đến mức nào?"*. Những câu hỏi này dẫn tới các quyết định rõ ràng được
   ghi ở trên (tuổi tính từ `stocked_at`; lịch sử append-only; polling 60 s với hướng nâng cấp SSE). Khi đề bài
   im lặng, giả định đã thống nhất được ghi lại kèm lý do và câu hỏi để khách xác nhận ở §1.1 (A1–A11), thay vì
   để ngầm trong thiết kế.
3. **Sinh phương án & phân tích đánh đổi.** Với mỗi lựa chọn lớn (Fastify vs NestJS vs Express, REST vs
   GraphQL, polling vs SSE vs WebSockets, lưu vs suy ra cờ aging), trợ lý liệt kê các phương án kèm ưu/nhược
   điểm; lựa chọn cuối cùng được đưa ra dựa trên quy mô của assignment và mục tiêu "đơn giản".
4. **Soạn thảo tài liệu.** Trợ lý tạo bản nháp đầu tiên của các sơ đồ Mermaid kiến trúc, ER và sequence, bảng
   API và danh mục metric observability, sau đó được chỉnh sửa cho chính xác và nhất quán.
5. **Vòng rà soát.** Trợ lý được yêu cầu phản biện bản nháp như một reviewer — tìm chỗ thiếu cô lập tenant, độ
   phủ index cho các mẫu lọc, rủi ro dữ liệu cũ và lỗ hổng observability. Điều này đã bổ sung, ví dụ, metric
   nghiệp vụ `aging_vehicles_without_action` và cảnh báo import bị cũ.

### 10.2 Các nguyên tắc kiểm soát

- **Con người quyết định mọi thứ:** output của AI được coi là đề xuất; không có gì được chấp nhận mà không đối
  chiếu với yêu cầu.
- **Tránh over-engineering:** các gợi ý như Kafka/event streaming, microservices, hoặc tầng cache (Redis) bị
  chủ động loại bỏ vì không hợp lý với khối lượng dữ liệu và quy mô team; chúng chỉ được ghi chú như lựa chọn
  tương lai.
- **Kiểm chứng thay vì tin tưởng:** các khẳng định kỹ thuật (ví dụ việc dùng index cho điều kiện khoảng
  `stocked_at`, hỗ trợ auto-instrumentation OpenTelemetry cho Fastify/Prisma) sẽ được kiểm chứng khi triển khai
  bằng integration test và bằng cách xem trace thật / kế hoạch `EXPLAIN`, không tin suông.
- **Không chia sẻ dữ liệu nhạy cảm:** chỉ đề bài công khai và các file của chính repository được đưa cho trợ
  lý; không có dữ liệu khách hàng hay đại lý thật.

### 10.3 Kế hoạch sử dụng ở các giai đoạn sau

Cùng thiết lập agent cấp repository (`ba` → `uiweb` → `reactjs` → `reviewer`) sẽ được dùng trong quá trình triển
khai để sinh khung code và test, với code do AI sinh phải qua lint, type-check, bộ test và code review của con
người trước khi merge.

---

## 11. Cải tiến trong tương lai

- SSE push cho cập nhật trực tiếp giữa nhiều manager (§5.4).
- Đồng bộ DMS theo lịch với change-data-capture thay cho export theo lô.
- Intelligence Phase 2: dự đoán số ngày để bán (I6), bản tóm tắt tuần bằng LLM (I7), và dữ liệu giá thị trường
  bên ngoài để so sánh giá của từng xe với thị trường.
- Ngưỡng aging cấu hình theo từng đại lý và nhiều mức (ví dụ 60 / 90 / 120 ngày).
- View cấp tập đoàn trên nhiều đại lý cho quản lý khu vực.
