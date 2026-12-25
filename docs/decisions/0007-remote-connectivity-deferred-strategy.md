# ADR 0007: Deferred Remote Connectivity Strategy (Phase 9)

- **Status:** Accepted
- **Date:** 2026-12-25

## Context
PrintSetu must support both local Wi-Fi and remote/internet job submission without exposing the Windows print service to the public internet or requiring inbound port forwarding on shop routers.

## Decision
1. **Sequencing:** Keep remote connectivity **after** the local-first MVP (Phases 0–8). Local printing must be proven rock-solid on physical hardware first.
2. **Transport direction:** When implemented in Phase 9, `PrintSetu.LocalService` will initiate **outbound-only authenticated connections** (evaluate WSS relay vs WebRTC DataChannel + TURN fallback).
3. **Security gate:** Requires a dedicated threat/cost review and external cellular-network testing before claiming remote printing is supported.
4. **Independence:** Cloud/relay outages must never block local Wi-Fi printing or local queue operations.

## Consequences
- De-risks v1 shop pilots while keeping the architecture cleanly extensible via outbound relay adapters.
