"""Prompt AI + turunan induk untuk kategori dua tingkat (induk + sub).

Latar: kategori dua tingkat sudah live. Mobile boleh mengirim daftar kategori
datar lama ``{name, type}`` atau berhierarki
``{id, name, type, parent_id, parent_name}``. Backend harus:

- merender pohon induk + sub (maks 50 sub per induk) ke prompt teks & struk,
- tetap render datar byte-identik untuk payload lama (tanpa
  `parent_id`/`parent_name`),
- menolak kategori di luar daftar -> "other" + `category_suggestion`,
- menurunkan induk dari sub untuk aturan `merchant_category_rules`, tanpa
  perubahan skema DB.
"""

import asyncio
import json

import pytest

from app.core.config import settings
from app.services import ai_service
from app.services.category_hierarchy import (
    MAX_SUBCATEGORIES_PER_PARENT,
    build_category_tree,
    derive_category_parent,
    has_category_hierarchy,
    resolve_merchant_rule_category,
)

HIER_CATEGORIES = [
    {"id": "p-food", "name": "Makan & Minum", "type": "expense", "parent_id": None},
    {
        "id": "s-coffee",
        "name": "Kopi & Teh",
        "type": "expense",
        "parent_id": "p-food",
        "parent_name": "Makan & Minum",
    },
    {
        "id": "s-eatout",
        "name": "Makan di Luar",
        "type": "expense",
        "parent_id": "p-food",
        "parent_name": "Makan & Minum",
    },
    {"id": "p-transport", "name": "Transportasi", "type": "expense"},
    {
        "id": "s-ojek",
        "name": "Ojek Online",
        "type": "expense",
        "parent_id": "p-transport",
        "parent_name": "Transportasi",
    },
    {"id": "p-other", "name": "Lainnya", "type": "expense"},
]

FLAT_CATEGORIES = [
    {"name": "Makan & Minum", "type": "expense"},
    {"name": "Kopi & Teh", "type": "expense"},
    {"name": "Transportasi", "type": "expense"},
    {"name": "Lainnya", "type": "expense"},
]


def _run(coro):
    return asyncio.run(coro)


def _patch_deepseek(monkeypatch, payload: str) -> dict:
    captured = {}

    async def fake_extract(system_prompt, user_text):
        captured["system_prompt"] = system_prompt
        captured["user_text"] = user_text
        return payload

    monkeypatch.setattr(settings, "DEEPSEEK_API_KEY", "sk-test", raising=False)
    monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", None, raising=False)
    monkeypatch.setattr(settings, "ZAI_OCR_API_KEY", None, raising=False)
    monkeypatch.setattr(ai_service, "_deepseek_extract_json", fake_extract)
    return captured


def _tx(category: str, **overrides) -> dict:
    base = {
        "type": "expense",
        "amount": 25000,
        "category": category,
        "merchant": None,
        "note": None,
        "wallet_hint": None,
        "date": "today",
        "confidence": 0.9,
    }
    base.update(overrides)
    return base


class TestHierarchyDetection:
    def test_payload_with_parent_fields_is_hierarchical(self):
        assert has_category_hierarchy(HIER_CATEGORIES) is True

    def test_legacy_flat_payload_is_not_hierarchical(self):
        assert has_category_hierarchy(FLAT_CATEGORIES) is False

    def test_explicit_null_parent_id_stays_flat(self):
        payload = [
            {"id": "p-food", "name": "Makan & Minum", "type": "expense", "parent_id": None}
        ]
        assert has_category_hierarchy(payload) is False


