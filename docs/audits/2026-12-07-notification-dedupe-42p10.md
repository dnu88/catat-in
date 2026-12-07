# Notification dedupe was silently dead (42P10) — 2026-12-07

## Symptom

Weekly-summary cron (`backend/scripts/generate_weekly_notifications.py`) reported
`CREATED 0 ... status=skipped` even though the user had 18 transactions in the window and
`weekly_summary_enabled = true`.

## Root cause

`app/services/notification_service.py::create_notification()` inserted with:

```python
client.table("notifications")
      .upsert(payload, on_conflict="user_id,dedupe_key")
      .select("*")
      .limit(1)          # ← AttributeError on SyncQueryRequestBuilder
      .execute()
```

`except Exception: pass` swallowed both defects:

1. `.limit()` is not available on the postgrest builder returned by `upsert()` →
   `AttributeError`.
2. Even without `.limit()`, `on_conflict="user_id,dedupe_key"` fails with Postgres
   `42P10 — there is no unique or exclusion constraint matching the ON CONFLICT
   specification`, because `supabase/migrations/202606100001_notifications.sql` creates a
   **partial** index (`where dedupe_key is not null`) and PostgREST cannot pass an index
   predicate for inference.

Effect: every `create_notification()` call that passed a `dedupe_key` returned `None`.
That covers weekly summary, budget threshold, AI insight and bill reminders — i.e. the
whole notification pipeline, not just this cron.

## Fix

Dedupe is now an explicit pre-check + plain insert:

1. `select("id").eq("user_id", user_id).eq("dedupe_key", key).limit(1)` → return `None` if a
   row already exists.
2. `insert(payload).select("*")` otherwise.

The partial unique index still guards against a concurrent double insert (the loser hits
`23505`, is caught, and the function returns `None`), so `on_conflict` is no longer needed.

## Verification

- `pytest tests/test_notification_service.py` → 21 passed (new: dedupe-row-exists,
  insert-conflict, no-dedupe-key paths).
- Full backend suite → 335 passed.
- Production: patched the running container, re-ran
  `docker exec kaswise-backend-production python3 scripts/generate_weekly_notifications.py`
  → `CREATED 1 ... status=created` (`weekly_summary:...:2026-W50`); re-running the same
  command afterwards returns `skipped`, so dedupe is idempotent.
