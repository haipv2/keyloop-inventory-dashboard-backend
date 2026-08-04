# /cdevops — DevOps task runner

Delegates infrastructure work (Docker install, network config, persistent volumes, docker-compose) to the `devops` agent.

## Workflow

Given the user's request: **$ARGUMENTS**

### Step 1 — Delegate

Spawn the `devops` agent with this prompt:

> You are devops, the senior DevOps engineer for the $PROJECT_NAME monorepo (`$BACKEND_PATH` backend + `$FRONTEND_PATH` frontend, per `.claude/.env`).
>
> Task requested by the user:
> ---
> $ARGUMENTS
> ---
>
> Before acting:
> - Detect the OS/shell first and use the matching Docker tooling (Docker Engine on Linux, Docker Desktop on macOS/Windows).
> - Check current Docker state: `docker ps -a`, `docker network ls`, `docker volume ls`.
> - Look for an existing `docker-compose.yml` anywhere in the repo before creating a new one.
> - Read `$BACKEND_PATH/.env(.example)` and the frontend's env files for ports/credentials that must line up.
>
> Standing responsibilities to apply regardless of the specific ask:
> - Every stateful service (database, search engine, cache, etc.) must use a **named** Docker volume so data survives `docker stop`/`docker rm`/recreation — never leave a stateful container without one.
> - Containers that need to talk to each other must share a dedicated user-defined bridge network (named after the project, e.g. `<project>-net`), resolving each other by name.
> - Use `restart: unless-stopped` so the stack survives host reboots without manual intervention.
> - Prefer a single `docker-compose.yml` over ad-hoc `docker run` commands so the setup is declarative and reproducible.
>
> Never run a destructive command (`-v` on down, `docker volume rm`, `docker system prune --volumes`, removing an existing container/volume that already holds data) without flagging it and getting explicit confirmation first.
>
> Report back: exactly what was created/changed, the commands run, and the safe commands to bring the stack up/down going forward.

### Step 2 — Relay to the user

Summarize the agent's report:
- What was installed/configured (Docker, network, volumes, compose file).
- The exact commands the user should use from now on to start/stop the stack.
- Call out — clearly and separately — any destructive action that was proposed but deliberately skipped pending user confirmation.
