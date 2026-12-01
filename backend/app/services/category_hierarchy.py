"""Helper hierarki kategori dua tingkat (induk + sub).

Kategori di Supabase punya `parent_id` (null = induk). Mobile boleh mengirim
daftar kategori ke endpoint AI dengan bentuk datar lama ``{name, type}`` atau
dengan info hierarki ``{name, type, id, parent_id, parent_name}``. Modul ini
menjadi satu sumber kebenaran untuk:

1. mendeteksi apakah payload membawa hierarki (backward compatible: payload
   lama tanpa `parent_id`/`parent_name` tetap diperlakukan datar),
2. menyusun pohon dua tingkat untuk prompt AI (maks 50 sub per induk),
3. menurunkan induk efektif dari sub, termasuk saat aturan
   `merchant_category_rules` menunjuk sub-kategori.

Tidak ada akses database di sini: semua fungsi murni atas payload.
"""

from __future__ import annotations

import re

# Batas sub-kategori per induk yang dikirim ke model. Sisanya dipotong agar
# prompt tidak meledak untuk akun dengan ratusan sub-kategori.
MAX_SUBCATEGORIES_PER_PARENT = 50


def normalize_category_name(value: object) -> str:
    """Nama kategori dibandingkan case-insensitive dan tanpa spasi liar."""
    if not isinstance(value, str):
        return ""
    return re.sub(r"\s+", " ", value.strip()).casefold()


def _clean_text(value: object) -> str:
    return value.strip() if isinstance(value, str) else ""


def category_parent_ref(item: dict) -> tuple[str, str]:
    """Ambil referensi induk sebuah kategori: ``(parent_id, parent_name)``."""
    parent_id = _clean_text(item.get("parent_id"))
    parent_name = _clean_text(item.get("parent_name"))
    return parent_id, parent_name


def has_category_hierarchy(categories: list[dict] | None) -> bool:
    """True bila minimal satu kategori membawa `parent_id`/`parent_name` terisi."""
    for item in categories or []:
        if not isinstance(item, dict):
            continue
        parent_id, parent_name = category_parent_ref(item)
        if parent_id or parent_name:
            return True
    return False


def _category_entries(categories: list[dict] | None) -> list[dict]:
    """Normalisasi payload kategori jadi entri unik (nama pertama menang)."""
    entries: list[dict] = []
    seen: set[str] = set()
    for item in categories or []:
        if not isinstance(item, dict):
            continue
        name = _clean_text(item.get("name"))
        if not name:
            continue
        normalized = normalize_category_name(name)
        if not normalized or normalized in seen:
            continue
        seen.add(normalized)
        parent_id, parent_name = category_parent_ref(item)
        entries.append(
            {
                "id": _clean_text(item.get("id")) or None,
                "name": name,
                "type": _clean_text(item.get("type")) or None,
                "parent_id": parent_id or None,
                "parent_name": parent_name or None,
            }
        )
    return entries


def _resolve_parent_entry(
    entry: dict, by_id: dict[str, dict], by_name: dict[str, dict]
) -> dict | None:
    """Cari entri induk untuk sebuah sub-kategori, tanpa membentuk siklus."""
    parent_id = entry.get("parent_id")
    if parent_id:
        candidate = by_id.get(parent_id)
        if candidate is not None and candidate is not entry and not category_parent_ref(candidate)[0]:
            return candidate
    parent_name = entry.get("parent_name")
    if parent_name:
        candidate = by_name.get(normalize_category_name(parent_name))
        if (
            candidate is not None
            and candidate is not entry
            and not category_parent_ref(candidate)[0]
        ):
            return candidate
    return None


