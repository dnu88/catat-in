"""Exercise receipt/archive ordering on the runner's private PostgreSQL socket."""

import subprocess
import sys
import time

PSQL = [*sys.argv[1:], "-At"]
OWNER = "70000000-0000-0000-0000-000000000001"
WALLET = "70000000-0000-0000-0000-000000000002"
CATEGORIES = [f"70000000-0000-0000-0000-00000000000{i}" for i in range(3, 7)]
REQUESTS = [f"70000000-0000-0000-0000-00000000000{i}" for i in range(7, 10)]
AUTH = f"""
set request.jwt.claim.sub = '{OWNER}';
set request.jwt.claim.role = 'authenticated';
set role authenticated;
set statement_timeout = '15s';
set idle_in_transaction_session_timeout = '20s';
"""


def run(sql):
    return subprocess.run(
        [*PSQL, "-c", sql], check=True, capture_output=True, text=True, timeout=5
    ).stdout.strip()


def wait_for(sql, label):
    end = time.monotonic() + 8
    while time.monotonic() < end:
        if run(sql) == "t":
            return
        time.sleep(0.10)
    raise AssertionError(f"did not observe {label}")


def save(category, request):
    return f"""
    select id::text || ':' || category_id::text
    from public.create_transaction_entry_v2('{request}', 'receipt', 'personal', null,
      jsonb_build_array(jsonb_build_object('wallet_id', '{WALLET}', 'amount', 20,
        'category', 'Image category', 'category_id', '{category}',
        'date', '2026-12-01', 'input_type', 'image')));
    """


def archive(category):
    return f"update public.categories set is_archived = true where id = '{category}';"


def race(first, next_sql, check_next):
    # Hold the first transaction open. Inspect the exact lock dependency before
    # releasing it; a sleep or the contender's elapsed time alone is not proof.
    with subprocess.Popen(
        PSQL, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
    ) as holder:
        try:
            holder.stdin.write(
                f"set application_name = 'receipt_holder';\n{AUTH}\nbegin;\n{first}\nselect 'holder ready';\n"
            )
            holder.stdin.flush()
            wait_for(
                """select exists (select 1 from pg_stat_activity where application_name = 'receipt_holder'
                   and state = 'idle in transaction' and query = 'select ''holder ready'';');""",
                "holder readiness",
            )
            with subprocess.Popen(
                [*PSQL, "-c", f"set application_name = 'receipt_contender'; {AUTH} {next_sql}"],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            ) as contender:
                try:
                    wait_for(
                        """select exists (select 1 from pg_stat_activity h cross join pg_stat_activity c
                           where h.application_name = 'receipt_holder' and c.application_name = 'receipt_contender'
                             and h.pid = any (pg_blocking_pids(c.pid)));""",
                        "contender blocked by holder",
                    )
                    holder_out, holder_err = holder.communicate("commit;\n", timeout=5)
                    assert holder.returncode == 0, (holder_out, holder_err)
                    out, err = contender.communicate(timeout=5)
                    check_next(contender.returncode, out.strip(), err, holder_out)
                finally:
                    if contender.poll() is None:
                        contender.kill()
        finally:
            if holder.poll() is None:
                holder.kill()


def archive_won(code, out, err, holder_out):
    assert code != 0 and "ENTRY_INVALID_RECEIPT_CATEGORY:" in err, (code, out, err)
    assert run(f"select count(*) from public.transactions where user_id = '{OWNER}';") == "0"
    assert run(f"select count(*) from public.transaction_entry_operations where user_id = '{OWNER}';") == "0"
    assert run(f"select balance from public.wallets where id = '{WALLET}';") == "100.00"
    print("PASS C6: archive-first blocks receipt, then rejects with no transaction, operation, or debit")


def receipt_won(code, out, err, holder_out):
    assert code == 0, (code, out, err)
    row_id, category_id = holder_out.splitlines()[0].split(":")
    assert category_id == CATEGORIES[1], holder_out
    assert run(f"select category_id from public.transactions where id = '{row_id}';") == category_id
    assert run(f"select is_archived from public.categories where id = '{category_id}';") == "t"
    assert run(f"select balance from public.wallets where id = '{WALLET}';") == "80.00"
    print("PASS C7: receipt-first blocks archive until commit; saved receipt survives archive")


def replay_won(code, out, err, holder_out):
    assert code == 0, (code, out, err)
    row_id, original_id = holder_out.splitlines()[0].split(":")
    assert original_id == CATEGORIES[2], holder_out
    assert out == f"{row_id}:{CATEGORIES[3]}", (out, holder_out)
    assert run(f"select category_id from public.transactions where id = '{row_id}';") == CATEGORIES[3]
    assert run(f"select count(*) from public.transactions where user_id = '{OWNER}';") == "2"
    assert run(f"select count(*) from public.transaction_entry_operations where user_id = '{OWNER}';") == "2"
    assert run(f"select balance from public.wallets where id = '{WALLET}';") == "60.00"
    print("PASS C8: concurrent same-request loser replays reconciled row after claim wait; no duplicate debit")


def main():
    values = ",".join(
        f"('{category}', '{OWNER}', 'Race category {n}', 'expense')"
        for n, category in enumerate(CATEGORIES)
    )
    run(f"""
    insert into auth.users (id, email) values ('{OWNER}', 'receipt-race@example.test');
    insert into public.wallets (id, user_id, name, type, balance)
      values ('{WALLET}', '{OWNER}', 'Race wallet', 'cash', 100);
    insert into public.categories (id, user_id, name, type) values {values};
    """)
    race(archive(CATEGORIES[0]), save(CATEGORIES[0], REQUESTS[0]), archive_won)
    race(save(CATEGORIES[1], REQUESTS[1]), archive(CATEGORIES[1]), receipt_won)
    race(
        save(CATEGORIES[2], REQUESTS[2])
        + f"update public.transactions set category_id = '{CATEGORIES[3]}' where category_id = '{CATEGORIES[2]}';"
        + archive(CATEGORIES[2]),
        save(CATEGORIES[2], REQUESTS[2]),
        replay_won,
    )


if __name__ == "__main__":
    main()
