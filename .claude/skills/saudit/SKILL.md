---
name: saudit
description: Audits code for OWASP Top 10 vulnerabilities, hardcoded secrets, and authentication/authorization/injection gaps. Read-only — produces a findings report, does not auto-fix. Use when the user asks for a security audit, vulnerability scan, secrets check, or OWASP review.
---

# /saudit — OWASP Top 10, secrets, auth, and injection audit

## Workflow

Given the scope: the path/service the user named, or empty for the current diff

### Step 1 — Determine scope

Default to the current working tree diff (`git diff`, then `git diff --staged`) if no scope was given;
otherwise scan the named path/service. Give extra weight to code in KYC/verification, order creation, and
payout/settlement paths per `.claude/PROJECT.md` — these carry compliance exposure beyond typical code.

### Step 2 — Secrets scan

Grep for hardcoded credentials, API keys, tokens, and connection strings in source (not just `.env` files);
confirm `.env`/credential files are gitignored and not committed; check for secrets accidentally logged.

### Step 3 — OWASP Top 10 checklist, mapped to real code

For each, check actual code paths rather than reasoning abstractly:
- **Injection** — SQL/NoSQL/OS command/LDAP, especially any raw query building or string-concatenated shell
  calls.
- **Broken authentication** — session/token handling, password/credential storage, MFA bypass paths.
- **Sensitive data exposure** — PII/financial data in logs, unencrypted transport/storage, overly verbose error
  responses.
- **Broken access control** — missing authorization checks on endpoints, especially ops-portal actions that
  should be role-gated (approve/reject orders, trigger payouts).
- **Security misconfiguration** — default credentials, debug endpoints left enabled, permissive CORS.
- **XSS** — unescaped user input rendered in the frontend.
- **Insecure deserialization** — untrusted input passed to deserializers.
- **Vulnerable components** — check manifest/lockfile versions for known-vulnerable dependencies.
- **Insufficient logging/monitoring** — whether compliance-relevant actions (KYC decisions, payout approvals)
  are actually audit-logged.

### Step 4 — Report

Findings ranked by severity (**Critical / High / Medium / Low**), each with `file:line`, the concrete exploit
scenario, and a remediation suggestion. Do not modify files; if the user wants a fix applied, confirm first and
respect the backend write-access gating in `CLAUDE.md`.
