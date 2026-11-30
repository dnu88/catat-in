#!/usr/bin/env python3
"""Backfill `category_id` (dan induk) untuk transaksi lama yang masih kosong.

Masalah: 188 dari 364 transaksi produksi punya teks `kategori` yang benar tapi
`category_id` NULL (51,6%), sehingga hierarki, laporan per induk, dan aturan
merchant tidak bisa memakainya.

Sifat: **dry-run default**. Untuk menulis:

    python3 backfill_category_hierarchy.py --execute --backup-out /path/backup.json

Aturan:
- memakai pemetaan kanonik yang sama dengan `category-taxonomy.ts` (id/en);
- guard tipe: transaksi `income` tidak pernah dipetakan ke kategori `expense`
  (dan sebaliknya);
- bila user belum punya kategori yang cocok: pemasukan → `other_income`
  (Pemasukan Lainnya), pengeluaran → `other_expenses`; bila keduanya tidak ada,
  baris dibiarkan dan dilaporkan (tidak menebak, tidak membuat kategori);
- saat `--execute`, `transactions.category_parent_id` diisi otomatis oleh
  trigger `set_transaction_category_parent` (migrasi 202611300001).
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone

try:
    import urllib.error
    import urllib.request
except ImportError:  # pragma: no cover
    sys.exit("Python tanpa urllib?")

ALIASES: dict[str, str] = {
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
    "other income": "other_income",
    "pemasukan lainnya": "other_income",
    "salary": "salary",
    "gaji": "salary",
    "bonus": "bonus",
    "freelance": "freelance",
}

FALLBACK = {"income": "other_income", "expense": "other_expenses"}


def canonical(name: str | None) -> str:
    return ALIASES.get((name or "").strip().lower(), (name or "").strip().lower())


def plan_row(tx: dict, categories_by_canonical: dict[str, list[dict]]) -> dict | None:
    """Pilih kategori target untuk satu transaksi (None = biarkan kosong)."""
    kind = "income" if tx.get("type") == "income" else "expense"
    target_canonical = canonical(tx.get("kategori"))
    candidates = categories_by_canonical.get(target_canonical, [])
    # guard tipe: hanya kategori dengan tipe sama
    typed = [c for c in candidates if (c.get("type") or kind) == kind]
    if typed:
        return {"category_id": typed[0]["id"], "name": typed[0]["name"], "via": "nama"}

    fallback = categories_by_canonical.get(FALLBACK[kind], [])
    typed_fallback = [c for c in fallback if (c.get("type") or kind) == kind]
    if typed_fallback:
        return {
            "category_id": typed_fallback[0]["id"],
            "name": typed_fallback[0]["name"],
            "via": "fallback",
        }
    return None


def _request(url: str, key: str, method: str = "GET", body: dict | None = None):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json"}
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(request) as response:
        payload = response.read()
        return json.loads(payload) if payload else None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--execute", action="store_true")
    parser.add_argument("--backup-out")
    args = parser.parse_args(argv)

    url = os.environ.get("SUPABASE_URL")
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        print("Butuh SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY", file=sys.stderr)
        return 2
    base = url.rstrip("/") + "/rest/v1"

    categories = _request(
        f"{base}/categories?select=id,user_id,name,type,parent_id,is_archived", key
    ) or []
    transactions = _request(
        f"{base}/transactions?category_id=is.null&select=id,user_id,kategori,type,tanggal", key
    ) or []
    print(f"Transaksi tanpa category_id: {len(transactions)} dari {len(categories)} kategori user")

    by_user: dict[str, dict[str, list[dict]]] = defaultdict(lambda: defaultdict(list))
    for category in categories:
        if category.get("is_archived"):
            continue
        by_user[category["user_id"]][canonical(category["name"])].append(category)

    planned: list[dict] = []
    unmapped: list[dict] = []
    for tx in transactions:
        mapping = plan_row(tx, by_user.get(tx["user_id"], {}))
        if not mapping:
            unmapped.append(tx)
            continue
        planned.append({**tx, **mapping})

    via = Counter(row["via"] for row in planned)
    print(f"Akan diisi: {len(planned)} (nama={via.get('nama', 0)}, fallback={via.get('fallback', 0)})")
    print(f"Tidak terpetakan: {len(unmapped)}")
    for row in unmapped[:10]:
        print(f"  ! {row['id'][:8]} user {row['user_id'][:8]} '{row['kategori']}' ({row['type']})")

    if not args.execute:
        print("\nDRY-RUN: tidak ada perubahan. Tambahkan --execute untuk menulis.")
        return 0

    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    backup_path = args.backup_out or f"backfill-category-{stamp}.json"
    with open(backup_path, "w", encoding="utf-8") as handle:
        json.dump({"generated_at": stamp, "rows": planned, "unmapped": unmapped}, handle, indent=1)

    updated = 0
    failed = 0
    for row in planned:
        try:
            _request(
                f"{base}/transactions?id=eq.{row['id']}",
                key,
                method="PATCH",
                body={"category_id": row["category_id"]},
            )
            updated += 1
        except urllib.error.HTTPError as error:  # pragma: no cover
            failed += 1
            if failed <= 5:
                print(f"  gagal {row['id'][:8]}: {error.code} {error.read()[:120]}")

    print(f"Terisi: {updated}, gagal: {failed}, tidak terpetakan: {len(unmapped)}")
    print(f"Backup/rollback: {backup_path}")
    return 0 if failed == 0 else 1


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
