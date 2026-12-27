# Security incident: AI Studio export artifacts

**Date identified:** 2026-12-27
**Status:** LOCAL CLEANUP COMPLETE; EXTERNAL ROTATION AND HISTORY REMEDIATION BLOCKED

## Scope

Four files under `public/assets/aistudio/` were tracked AI Studio prompt/log exports. One export contained credential-like values of these types:

- Cloud API key material.
- JWT access-token material.
- Refresh-token material.
- Password assignment values.

No credential value is reproduced in this record. The values must be treated as compromised whether or not they were intended as test fixtures.

## Completed locally

- Removed the four inspected export files from the working tree.
- Added `/public/assets/aistudio/` to `.gitignore` so future exports are not tracked accidentally.
- Confirmed that the repository has GitHub authentication available for subsequent owner-approved Git operations.

## Required owner/provider actions

These actions cannot be performed from this checkout and are **BLOCKED**, not complete:

1. Identify the provider and owner account for each exposed credential type.
2. Revoke the exposed cloud API keys and rotate any affected service credentials.
3. Rotate affected account passwords and invalidate affected sessions/refresh tokens.
4. Verify that every old credential is rejected by the provider.
5. Coordinate with repository owners/collaborators before rewriting Git history. Remove the artifacts from all reachable history, fork copies, caches, releases, and public artifacts as applicable.
6. Run a complete-history secret scan and retain a redacted incident record with the rotation evidence.

Deleting a working-tree file does not revoke a credential or remove it from Git history. Do not mark this incident closed until items 1–6 have evidence.
