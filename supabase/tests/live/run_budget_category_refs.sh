#!/usr/bin/env bash
# Disposable PostgreSQL reconstruction (no network, hosted DB, or credentials).
# From repo root: PG_BIN=/path/to/postgres/bin bash supabase/tests/live/run_budget_category_refs.sh
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../../.."
pg_bin="${PG_BIN:?set PG_BIN to the local PostgreSQL bin directory}"
psql_bin="${PSQL_BIN:-psql}"
work="$(mktemp -d "$PWD/.budget-category-pg.XXXXXXXX")"
socket="@kaswise-${work##*.}-$UID-$$"
cleanup() {
  "$pg_bin/pg_ctl" -D "$work/data" -m immediate -w stop >/dev/null 2>&1 || true
  rm -rf -- "$work"
}
trap cleanup EXIT

init_args=()
if [[ -n "${PG_SHARE:-}" ]]; then init_args+=(-L "$PG_SHARE"); fi
"$pg_bin/initdb" "${init_args[@]}" -D "$work/data" --auth=trust --encoding=UTF8 --no-locale >"$work/init.log" 2>&1 || {
  cat "$work/init.log" >&2; exit 1;
}
"$pg_bin/pg_ctl" -D "$work/data" -l "$work/server.log" -o "-c listen_addresses='' -k $socket" -w start || {
  cat "$work/server.log" >&2; exit 1;
}
pg() { env -i HOME="$HOME" PATH="$PATH" "$psql_bin" -X -h "$socket" -p 5432 -U "$(id -un)" -d postgres -v ON_ERROR_STOP=1 "$@"; }
apply() {
  pg -q -f "$1" >"$work/apply.log" 2>&1 || { cat "$work/apply.log" >&2; exit 1; }
  printf 'PASS %s\n' "$1"
}

pg -Atc 'select version()'
apply supabase/tests/live/00_supabase_stubs.sql
# The legacy bootstrap introduced the enum. Create just the enum before the
# audited shape adjustment, not the conflicting legacy tables/policies.
pg -qc "create type public.transaction_type as enum ('income','expense')"
for migration in supabase/migrations/{202605060001*,202605200001*,202605210001*,202605210002*,202605290001*,202605290002*,202606010001*,202606120001*}; do
  apply "$migration"
done
apply supabase/tests/live/06_production_shape.sql
for migration in supabase/migrations/{202606270001*,202610020001*,202611280001*,202611280002*,202611300001*}; do
  apply "$migration"
done
apply supabase/tests/live/05_supabase_default_grants.sql
migration=supabase/migrations/202612020002_household_budget_category_refs.sql
apply "$migration"
apply "$migration"
pg -f supabase/tests/live/budget_category_refs_assertions.sql
pg -f supabase/tests/live/20_assert_transaction_entry_v2.sql
