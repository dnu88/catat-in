"""Tes pemilihan keeper + rencana merge kategori kembar.

Tidak menyentuh jaringan: fungsi murni (canonical_id, pick_keeper, plan_merges)
diuji langsung memakai baris sintetis yang meniru data produksi.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "merge_duplicate_categories.py"


def load_module():
    spec = importlib.util.spec_from_file_location("merge_duplicate_categories", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


m = load_module()


def row(category_id, name, user="user-1", is_default=True, created="2026-01-01T00:00:00Z"):
    return {
        "id": category_id,
        "user_id": user,
        "name": name,
        "is_default": is_default,
        "created_at": created,
    }


def test_canonical_id_menyamakan_nama_id_dan_en():
    assert m.canonical_id("Kartu Kredit") == m.canonical_id("Credit Card") == "credit_card"
    assert m.canonical_id("Investasi") == m.canonical_id("Investment") == "investment"
    assert m.canonical_id("Makan & Minum") == m.canonical_id("Food & Beverage")


def test_pick_keeper_memilih_default_lalu_terlama():
    older = row("cat-old", "Kartu Kredit", created="2026-01-01T00:00:00Z")
    newer = row("cat-new", "Credit Card", created="2026-03-01T00:00:00Z")
    assert m.pick_keeper([newer, older])["id"] == "cat-old"

    custom_default_false = row(
        "cat-custom", "Credit Card", is_default=False, created="2025-12-01T00:00:00Z"
    )
    # default menang walau lebih baru
    assert m.pick_keeper([custom_default_false, newer])["id"] == "cat-new"


def test_plan_merges_hanya_mengelompokkan_user_yang_sama():
    rows = [
        row("a1", "Kartu Kredit", user="user-1"),
        row("a2", "Credit Card", user="user-1"),
        row("b1", "Credit Card", user="user-2", created="2026-02-02T00:00:00Z"),
        row("c1", "Investment", user="user-1"),
    ]
    plan = m.plan_merges(rows)
    assert len(plan) == 1
    entry = plan[0]
    assert entry["user_id"] == "user-1"
    assert entry["canonical_id"] == "credit_card"
    assert entry["keeper"]["id"] == "a1"
    assert [dup["id"] for dup in entry["duplicates"]] == ["a2"]


def test_plan_merges_kosong_saat_tidak_ada_duplikat():
    rows = [
        row("a1", "Groceries"),
        row("a2", "Investment"),
        row("a3", "Salary", is_default=True, created="2026-01-05T00:00:00Z"),
    ]
    assert m.plan_merges(rows) == []