class TestTransactionPromptTree:
    def test_parent_is_rendered_with_indented_subcategories(self):
        prompt = ai_service._build_transaction_extract_prompt(HIER_CATEGORIES)

        assert "Kategori disusun dua tingkat" in prompt
        assert "- Makan & Minum (type: expense)" in prompt
        assert "  - Kopi & Teh (type: expense)" in prompt
        assert "  - Makan di Luar (type: expense)" in prompt
        # Sub tampil setelah induknya, bukan di daftar datar terpisah.
        assert prompt.index("- Makan & Minum") < prompt.index("  - Kopi & Teh")
        # Induk lain tetap ada di tingkat atas.
        assert "\n- Transportasi (type: expense)" in prompt
        assert "  - Ojek Online (type: expense)" in prompt

    def test_tree_prompt_forbids_new_categories_and_demands_specificity(self):
        prompt = ai_service._build_transaction_extract_prompt(HIER_CATEGORIES)

        assert "JANGAN PERNAH membuat atau menebak kategori baru" in prompt
        assert "PALING SPESIFIK" in prompt
        assert "pilih kategori induknya" in prompt
        assert '"category": "other" (Lainnya)' in prompt
        assert '"category_suggestion"' in prompt

    def test_receipt_prompt_uses_same_tree(self):
        prompt = ai_service._build_receipt_analysis_prompt(HIER_CATEGORIES)

        assert "- Makan & Minum (type: expense)" in prompt
        assert "  - Kopi & Teh (type: expense)" in prompt
        assert "PALING SPESIFIK" in prompt

    def test_parent_name_only_payload_still_builds_tree(self):
        payload = [
            {"name": "Makan & Minum", "type": "expense"},
            {
                "name": "Kopi & Teh",
                "type": "expense",
                "parent_name": "Makan & Minum",
            },
        ]

        prompt = ai_service._build_transaction_extract_prompt(payload)

        assert "Kategori disusun dua tingkat" in prompt
        assert "  - Kopi & Teh (type: expense)" in prompt

    def test_subcategories_are_capped_at_fifty_per_parent(self):
        payload = [{"id": "p-food", "name": "Makan & Minum", "type": "expense"}]
        payload.extend(
            {
                "id": f"s-{i}",
                "name": f"Sub {i}",
                "type": "expense",
                "parent_id": "p-food",
                "parent_name": "Makan & Minum",
            }
            for i in range(MAX_SUBCATEGORIES_PER_PARENT + 7)
        )

        prompt = ai_service._build_transaction_extract_prompt(payload)
        sub_lines = [line for line in prompt.splitlines() if line.startswith("  - Sub ")]

        assert len(sub_lines) == MAX_SUBCATEGORIES_PER_PARENT
        assert "7 sub-kategori lain tidak ditampilkan" in prompt

    def test_extract_path_sends_tree_prompt_to_model(self, monkeypatch):
        captured = _patch_deepseek(
            monkeypatch, json.dumps({"transactions": [], "unclear": None})
        )

        _run(
            ai_service.extract_transaction_from_text(
                "kopi 15rb", categories=HIER_CATEGORIES
            )
        )

        assert "Kategori disusun dua tingkat" in captured["system_prompt"]
        assert "  - Kopi & Teh" in captured["system_prompt"]


class TestLegacyFlatPromptUnchanged:
    def test_flat_payload_has_no_hierarchy_wording(self):
        prompt = ai_service._build_transaction_extract_prompt(FLAT_CATEGORIES)

        assert "dua tingkat" not in prompt
        assert "sub-kategori" not in prompt
        assert "  - " not in prompt

    def test_flat_payload_block_is_byte_identical_to_previous_format(self):
        expected = (
            "\n\nDAFTAR KATEGORI PENGGUNA:\n"
            "- Makan & Minum (type: expense)\n"
            "- Kopi & Teh (type: expense)\n"
            "- Transportasi (type: expense)\n"
            "- Lainnya (type: expense)\n"
            "\n"
            "ATURAN KATEGORI:\n"
            '- Pilih "category" HANYA dari daftar kategori pengguna di atas. '
            "JANGAN PERNAH membuat atau menebak kategori baru di luar daftar.\n"
            "- Pencocokan fleksibel Indonesia/Inggris diperbolehkan selama "
            "maknanya sama dengan salah satu kategori di daftar.\n"
            "- Pemetaan manual yang wajib dipatuhi:\n"
            "- Food & Beverage → Makan & Minum\n"
            "- Transport → Transportasi\n"
            "- Other expenses → Lainnya\n"
            '- Bila tidak ada kategori di daftar yang cocok, set "category": "other".'
        )

        prompt = ai_service._build_transaction_extract_prompt(FLAT_CATEGORIES)

        assert prompt == ai_service.TRANSACTION_EXTRACT_PROMPT + expected


