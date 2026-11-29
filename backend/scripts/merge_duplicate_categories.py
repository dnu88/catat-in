#!/usr/bin/env python3
"""Gabungkan baris kategori kembar (nama id vs en) per user.

Latar: seed lama menulis label Indonesia ("Kartu Kredit"), seed baru menulis
label Inggris ("Credit Card"). User yang melewati dua versi bisa punya dua baris
untuk satu kategori kanonik, sehingga picker & "Kelola budget" menampilkan
entri ganda. Mobile sekarang menyembunyikan duplikat saat membaca daftar, tetapi
data mentahnya tetap perlu dirapikan agar budget/envelope dan laporan tidak
memilih baris yang berbeda.

Sifat skrip: **read-only secara default** (dry-run). Untuk menulis:

    python3 merge_duplicate_categories.py --execute \
        --backup-out /path/di/luar/repo/categories-backup.json

Yang dilakukan saat --execute:
1. backup penuh tabel `categories` + kolom referensi yang disentuh;
2. pilih "keeper" per (user, canonical id): baris `is_default` lebih dulu,
   lalu baris terlama (transaksi lama biasanya menunjuk baris ini);
3. re-point referensi duplikat ke keeper: `transactions.category_id`,
   `budget_envelopes.parent_category_id` (bila tabel/kolom ada);
4. re-point `transactions.kategori` (teks) ke nama keeper bila ekuivalen;
5. **tidak menghapus baris** kecuali `--delete-duplicates` diberikan eksplisit;
6. tulis file rollback JSON berisi semua perubahan id.

Tanpa `--execute`, skrip hanya melaporkan rencana per user (aman dijalankan
terhadap produksi untuk melihat dampaknya).
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any

try:  # pragma: no cover - import guard supaya tes unit tidak butuh supabase
    from supabase import create_client
except Exception:  # pragma: no cover
    create_client = None  # type: ignore

# Kanonik: nama (lowercase) -> id kanonik. Cermin dari category-taxonomy.ts
CANONICAL_ALIASES: dict[str, str] = {
    "credit card": "credit_card",
    "kartu kredit": "credit_card",
    "food & beverage": "food_beverage",
    "makan & minum": "food_beverage",
    "makanan & minuman": "food_beverage",
    "groceries": "groceries",
    "belanja bulanan": "groceries",
    "household & personal care": "household_personal_care",
    "kebutuhan rumah & pribadi": "household_personal_care",
    "personal shopping": "personal_shopping",
    "belanja pribadi": "personal_shopping",
    "transport": "transport",
    "transportasi": "transport",
    "bills": "bills",
    "tagihan": "bills",
    "health": "health",
    "kesehatan": "health",
    "entertainment": "entertainment",
    "hiburan": "entertainment",
    "education": "education",
    "pendidikan": "education",
    "investment": "investment",
    "investasi": "investment",
    "sport": "sport",
    "olahraga": "sport",
    "gifts & donations": "gifts_donations",
    "hadiah & donasi": "gifts_donations",
    "other expenses": "other_expenses",
    "lainnya": "other_expenses",
    "salary": "salary",
    "gaji": "salary",
    "bonus": "bonus",
    "freelance": "freelance",
}


def canonical_id(name: str | None) -> str:
    key = (name or "").strip().lower()
    return CANONICAL_ALIASES.get(key, key)


def pick_keeper(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Pilih baris yang dipertahankan: default dulu, lalu yang paling tua."""
    return sorted(
        rows,
        key=lambda row: (
            0 if row.get("is_default") else 1,
            row.get("created_at") or "",
        ),
    )[0]


