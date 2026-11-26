# Working on TAKI ONE

- Goal: consolidate the nine user-specified TAKI systems into one operational product, not a launcher-only demo.
- Read README, docs/SOURCE_IMPORT.md and docs/CODEX_IMPLEMENTATION_PROMPT.md before integration work.
- Never claim source inspection or integration unless verified. Imported snapshot is not working integration.
- Keep local trial explicitly labeled. Never substitute mock metrics for unavailable upstream data.
- Preserve provenance, lockfiles and licenses. Read nested source instructions before editing.
- Never commit .env, private keys, tokens, customer databases, backups or dependency caches.
- Use integer VND in the local trial. Preserve transactions, idempotency and optimistic versions for financial mutations. Failed commands must not leave audit/payment fragments.
- Do not disable tenant, origin, host or authentication checks. Local ADMIN_PASSWORD is not enterprise IAM.
- Run npm run check and npm test after backend changes. Build preview/atlas after design edits. Run real browser/integration tests when permitted and report limitations honestly.
- User requested GitHub publication. Publish to the requested owner's private repo after review and working auth. Do not overwrite unrelated repos or force-push.