def build_category_tree(categories: list[dict] | None) -> list[dict]:
    """Susun pohon dua tingkat: induk + ``subcategories`` (maks 50 per induk).

    Setiap node berisi ``name``, ``type``, ``subcategories``, dan ``truncated``
    (jumlah sub yang dipotong karena melebihi batas). Sub yang induknya tidak
    ikut terkirim tetap tampil sebagai node akar dengan ``parent_label`` berisi
    referensi induk aslinya, supaya model tidak kehilangan kategori itu.
    """
    entries = _category_entries(categories)
    if not entries:
        return []

    by_id = {entry["id"]: entry for entry in entries if entry["id"]}
    by_name = {normalize_category_name(entry["name"]): entry for entry in entries}

    nodes: list[dict] = []
    node_by_entry: dict[int, dict] = {}
    for entry in entries:
        node = {
            "name": entry["name"],
            "type": entry["type"],
            "parent_id": None,
            "parent_name": None,
            "parent_label": None,
            "subcategories": [],
            "truncated": 0,
        }
        node_by_entry[id(entry)] = node
        nodes.append(node)

    for entry in entries:
        has_ref = bool(entry.get("parent_id") or entry.get("parent_name"))
        if not has_ref:
            continue
        node = node_by_entry[id(entry)]
        parent = _resolve_parent_entry(entry, by_id, by_name)
        if parent is None:
            # Induk tidak ada di payload: tetap kirim sebagai kategori akar,
            # lengkap dengan label induk aslinya.
            node["parent_label"] = entry.get("parent_name") or entry.get("parent_id")
            continue
        parent_node = node_by_entry[id(parent)]
        bucket = parent_node["subcategories"]
        if len(bucket) >= MAX_SUBCATEGORIES_PER_PARENT:
            parent_node["truncated"] += 1
            continue
        bucket.append(
            {
                "name": node["name"],
                "type": node["type"],
                "parent_id": parent["id"] or entry.get("parent_id"),
                "parent_name": parent["name"],
            }
        )

    # Buang node yang sudah dipindah menjadi sub-kategori.
    children_ids = {
        id(entry)
        for entry in entries
        if _resolve_parent_entry(entry, by_id, by_name) is not None
    }
    return [node for entry, node in zip(entries, nodes) if id(entry) not in children_ids]


def find_category(
    category: str | None, categories: list[dict] | None
) -> dict | None:
    """Cari entri kategori berdasarkan id lalu nama (case-insensitive)."""
    target = _clean_text(category)
    if not target:
        return None
    entries = _category_entries(categories)
    for entry in entries:
        if entry["id"] == target:
            return entry
    normalized = normalize_category_name(target)
    for entry in entries:
        if normalize_category_name(entry["name"]) == normalized:
            return entry
    return None


def derive_category_parent(
    category: str | None, categories: list[dict] | None
) -> dict | None:
    """Turunkan induk efektif dari sebuah sub-kategori.

    Kembalian ``{"parent_id", "parent_name"}`` atau ``None`` bila kategori itu
    induk/tidak dikenal/tidak punya referensi induk. Dipakai untuk aturan
    `merchant_category_rules` yang menyimpan sub-kategori.
    """
    entry = find_category(category, categories)
    if entry is None:
        return None
    parent_id, parent_name = entry["parent_id"], entry["parent_name"]
    if not parent_id and not parent_name:
        return None

    entries = _category_entries(categories)
    by_id = {item["id"]: item for item in entries if item["id"]}
    by_name = {normalize_category_name(item["name"]): item for item in entries}
    parent = _resolve_parent_entry(entry, by_id, by_name)
    if parent is not None:
        return {"parent_id": parent["id"], "parent_name": parent["name"]}
    return {"parent_id": parent_id, "parent_name": parent_name}


def resolve_merchant_rule_category(
    rule: dict | None, categories: list[dict] | None
) -> dict | None:
    """Kategori efektif sebuah aturan merchant, lengkap dengan induk turunan.

    Aturan lama menyimpan ``category_id``/``category_name`` yang boleh menunjuk
    sub-kategori. Saat aturan diterapkan/dikembalikan, induk diturunkan dari
    sub (tanpa perubahan skema DB). Aturan yang menunjuk induk atau kategori
    tak dikenal tetap memakai field aslinya dengan induk ``None``.
    """
    if not isinstance(rule, dict):
        return None
    category_id = _clean_text(rule.get("category_id")) or None
    category_name = _clean_text(
        rule.get("category_name") or rule.get("category")
    ) or None
    if not category_id and not category_name:
        return None

    entry = find_category(category_id or category_name, categories)
    if entry is not None:
        category_id = category_id or entry["id"]
        category_name = entry["name"]

    parent = derive_category_parent(category_id or category_name, categories)
    return {
        "category_id": category_id,
        "category_name": category_name,
        "parent_id": parent["parent_id"] if parent else None,
        "parent_name": parent["parent_name"] if parent else None,
        "is_subcategory": parent is not None,
    }