def plan_merges(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Bangun rencana merge: keeper + daftar baris duplikat per user."""
    by_user: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        by_user[str(row.get("user_id"))].append(row)

    plan: list[dict[str, Any]] = []
    for user_id, user_rows in by_user.items():
        grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for row in user_rows:
            grouped[canonical_id(row.get("name"))].append(row)
        for canonical, duplicates in grouped.items():
            if len(duplicates) < 2:
                continue
            keeper = pick_keeper(duplicates)
            losers = [row for row in duplicates if row["id"] != keeper["id"]]
            plan.append(
                {
                    "user_id": user_id,
                    "canonical_id": canonical,
                    "keeper": keeper,
                    "duplicates": losers,
                }
            )
    return plan


def _select_all(supabase: Any, table: str, columns: str = "*") -> list[dict[str, Any]]:
    response = supabase.table(table).select(columns).execute()
    return list(response.data or [])


def _table_exists(supabase: Any, table: str) -> bool:
    try:
        supabase.table(table).select("id").limit(1).execute()
        return True
    except Exception:
        return False


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--execute", action="store_true", help="tulis perubahan")
    parser.add_argument(
        "--delete-duplicates",
        action="store_true",
        help="hapus baris duplikat setelah semua referensi dipindah (default: tidak)",
    )
    parser.add_argument("--backup-out", help="path file backup/rollback JSON")
    parser.add_argument("--limit-users", type=int, default=0)
    args = parser.parse_args(argv)

    url = os.environ.get("SUPABASE_URL")
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        print("Set SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY lebih dulu.", file=sys.stderr)
        return 2
    if create_client is None:  # pragma: no cover
        print("supabase-py belum terpasang.", file=sys.stderr)
        return 2

    supabase = create_client(url, key)
    categories = _select_all(supabase, "categories")
    plan = plan_merges(categories)
    if args.limit_users:
        seen: list[str] = []
        for entry in plan:
            if entry["user_id"] not in seen:
                seen.append(entry["user_id"])
        allowed = set(seen[: args.limit_users])
        plan = [entry for entry in plan if entry["user_id"] in allowed]

    affected_users = {entry["user_id"] for entry in plan}
    affected_duplicates = sum(len(entry["duplicates"]) for entry in plan)
    print(f"Kategori kembar ditemukan: {len(plan)} grup / {affected_users.__len__()} user")
    print(f"Baris duplikat yang akan digabung: {affected_duplicates}")
    for entry in plan:
        names = ", ".join(
            f"{row['name']} ({row['id'][:8]})" for row in [entry["keeper"], *entry["duplicates"]]
        )
        print(f"  - user {entry['user_id'][:8]} · {entry['canonical_id']}: {names} → keeper {entry['keeper']['name']}")

    if not args.execute:
        print("\nDRY-RUN: tidak ada perubahan. Tambahkan --execute untuk menulis.")
        return 0

    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    backup_path = args.backup_out or f"merge-duplicate-categories-{stamp}.json"
    backup: dict[str, Any] = {
        "generated_at": stamp,
        "categories": categories,
        "plan": plan,
        "changes": [],
    }

    has_envelopes = _table_exists(supabase, "budget_envelopes")
    repointed = 0
    renamed = 0
    for entry in plan:
        keeper = entry["keeper"]
        for duplicate in entry["duplicates"]:
            duplicate_id = duplicate["id"]
            keeper_id = keeper["id"]

            tx_rows = (
                supabase.table("transactions")
                .select("id")
                .eq("category_id", duplicate_id)
                .execute()
                .data
                or []
            )
            if tx_rows:
                supabase.table("transactions").update({"category_id": keeper_id}).eq(
                    "category_id", duplicate_id
                ).execute()
                repointed += len(tx_rows)
                backup["changes"].append(
                    {
                        "table": "transactions",
                        "column": "category_id",
                        "from": duplicate_id,
                        "to": keeper_id,
                        "rows": [row["id"] for row in tx_rows],
                    }
                )

            if has_envelopes:
                env_rows = (
                    supabase.table("budget_envelopes")
                    .select("id")
                    .eq("parent_category_id", duplicate_id)
                    .execute()
                    .data
                    or []
                )
                if env_rows:
                    supabase.table("budget_envelopes").update(
                        {"parent_category_id": keeper_id}
                    ).eq("parent_category_id", duplicate_id).execute()
                    repointed += len(env_rows)
                    backup["changes"].append(
                        {
                            "table": "budget_envelopes",
                            "column": "parent_category_id",
                            "from": duplicate_id,
                            "to": keeper_id,
                            "rows": [row["id"] for row in env_rows],
                        }
                    )

            text_rows = (
                supabase.table("transactions")
                .select("id,kategori")
                .eq("kategori", duplicate["name"])
                .eq("user_id", entry["user_id"])
                .execute()
                .data
                or []
            )
            if text_rows:
                supabase.table("transactions").update({"kategori": keeper["name"]}).eq(
                    "kategori", duplicate["name"]
                ).eq("user_id", entry["user_id"]).execute()
                renamed += len(text_rows)
                backup["changes"].append(
                    {
                        "table": "transactions",
                        "column": "kategori",
                        "from": duplicate["name"],
                        "to": keeper["name"],
                        "rows": [row["id"] for row in text_rows],
                    }
                )

            if args.delete_duplicates:
                supabase.table("categories").delete().eq("id", duplicate_id).execute()
                backup["changes"].append(
                    {"table": "categories", "deleted": duplicate_id, "kept": keeper_id}
                )

    with open(backup_path, "w", encoding="utf-8") as handle:
        json.dump(backup, handle, indent=2, default=str)
    print(f"\nSelesai. referensi dipindah: {repointed}, teks kategori dirapikan: {renamed}")
    print(f"Backup/rollback: {backup_path}")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
