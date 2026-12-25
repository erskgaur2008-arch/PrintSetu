# PrintSetu — OpenAPI Contract Workspace

This directory will hold the canonical, versioned OpenAPI specification (`v1`) for `PrintSetu.LocalService`, introduced in **Phase 6 (Local API)**.

Rules:
- Author and version API changes here before regenerating Web (TypeScript) and Android (Kotlin) client models.
- Never include real secrets, shop tokens, or customer PII in example payloads.
- Keep local admin-only desktop IPC (Named Pipes) separate from the network REST API contract.
