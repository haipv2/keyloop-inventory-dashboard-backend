# RUN.md

Concrete, verified commands for running this project. Full instructions: [README.md](README.md).

## Status (2026-11-26)

| Side     | Path        | Stack                                         | State |
|----------|-------------|-----------------------------------------------|-------|
| Backend  | `backend/`  | Node.js 22, TypeScript, Fastify 5, Prisma 6, PostgreSQL 16 | Implemented (npm, `package-lock.json`) |
| Frontend | `frontend/` | React, TypeScript (planned)                   | Not scaffolded — client stubbed by `docs/openapi.json`, `backend/examples/smoke.sh`, `backend/examples/requests.http` |

## Whole stack (Docker)

```bash
docker compose up -d --build                 # db (host port 5440) + migrate/seed + api (port 3000)
./backend/examples/smoke.sh                  # end-to-end checks
OTEL_EXPORTER_OTLP_ENDPOINT=http://alloy:4318 docker compose --profile observability up -d
                                             # + Grafana :3001 (logs+traces+metrics), Loki :3100, Tempo :3200,
                                             #   Alloy :12345 (OTLP :4318), Jaeger :16686, Prometheus :9090
docker compose down
```

## Backend — `backend/`

```bash
cd backend
npm ci && npx prisma generate
cp .env.example .env
npm run dev            # needs Postgres: `docker compose up -d db migrate`
npm run typecheck
npm test               # unit + integration (Testcontainers → Docker required)
npm run build && npm start
```
