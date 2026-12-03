#!/usr/bin/env bash
# Disposable PostgreSQL only. No fixed endpoint, no production credentials.
set -euo pipefail
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
migrations="$here/../../migrations"
candidate="$migrations/202612020001_receipt_category_guard.sql"
image=public.ecr.aws/supabase/postgres:17.11.0.018
# Explicit local socket bypasses DOCKER_HOST/DOCKER_CONTEXT; caller selects sudo if needed.
docker=(docker -H unix:///var/run/docker.sock)
if [[ ${LOCAL_DOCKER_SUDO:-0} == 1 ]]; then docker=(sudo -n "${docker[@]}"); fi
cid=$("${docker[@]}" run -d --pull=never --network=none --user postgres \
  --memory=768m --memory-swap=768m --shm-size=128m \
  --tmpfs /db:rw,size=384m,uid=100,gid=101,mode=0700 \
  --entrypoint sh "$image" -ec '
    initdb -D /db/data --no-locale -E UTF8 -A trust -U postgres
    exec postgres -D /db/data -c listen_addresses= -c unix_socket_directories=/db -c shared_buffers=64MB
  ')
cleanup() { "${docker[@]}" rm -f "$cid" >/dev/null; }
trap cleanup EXIT
psql=("${docker[@]}" exec -i "$cid" psql -X -q -v ON_ERROR_STOP=1 -h /db -U postgres -d postgres)
for ((i=0; i<80; i++)); do
  if "${psql[@]}" -Atc 'select 1' >/dev/null 2>&1; then break; fi
  sleep 0.25
done
"${psql[@]}" -Atc 'select version()'
run_file() {
  local out
  if ! out=$("${psql[@]}" < "$1" 2>&1); then
    printf 'FAIL %s\n%s\n' "${1##*/}" "$out" >&2
    return 1
  fi
  printf 'PASS %s\n' "${1##*/}"
  printf '%s\n' "$out" | awk '/NOTICE:.*PASS/ { print }'
}
run_file "$here/00_supabase_stubs.sql"
"${psql[@]}" -c "create type public.transaction_type as enum ('income','expense');"
for f in "$migrations"/20*.sql; do
  [[ "$f" != "$candidate" ]] || continue
  run_file "$f"
  if [[ ${f##*/} == 202606270001_transfer_transaction_type.sql ]]; then
    run_file "$here/06_production_shape.sql"
  fi
done
run_file "$here/05_supabase_default_grants.sql"
"${psql[@]}" -Atc "select 'transactions.type=' || udt_name from information_schema.columns where table_schema='public' and table_name='transactions' and column_name='type';"

if out=$("${psql[@]}" < "$here/70_assert_receipt_category_guard.sql" 2>&1); then
  printf 'FAIL prior RPC unexpectedly passed the guard assertions\n%s\n' "$out" >&2
  exit 1
elif [[ "$out" != *'ERROR:  guard accepted invalid category'* ]]; then
  printf 'FAIL wrong unguarded failure\n%s\n' "$out" >&2
  exit 1
fi
printf 'PASS RED: prior RPC accepted an archived receipt category\n'
[[ ${1:-} != --red-only ]] || exit 0

rpc_metadata() {
  "${psql[@]}" -Atc "select proowner, proacl, prosecdef, proconfig from pg_proc
    where oid = 'public.create_transaction_entry_v2(uuid,text,text,uuid,jsonb)'::regprocedure;"
}
baseline_metadata=$(rpc_metadata)
run_file "$candidate"
run_file "$candidate"
[[ -n "$baseline_metadata" && $(rpc_metadata) == "$baseline_metadata" ]] || {
  printf 'FAIL RPC owner, grants or security configuration changed\n' >&2
  exit 1
}
printf 'PASS RPC owner, grants and security configuration unchanged\n'
for f in "$here"/{20_assert_transaction_entry_v2,40_assert_rls,60_assert_edit_balance,70_assert_receipt_category_guard}.sql; do
  run_file "$f"
done
python3 "$here/76_assert_receipt_category_races.py" "${psql[@]}"