class TestHierarchyValidation:
    def test_subcategory_answer_is_kept_exactly(self, monkeypatch):
        _patch_deepseek(
            monkeypatch,
            json.dumps({"transactions": [_tx("kopi & teh")], "unclear": None}),
        )

        out = _run(
            ai_service.extract_transaction_from_text(
                "kopi 15rb", categories=HIER_CATEGORIES
            )
        )

        assert out["transactions"][0]["category"] == "Kopi & Teh"
        assert out["transactions"][0]["category_suggestion"] is None

    def test_parent_answer_is_kept_exactly(self, monkeypatch):
        _patch_deepseek(
            monkeypatch,
            json.dumps({"transactions": [_tx("Transportasi")], "unclear": None}),
        )

        out = _run(
            ai_service.extract_transaction_from_text(
                "bensin 12rb", categories=HIER_CATEGORIES
            )
        )

        assert out["transactions"][0]["category"] == "Transportasi"
        assert out["transactions"][0]["category_suggestion"] is None

    def test_category_outside_tree_falls_back_to_other_with_suggestion(
        self, monkeypatch
    ):
        _patch_deepseek(
            monkeypatch,
            json.dumps({"transactions": [_tx("Nonton Bioskop")], "unclear": None}),
        )

        out = _run(
            ai_service.extract_transaction_from_text(
                "nonton 25rb", categories=HIER_CATEGORIES
            )
        )

        tx = out["transactions"][0]
        assert tx["category"] == "other"
        assert tx["category_suggestion"] == "Nonton Bioskop"

    def test_subcategory_from_unknown_parent_is_still_rejected(self, monkeypatch):
        _patch_deepseek(
            monkeypatch,
            json.dumps({"transactions": [_tx("Sub Fiktif")], "unclear": None}),
        )

        out = _run(
            ai_service.extract_transaction_from_text(
                "beli sesuatu", categories=HIER_CATEGORIES
            )
        )

        assert out["transactions"][0]["category"] == "other"
        assert out["transactions"][0]["category_suggestion"] == "Sub Fiktif"


class TestMerchantRuleParentDerivation:
    def test_rule_pointing_to_sub_derives_parent(self):
        resolved = resolve_merchant_rule_category(
            {"category_id": "s-coffee", "category_name": "Kopi & Teh"},
            HIER_CATEGORIES,
        )

        assert resolved == {
            "category_id": "s-coffee",
            "category_name": "Kopi & Teh",
            "parent_id": "p-food",
            "parent_name": "Makan & Minum",
            "is_subcategory": True,
        }

    def test_rule_with_only_sub_name_derives_parent(self):
        resolved = resolve_merchant_rule_category(
            {"category_id": None, "category_name": "Ojek Online"},
            HIER_CATEGORIES,
        )
        assert resolved is not None

        assert resolved["category_id"] == "s-ojek"
        assert resolved["parent_id"] == "p-transport"
        assert resolved["parent_name"] == "Transportasi"
        assert resolved["is_subcategory"] is True

    def test_rule_pointing_to_parent_has_no_derived_parent(self):
        resolved = resolve_merchant_rule_category(
            {"category_id": "p-food", "category_name": "Makan & Minum"},
            HIER_CATEGORIES,
        )
        assert resolved is not None

        assert resolved["category_id"] == "p-food"
        assert resolved["parent_id"] is None
        assert resolved["parent_name"] is None
        assert resolved["is_subcategory"] is False

    def test_rule_pointing_to_unknown_category_is_passed_through(self):
        resolved = resolve_merchant_rule_category(
            {"category_id": "gone", "category_name": "Kategori Lama"},
            HIER_CATEGORIES,
        )
        assert resolved is not None

        assert resolved["category_id"] == "gone"
        assert resolved["category_name"] == "Kategori Lama"
        assert resolved["parent_id"] is None
        assert resolved["is_subcategory"] is False

    def test_rule_without_category_returns_none(self):
        assert resolve_merchant_rule_category({"hits": 3}, HIER_CATEGORIES) is None
        assert resolve_merchant_rule_category(None, HIER_CATEGORIES) is None

    def test_legacy_flat_category_list_keeps_rule_without_parent(self):
        resolved = resolve_merchant_rule_category(
            {"category_id": "s-coffee", "category_name": "Kopi & Teh"},
            FLAT_CATEGORIES,
        )
        assert resolved is not None

        assert resolved["category_name"] == "Kopi & Teh"
        assert resolved["parent_id"] is None
        assert resolved["is_subcategory"] is False

    def test_derive_parent_returns_none_for_root_and_unknown(self):
        assert derive_category_parent("p-food", HIER_CATEGORIES) is None
        assert derive_category_parent("tidak-ada", HIER_CATEGORIES) is None


class TestCategoryTreeShape:
    def test_tree_groups_children_under_parent(self):
        tree = build_category_tree(HIER_CATEGORIES)
        by_name = {node["name"]: node for node in tree}

        assert set(by_name) == {"Makan & Minum", "Transportasi", "Lainnya"}
        assert [sub["name"] for sub in by_name["Makan & Minum"]["subcategories"]] == [
            "Kopi & Teh",
            "Makan di Luar",
        ]

    def test_orphan_sub_is_kept_as_root_with_parent_label(self):
        payload = [
            {"id": "s-orphan", "name": "Sub Yatim", "type": "expense", "parent_id": "p-gone"},
            {"id": "p-food", "name": "Makan & Minum", "type": "expense"},
        ]

        tree = build_category_tree(payload)
        orphan = next(node for node in tree if node["name"] == "Sub Yatim")

        assert orphan["parent_label"] == "p-gone"
