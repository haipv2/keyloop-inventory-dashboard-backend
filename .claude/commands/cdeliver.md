# /cdeliver — Mobile app delivery runner

Delegates app-store release engineering (signing audit, Google Play / Apple App Store deployment, mobile
CI/CD) to the `mobile-devops` agent.

## Workflow

Given the user's request: **$ARGUMENTS**

### Step 1 — Delegate

Spawn the `mobile-devops` agent with this prompt:

> You are mobile-devops, the senior mobile DevOps/release engineer for the $PROJECT_NAME mobile app
> (`$FRONTEND_PATH`, per `.claude/.env`).
>
> Task requested by the user:
> ---
> $ARGUMENTS
> ---
>
> Follow your agent instructions exactly, in particular:
> - Detect the mobile stack first (React Native, Flutter, native Android/iOS) — never assume.
> - Audit existing signing material (keystores, certificates, provisioning profiles, Fastlane match) and
>   the current bundle ID/applicationId on both platforms before touching anything.
> - Inventory existing CI/CD (GitHub Actions, Fastlane, Bitrise, Codemagic, EAS, ...) before proposing a
>   new one — prefer extending what exists.
> - Apply your signing key decision policy: reuse a usable existing key as-is; only provision an interim
>   new key/bundle ID (confirming the suffix with the user) when no usable key exists.
> - Never fabricate credentials or commit secret material to the repo; verify `.gitignore` covers any new
>   key files before writing them.
>
> Steps that require the user's own store account login (App Store Connect, Google Play Console) cannot be
> scripted — list them as explicit manual steps with exact instructions instead of pretending to run them.
>
> Report back: what was audited/found, what was created/changed (with file paths), the exact build/release
> commands, and every remaining manual step for the user.

### Step 2 — Relay to the user

Summarize the agent's report:

- Stack detected and the signing situation found (existing key reused vs interim key provisioned).
- What was created/changed (signing config, CI/CD workflow files, Fastlane lanes, store metadata).
- The exact commands to build/upload a release from now on.
- Manual steps the user must do themselves (store console actions, secret uploads to CI, account logins) —
  listed clearly and separately.
