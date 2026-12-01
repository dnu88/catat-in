"""
Catat.in - AI Service
Wrapper untuk Anthropic Claude API:
1. Ekstraksi transaksi dari teks natural
2. Analisis struk
3. Financial insight
"""

import base64
import html
import json
import logging
import math
import re
from functools import lru_cache
from datetime import datetime, timedelta, timezone

import anthropic
import httpx

from app.core.config import settings
from app.services.category_hierarchy import (
    build_category_tree,
    has_category_hierarchy,
)
from app.services.glm_receipt import extract_glm_receipt

logger = logging.getLogger(__name__)


TRANSACTION_EXTRACT_PROMPT = """Kamu adalah asisten pencatatan keuangan untuk aplikasi Catat.in.
Tugasmu: ekstrak informasi transaksi dari teks Bahasa Indonesia yang diberikan pengguna.

KATEGORI YANG TERSEDIA:
food, transport, shopping, health, entertainment, education, housing, salary, freelance, investment, other

OUTPUT: Selalu response dengan JSON valid saja, tanpa teks lain. Format:
{
  "transactions": [
    {
      "type": "income" | "expense",
      "amount": number,
      "category": string,
      "merchant": string | null,
      "note": string | null,
      "wallet_hint": string | null,
      "date": "today" | "yesterday" | "YYYY-MM-DD" | null,
      "confidence": number
    }
  ],
  "unclear": string | null
}

ATURAN:
- Satu pesan bisa mengandung beberapa transaksi sekaligus
- "rb" atau "ribu" = ribuan
- "jt" atau "juta" = jutaan
- Jika amount tidak disebutkan, set confidence = 0 dan amount = 0
- Jika tipe tidak jelas, anggap "expense"
- Jika pengguna menyebut tanggal, isi date sesuai tanggal tersebut dalam format YYYY-MM-DD.
- Pahami tanggal natural Indonesia seperti "1 Juni 2026", "01/06/2026", "tgl 2/6", "kemarin", dan "hari ini".
- Jika tahun tidak disebut, gunakan tahun berjalan.
- Jangan masukkan teks tanggal atau nominal ke note; note berisi deskripsi bersih transaksi.
- merchant: nama toko/tempat jika ada, null jika tidak ada
- wallet_hint: nama wallet/bank/e-wallet jika disebut pengguna, null jika tidak disebut
"""


# Pemetaan kualifikasi Indonesia/Inggris yang dikenal: kunci = jawaban model
# (dinormalisasi saat dipakai), nilai = nama kategori tampilan pengguna.
CATEGORY_ALIAS_ID_EN: dict[str, str] = {
    "Food & Beverage": "Makan & Minum",
    "Groceries": "Belanja Bulanan",
    "Salary": "Gaji",
    "Transport": "Transportasi",
    "Sport": "Olahraga",
    "Other expenses": "Lainnya",
}

DEFAULT_EXTRACT_CATEGORY = "other"


def _normalize_category_name(value: object) -> str:
    """Nama kategori dibandingkan case-insensitive dan tanpa spasi liar."""
    if not isinstance(value, str):
        return ""
    return re.sub(r"\s+", " ", value.strip().casefold())


# Versi ternormalisasi untuk pencocokan case-insensitive di kode.
CATEGORY_ALIAS_BY_NORM: dict[str, str] = {
    _normalize_category_name(model_answer): display_name
    for model_answer, display_name in CATEGORY_ALIAS_ID_EN.items()
}


def _build_user_category_index(categories: list[dict] | None) -> dict[str, str]:
    """Indeks nama kategori user: nama ternormalisasi -> nama tampilan."""
    index: dict[str, str] = {}
    for item in categories or []:
        if not isinstance(item, dict):
            continue
        name = item.get("name")
        if not isinstance(name, str) or not name.strip():
            continue
        normalized = _normalize_category_name(name)
        if normalized and normalized not in index:
            index[normalized] = name.strip()
    return index


def _match_user_category_name(
    raw_name: str, user_index: dict[str, str]
) -> str | None:
    """Nama kategori hasil model -> nama persis dari daftar user, atau None."""
    normalized = _normalize_category_name(raw_name)
    if not normalized:
        return None
    if normalized in user_index:
        return user_index[normalized]

    # Jawaban model versi Inggris -> nama tampilan user bila ada di daftar.
    alias_target = CATEGORY_ALIAS_BY_NORM.get(normalized)
    if alias_target:
        target_normalized = _normalize_category_name(alias_target)
        if target_normalized in user_index:
            return user_index[target_normalized]

    # Arah sebaliknya: user menyimpan nama Inggris, model menjawab Indonesia.
    for answer_normalized, display_name in CATEGORY_ALIAS_BY_NORM.items():
        if _normalize_category_name(display_name) == normalized:
            if answer_normalized in user_index:
                return user_index[answer_normalized]
    return None


def _build_category_tree_lines(categories: list[dict] | None) -> list[str]:
    """Baris pohon kategori untuk prompt: induk, lalu sub menjorok.

    Maksimal `MAX_SUBCATEGORIES_PER_PARENT` sub per induk; sisanya diringkas
    menjadi satu baris keterangan agar prompt tetap ringkas.
    """
    lines: list[str] = []
    for node in build_category_tree(categories):
        label = f"- {node['name']}"
        if node.get("type"):
            label += f" (type: {node['type']})"
        if node.get("parent_label"):
            label += f" (sub dari: {node['parent_label']})"
        lines.append(label)
        for sub in node["subcategories"]:
            sub_label = f"  - {sub['name']}"
            if sub.get("type"):
                sub_label += f" (type: {sub['type']})"
            lines.append(sub_label)
        if node.get("truncated"):
            lines.append(
                f"  - ... {node['truncated']} sub-kategori lain tidak ditampilkan"
            )
    return lines


def _build_category_block(lines_intro: str, categories: list[dict] | None) -> str | None:
    """Blok daftar kategori user untuk prompt; None bila daftar kosong.

    Payload lama (tanpa `parent_id`/`parent_name`) dirender datar persis seperti
    sebelumnya. Payload berhierarki dirender sebagai pohon induk + sub dan
    diberi aturan pemilihan tambahan.
    """
    user_index = _build_user_category_index(categories)
    if not user_index:
        return None

    hierarchical = has_category_hierarchy(categories)
    tree_lines = _build_category_tree_lines(categories) if hierarchical else []
    hierarchical = hierarchical and bool(tree_lines)

    lines: list[str] = [lines_intro]
    if hierarchical:
        lines.append(
            "Kategori disusun dua tingkat: kategori induk, lalu sub-kategori "
            "(baris menjorok di bawah induknya)."
        )
        lines.extend(tree_lines)
    else:
        seen: set[str] = set()
        for item in categories or []:
            if not isinstance(item, dict):
                continue
            name = item.get("name")
            if not isinstance(name, str) or not name.strip():
                continue
            normalized = _normalize_category_name(name)
            if not normalized or normalized in seen:
                continue
            seen.add(normalized)
            tx_type = item.get("type")
            if isinstance(tx_type, str) and tx_type.strip():
                lines.append(f"- {name.strip()} (type: {tx_type.strip()})")
            else:
                lines.append(f"- {name.strip()}")

    lines.extend(
        [
            "",
            "ATURAN KATEGORI:",
            '- Pilih "category" HANYA dari daftar kategori pengguna di atas. '
            "JANGAN PERNAH membuat atau menebak kategori baru di luar daftar.",
        ]
    )
    if hierarchical:
        lines.extend(
            [
                "- Pilih sub-kategori YANG PALING SPESIFIK bila transaksi jelas "
                "cocok dengannya; bila hanya cocok secara umum, pilih kategori "
                "induknya. JANGAN memilih sub-kategori dari induk yang berbeda.",
                "- Jangan mengarang sub-kategori baru atau menggabungkan nama induk "
                "dan sub menjadi satu nama.",
            ]
        )
    lines.append(
        "- Pencocokan fleksibel Indonesia/Inggris diperbolehkan selama "
        "maknanya sama dengan salah satu kategori di daftar."
    )
    alias_lines = [
        f"- {model_answer} → {display_name}"
        for model_answer, display_name in CATEGORY_ALIAS_ID_EN.items()
        if _normalize_category_name(display_name) in user_index
    ]
    if alias_lines:
        lines.append("- Pemetaan manual yang wajib dipatuhi:")
        lines.extend(alias_lines)
    if hierarchical:
        lines.append(
            "- Bila tidak ada kategori atau sub-kategori yang cocok, set "
            '"category": "other" (Lainnya) dan isi "category_suggestion" dengan '
            "usulan nama kategori baru."
        )
    else:
        lines.append(
            '- Bila tidak ada kategori di daftar yang cocok, set "category": "other".'
        )
    return "\n".join(lines)


def _build_transaction_extract_prompt(categories: list[dict] | None) -> str:
    """Prompt ekstraksi; daftar kategori user disisipkan bila dikirim.

    Tanpa daftar, prompt dasar dipakai apa adanya sehingga respons model
    (dan seluruh jalur lama) tidak berubah.
    """
    block = _build_category_block("\n\nDAFTAR KATEGORI PENGGUNA:", categories)
    if block is None:
        return TRANSACTION_EXTRACT_PROMPT
    return TRANSACTION_EXTRACT_PROMPT + block


def _validate_transaction_categories(
    result: dict, categories: list[dict] | None
) -> dict:
    """Kunci kategori hasil model ke daftar kategori user (di kode, bukan cuma prompt).

    Setiap item transaksi: nama kategori dinormalisasi (case-insensitive,
    trim). Yang cocok dengan daftar user (nama persis atau kaliasi id/en yang
    dikenal) dipaksa memakai nama persis dari daftar user dengan
    `category_suggestion` null; yang tidak dikenal menjadi "other" dan
    `category_suggestion` berisi jawaban asli model. "other" selalu diterima
    (daftar user + Other). Tanpa daftar user, hasil dikembalikan apa adanya.
    """
    if not isinstance(result, dict):
        return result
    transactions = result.get("transactions")
    if not isinstance(transactions, list):
        return result

    user_index = _build_user_category_index(categories)
    if not user_index:
        return result

    for tx in transactions:
        if not isinstance(tx, dict):
            continue
        raw = tx.get("category")
        raw_text = raw if isinstance(raw, str) else ("" if raw is None else str(raw))
        if _normalize_category_name(raw_text) == DEFAULT_EXTRACT_CATEGORY:
            tx["category"] = DEFAULT_EXTRACT_CATEGORY
            tx["category_suggestion"] = None
            continue
        matched = _match_user_category_name(raw_text, user_index)
        if matched:
            tx["category"] = matched
            tx["category_suggestion"] = None
        else:
            tx["category"] = DEFAULT_EXTRACT_CATEGORY
            tx["category_suggestion"] = raw_text.strip() or None
    return result


RECEIPT_ANALYSIS_PROMPT = """Kamu adalah asisten pencatatan keuangan untuk Catat.in.
Tugasmu: analisis gambar struk/nota belanja dan ekstrak informasi transaksi.

OUTPUT: Selalu response dengan JSON valid saja. Format:
{
  "total_amount": number | null,
  "merchant": string | null,
  "date": "YYYY-MM-DD" | null,
  "category": string,
  "items": [
    {"name": string, "qty": number, "price": number}
  ],
  "confidence": number,
  "readable": boolean
}

Jika struk tidak jelas/buram, set readable = false dan confidence rendah.
"""


def _build_receipt_analysis_prompt(categories: list[dict] | None) -> str:
    """Prompt analisis struk; daftar kategori user disisipkan bila dikirim.

    Tanpa daftar, prompt dasar dipakai apa adanya sehingga respons model
    (dan seluruh jalur lama) tidak berubah.
    """
    block = _build_category_block(
        "\n\nDAFTAR KATEGORI PENGGUNA:\n- Pilih \"category\" (total struk) dan "
        "\"category\" pada setiap item di \"items\" bila ada — HANYA dari "
        "daftar di bawah:",
        categories,
    )
    if block is None:
        return RECEIPT_ANALYSIS_PROMPT
    return RECEIPT_ANALYSIS_PROMPT + block


def _validate_receipt_categories(
    result: dict, categories: list[dict] | None
) -> dict:
    """Kunci kategori hasil OCR ke daftar kategori user (di kode, bukan cuma prompt).

    Aturan sama seperti ekstraksi teks: nama kategori dinormalisasi
    (case-insensitive, trim); yang cocok dengan daftar user (nama persis atau
    kaliasi id/en yang dikenal) dipaksa memakai nama persis dari daftar user
    dengan `category_suggestion` null; yang tidak dikenal menjadi "other" dan
    `category_suggestion` berisi jawaban asli model. Berlaku untuk kategori
    total struk dan setiap item yang membawa kategori; item tanpa kategori
    dibiarkan apa adanya. Tanpa daftar user, hasil dikembalikan apa adanya.
    """
    if not isinstance(result, dict):
        return result
    user_index = _build_user_category_index(categories)
    if not user_index:
        return result

    def clamp(value: object) -> tuple[str, str | None]:
        raw_text = value if isinstance(value, str) else ("" if value is None else str(value))
        if not raw_text.strip():
            return "", None
        if _normalize_category_name(raw_text) == DEFAULT_EXTRACT_CATEGORY:
            return DEFAULT_EXTRACT_CATEGORY, None
        matched = _match_user_category_name(raw_text, user_index)
        if matched:
            return matched, None
        return DEFAULT_EXTRACT_CATEGORY, raw_text.strip()

    raw = result.get("category")
    if isinstance(raw, str) and raw.strip():
        category, suggestion = clamp(raw)
        result["category"] = category
        result["category_suggestion"] = suggestion

    items = result.get("items")
    if isinstance(items, list):
        for item in items:
            if not isinstance(item, dict):
                continue
            item_raw = item.get("category")
            if not (isinstance(item_raw, str) and item_raw.strip()):
                continue
            category, suggestion = clamp(item_raw)
            item["category"] = category
            item["category_suggestion"] = suggestion
    return result


@lru_cache
def _get_async_anthropic_client() -> anthropic.AsyncAnthropic:
    if not settings.ANTHROPIC_API_KEY:
        raise RuntimeError("ANTHROPIC_API_KEY belum dikonfigurasi di server.")
    return anthropic.AsyncAnthropic(api_key=settings.ANTHROPIC_API_KEY)


def ensure_ai_configured():
    """Fitur AI dianggap siap bila minimal satu provider punya kunci."""
    if not (settings.DEEPSEEK_API_KEY or settings.ANTHROPIC_API_KEY):
        raise RuntimeError("Fitur AI belum dikonfigurasi di server.")


def active_ai_provider() -> str:
    """Provider utama yang akan dicoba lebih dulu."""
    if settings.DEEPSEEK_API_KEY:
        return "deepseek"
    if settings.ANTHROPIC_API_KEY:
        return "anthropic"
    return "none"


async def _deepseek_extract_json(system_prompt: str, user_text: str) -> str:
    """Ekstraksi JSON lewat DeepSeek (murah). Thinking dimatikan agar output
    singkat, cepat, dan biayanya tidak membengkak untuk tugas ekstraksi."""
    if not settings.DEEPSEEK_API_KEY:
        raise RuntimeError("DEEPSEEK_API_KEY belum dikonfigurasi di server.")

    payload = {
        "model": settings.DEEPSEEK_MODEL,
        "max_tokens": 900,
        "response_format": {"type": "json_object"},
        "thinking": {"type": "disabled"},
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_text},
        ],
    }
    async with httpx.AsyncClient(timeout=60) as client:
        response = await client.post(
            f"{settings.DEEPSEEK_BASE_URL.rstrip('/')}/chat/completions",
            headers={
                "Authorization": f"Bearer {settings.DEEPSEEK_API_KEY}",
                "Content-Type": "application/json",
            },
            json=payload,
        )

    if response.status_code >= 400:
        raise RuntimeError(f"DeepSeek error {response.status_code}: {response.text[:200]}")

    data = response.json()
    choices = data.get("choices") or []
    if not choices:
        raise RuntimeError("DeepSeek tidak mengembalikan pilihan jawaban.")
    return choices[0].get("message", {}).get("content") or ""


async def _anthropic_extract_json(system_prompt: str, user_text: str) -> str:
    client = _get_async_anthropic_client()
    response = await client.messages.create(
        model=settings.ANTHROPIC_MODEL_EXTRACT,
        max_tokens=2048,
        system=[
            {
                "type": "text",
                "text": system_prompt,
                "cache_control": {"type": "ephemeral"},
            }
        ],
        messages=[{"role": "user", "content": user_text}],
    )
    return response.content[0].text


def _strip_json_code_block(raw: str) -> str:
    cleaned = raw.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.split("```")[1]
        if cleaned.startswith("json"):
            cleaned = cleaned[4:]
    return cleaned.strip()


async def _glm_extract_json(system_prompt: str, user_text: str) -> str:
    """Ekstraksi JSON lewat GLM (Z.ai), cadangan saat DeepSeek/Anthropic habis.

    glm-5.3-flash adalah model reasoning: sebagian token terpakai untuk
    `reasoning_content`, jadi anggaran token dibuat lega agar `content` terisi.
    """
    key = settings.ZAI_OCR_API_KEY
    if not key:
        raise RuntimeError("GLM tidak tersedia: ZAI_OCR_API_KEY kosong")

    async with httpx.AsyncClient(
        base_url="https://api.z.ai/api/paas/v4/",
        headers={"Authorization": f"Bearer {key}"},
        timeout=httpx.Timeout(45, connect=8),
        trust_env=False,
    ) as client:
        response = await client.post(
            "chat/completions",
            json={
                "model": settings.ZAI_TEXT_MODEL,
                "response_format": {"type": "json_object"},
                "temperature": 0,
                "max_tokens": 1200,
                "messages": [
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_text},
                ],
            },
        )
        if not response.is_success:
            raise RuntimeError(f"GLM error {response.status_code}: {response.text[:200]}")

        choices = response.json().get("choices") or []
        content = (choices[0].get("message") or {}).get("content") if choices else None
        if not isinstance(content, str) or not content.strip():
            raise RuntimeError("GLM tidak mengembalikan pilihan jawaban.")
        return content


async def extract_transaction_from_text(
    user_text: str,
    *,
    allow_local_review: bool = False,
    categories: list[dict] | None = None,
) -> dict:
    """Ekstraksi transaksi dari teks bebas.

    Urutan: DeepSeek (murah) -> GLM (Z.ai) -> Anthropic -> parser lokal.
    Bila provider utama gagal, provider berikutnya dicoba otomatis supaya satu
    akun yang bermasalah tidak mematikan seluruh fitur pencatatan. GLM ikut
    dirantai karena kredit DeepSeek dan Anthropic bisa habis bersamaan.

    `allow_local_review` hanya dipakai klien yang MEWAJIBKAN konfirmasi manusia
    (Capture). Tanpa opt-in, kegagalan seluruh provider tetap menjadi
    RuntimeError -> 502, sehingga klien lama tidak mengubah arti 502 menjadi
    simpan otomatis.

    `categories` (opsional) adalah daftar kategori milik user
    ({"name": str, "type": str}). Bila dikirim, daftar itu disisipkan ke
    prompt dengan instruksi memilih kategori HANYA dari daftar (kaliasi
    Indonesia/Inggris yang dikenal tetap diterima), dan output model
    divalidasi di kode: kategori di luar daftar menjadi "other" dengan
    `category_suggestion` berisi nama asli model. Tanpa `categories`,
    perilaku lama utuh tanpa validasi tambahan.
    """

    def finalize(result: dict) -> dict:
        return _validate_transaction_categories(result, categories)

    if not (
        settings.DEEPSEEK_API_KEY or settings.ANTHROPIC_API_KEY or settings.ZAI_OCR_API_KEY
    ):
        if allow_local_review:
            return finalize(_outage_fallback_extraction(user_text))
        return finalize(_extract_transaction_locally(user_text))

    providers = []
    if settings.DEEPSEEK_API_KEY:
        providers.append(("deepseek", _deepseek_extract_json))
    if settings.ZAI_OCR_API_KEY:
        providers.append(("glm", _glm_extract_json))
    if settings.ANTHROPIC_API_KEY:
        providers.append(("anthropic", _anthropic_extract_json))

    system_prompt = _build_transaction_extract_prompt(categories)

    for name, call in providers:
        try:
            raw = _strip_json_code_block(await call(system_prompt, user_text))
            return finalize(json.loads(raw))
        except json.JSONDecodeError:
            return {
                "transactions": [],
                "unclear": "Maaf, saya tidak bisa memproses input ini. Coba lebih spesifik.",
            }
        except Exception as exc:  # provider bermasalah -> coba berikutnya
            logger.warning("Text extraction provider %s failed (%s)", name, type(exc).__name__)
            continue

    if not allow_local_review:
        # Pesan sengaja generik: detail provider tidak boleh bocor ke klien/log.
        raise RuntimeError("Semua provider ekstraksi teks gagal")
    return finalize(_outage_fallback_extraction(user_text))


RECEIPT_ANALYSIS_USER_TEXT = (
    "Tolong analisis struk belanja ini dan ekstrak informasi transaksinya."
)

# deepseek-flash adalah model reasoning: sebagian token habis untuk
# reasoning_content sebelum menulis jawaban. Anggaran terlalu kecil membuat
# `content` kosong walau HTTP 200, jadi beri ruang lega.
_RECEIPT_MAX_TOKENS = 2500

# Urutan provider gambar bawaan bila VISION_PROVIDER_ORDER tidak diisi.
DEFAULT_VISION_PROVIDER_ORDER = ("deepseek", "gemini", "anthropic")

_VISION_KEY_BY_PROVIDER = {
    "glm-ocr": "ZAI_OCR_API_KEY",
    "deepseek": "DEEPSEEK_API_KEY",
    "gemini": "GEMINI_API_KEY",
    "anthropic": "ANTHROPIC_API_KEY",
}


def vision_provider_order() -> list[str]:
    """Urutan provider gambar yang benar-benar tersedia (kuncinya terisi).

    Mengikuti VISION_PROVIDER_ORDER (dipisah koma). Nama yang tidak dikenal
    diabaikan supaya salah tulis konfigurasi tidak mematikan fitur scan struk,
    dan satu akun yang bermasalah tidak menghapus provider lain dari daftar.
    """
    raw = (getattr(settings, "VISION_PROVIDER_ORDER", "") or "").strip()
    names = [n.strip().lower() for n in raw.split(",") if n.strip()]
    if not names:
        names = list(DEFAULT_VISION_PROVIDER_ORDER)

    order: list[str] = []
    for name in names:
        attr = _VISION_KEY_BY_PROVIDER.get(name)
        if attr is None:
            continue
        if getattr(settings, attr, None) and name not in order:
            order.append(name)
    return order


def active_vision_provider() -> str:
    """Provider gambar yang dicoba lebih dulu (bawaan: DeepSeek)."""
    order = vision_provider_order()
    return order[0] if order else "none"


def _vision_providers() -> list[str]:
    return vision_provider_order()


def _unreadable_receipt(confidence: float = 0.2) -> dict:
    """Bentuk balasan yang sama seperti sebelumnya saat struk tidak terbaca."""
    return {
        "total_amount": None,
        "merchant": None,
        "date": datetime.now(timezone.utc).date().isoformat(),
        "category": "other",
        "items": [],
        "confidence": confidence,
        "readable": False,
    }


class _GeminiModelUnavailable(RuntimeError):
    """Model Gemini yang dipakai sudah tidak tersedia untuk kunci ini.

    Google memensiunkan model untuk akun baru (mis. gemini-2.5-flash →
    "no longer available to new users"), jadi model cadangan dicoba otomatis
    sebelum menyerah ke provider berikutnya.
    """


def gemini_models_to_try() -> list[str]:
    """Model utama dulu, lalu model cadangan bila berbeda."""
    models = [settings.GEMINI_MODEL]
    fallback = (settings.GEMINI_FALLBACK_MODEL or "").strip()
    if fallback and fallback not in models:
        models.append(fallback)
    return models


async def _gemini_chat_once(model: str, image_b64: str, media_type: str, prompt: str) -> str:
    """Satu panggilan ke endpoint kompatibel-OpenAI milik Google."""
    payload = {
        "model": model,
        "max_tokens": 2048,
        "temperature": 0,
        "messages": [
            {"role": "system", "content": prompt},
            {
                "role": "user",
                "content": [
                    {
                        "type": "image_url",
                        "image_url": {
                            "url": f"data:{media_type};base64,{image_b64}",
                        },
                    },
                    {"type": "text", "text": RECEIPT_ANALYSIS_USER_TEXT},
                ],
            },
        ],
    }
    async with httpx.AsyncClient(timeout=90) as client:
        response = await client.post(
            f"{settings.GEMINI_BASE_URL.rstrip('/')}/chat/completions",
            headers={
                "Authorization": f"Bearer {settings.GEMINI_API_KEY}",
                "Content-Type": "application/json",
            },
            json=payload,
        )

    if response.status_code >= 400:
        body = response.text[:200]
        if response.status_code == 404 and (
            "no longer available" in body.lower() or "not found" in body.lower()
        ):
            raise _GeminiModelUnavailable(body)
        raise RuntimeError(f"Gemini error {response.status_code}: {body}")

    data = response.json()
    choices = data.get("choices") or []
    if not choices:
        raise RuntimeError("Gemini tidak mengembalikan pilihan jawaban.")
    return choices[0].get("message", {}).get("content") or ""


async def _gemini_receipt_json(image_b64: str, media_type: str, prompt: str = RECEIPT_ANALYSIS_PROMPT) -> str:
    """Baca struk lewat Gemini (endpoint kompatibel-OpenAI Google AI Studio).

    Gemini adalah cadangan: provider utama kini DeepSeek, yang ternyata sanggup
    membaca gambar (dibuktikan dengan probe dua struk berbeda + kontrol tanpa
    gambar). Model diatur lewat GEMINI_MODEL, dan bila model itu sudah
    dipensiunkan untuk kunci baru, GEMINI_FALLBACK_MODEL dicoba otomatis
    sebelum menyerah.
    """
    if not settings.GEMINI_API_KEY:
        raise RuntimeError("GEMINI_API_KEY belum dikonfigurasi di server.")

    last_error: Exception | None = None
    for model in gemini_models_to_try():
        try:
            return await _gemini_chat_once(model, image_b64, media_type, prompt)
        except _GeminiModelUnavailable as exc:
            last_error = exc
            continue

    raise RuntimeError(f"Model Gemini tidak tersedia: {last_error}") from last_error


async def _deepseek_receipt_json(image_b64: str, media_type: str, prompt: str = RECEIPT_ANALYSIS_PROMPT) -> str:
    """Baca struk lewat DeepSeek (endpoint kompatibel-OpenAI).

    DeepSeek dianggap hanya bisa teks sampai probe 2026-10-10 membuktikan
    sebaliknya: `deepseek-flash` mengiklankan input_modalities ['text','image']
    dan benar-benar membaca dua struk berbeda (kode nota acak ikut terbaca).

    Catatan: `deepseek-flash` adalah model *reasoning*, jadi sebagian token
    habis untuk reasoning_content sebelum jawaban ditulis. Bila anggaran token
    terlalu kecil, `content` bisa kosong meski statusnya HTTP 200 — kondisi itu
    dilempar sebagai error supaya provider berikutnya dicoba, bukan dianggap
    "struk tidak terbaca".
    """
    if not settings.DEEPSEEK_API_KEY:
        raise RuntimeError("DEEPSEEK_API_KEY belum dikonfigurasi di server.")

    payload = {
        "model": settings.DEEPSEEK_MODEL,
        "max_tokens": _RECEIPT_MAX_TOKENS,
        "temperature": 0,
        "messages": [
            {"role": "system", "content": prompt},
            {
                "role": "user",
                "content": [
                    {
                        "type": "image_url",
                        "image_url": {"url": f"data:{media_type};base64,{image_b64}"},
                    },
                    {"type": "text", "text": RECEIPT_ANALYSIS_USER_TEXT},
                ],
            },
        ],
    }

    async with httpx.AsyncClient(timeout=120) as client:
        response = await client.post(
            f"{settings.DEEPSEEK_BASE_URL.rstrip('/')}/chat/completions",
            headers={
                "Authorization": f"Bearer {settings.DEEPSEEK_API_KEY}",
                "Content-Type": "application/json",
            },
            json=payload,
        )

    if response.status_code >= 400:
        raise RuntimeError(
            f"DeepSeek error {response.status_code}: {response.text[:200]}"
        )

    choices = response.json().get("choices") or []
    if not choices:
        raise RuntimeError("DeepSeek tidak mengembalikan pilihan jawaban.")

    message = choices[0].get("message", {}) or {}
    content = message.get("content") or ""
    if not content.strip():
        hint = (
            " (token habis untuk reasoning; naikkan _RECEIPT_MAX_TOKENS)"
            if message.get("reasoning_content")
            else ""
        )
        raise RuntimeError(f"DeepSeek mengembalikan jawaban kosong{hint}")
    return content


async def _anthropic_receipt_json(image_b64: str, media_type: str, prompt: str = RECEIPT_ANALYSIS_PROMPT) -> str:
    """Baca struk lewat Claude (cadangan bila Gemini tidak tersedia)."""
    client = _get_async_anthropic_client()
    response = await client.messages.create(
        model=settings.ANTHROPIC_MODEL_EXTRACT,
        max_tokens=800,
        system=[
            {
                "type": "text",
                "text": prompt,
                "cache_control": {"type": "ephemeral"},
            }
        ],
        messages=[
            {
                "role": "user",
                "content": [
                    {
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": media_type,
                            "data": image_b64,
                        },
                    },
                    {"type": "text", "text": RECEIPT_ANALYSIS_USER_TEXT},
                ],
            }
        ],
    )
    return response.content[0].text


async def analyze_receipt_image(
    image_data: bytes,
    media_type: str = "image/jpeg",
    categories: list[dict] | None = None,
) -> dict:
    """Baca struk dari gambar.

    Urutan provider mengikuti VISION_PROVIDER_ORDER (bawaan: DeepSeek -> Gemini
    -> Claude). Satu akun yang bermasalah tidak boleh mematikan seluruh fitur
    scan struk. Kalau tidak ada provider gambar sama sekali, balasannya sama
    seperti sebelumnya: struk dianggap tidak terbaca (bukan error) supaya
    aplikasi tetap jalan.

    `categories` (opsional) adalah daftar kategori milik user
    ({"name": str, "type": str}). Bila dikirim, daftar itu disisipkan ke
    prompt struk dengan instruksi memilih kategori HANYA dari daftar (kaliasi
    Indonesia/Inggris yang dikenal tetap diterima), dan output model
    divalidasi di kode: kategori di luar daftar menjadi "other" dengan
    `category_suggestion` berisi nama asli model — di level total maupun
    item. Tanpa `categories`, perilaku lama utuh tanpa validasi tambahan.
    """
    prompt = _build_receipt_analysis_prompt(categories)
    providers = _vision_providers()
    if not providers:
        return _validate_receipt_categories(_unreadable_receipt(), categories)

    image_b64 = base64.standard_b64encode(image_data).decode("utf-8")
    malformed_json = False
    last_error: Exception | None = None

    for provider in providers:
        try:
            if provider == "glm-ocr":
                result = await extract_glm_receipt(image_b64, media_type, prompt)
                logger.info("Receipt provider=glm-ocr readable=%s", result["readable"])
                return _validate_receipt_categories(result, categories)
            if provider == "deepseek":
                raw = await _deepseek_receipt_json(image_b64, media_type, prompt)
            elif provider == "gemini":
                raw = await _gemini_receipt_json(image_b64, media_type, prompt)
            else:
                raw = await _anthropic_receipt_json(image_b64, media_type, prompt)
        except Exception as exc:  # provider bermasalah -> coba berikutnya
            last_error = exc
            continue

        try:
            return _validate_receipt_categories(
                json.loads(_strip_json_code_block(raw)), categories
            )
        except json.JSONDecodeError:
            # Jawaban provider tidak berbentuk JSON: coba provider berikutnya,
            # dan kalau semuanya begitu, balas "tidak terbaca" (bukan 500).
            malformed_json = True
            continue

    if malformed_json and last_error is None:
        return _validate_receipt_categories(_unreadable_receipt(0.0), categories)
    if last_error is not None:
        raise RuntimeError(f"Semua provider gambar gagal: {last_error}") from last_error
    return _validate_receipt_categories(_unreadable_receipt(), categories)


# Urutan provider AI Insight bawaan bila INSIGHT_PROVIDER_ORDER tidak diisi.
DEFAULT_INSIGHT_PROVIDER_ORDER = ("deepseek", "anthropic")

_INSIGHT_KEY_BY_PROVIDER = {
    "deepseek": "DEEPSEEK_API_KEY",
    "anthropic": "ANTHROPIC_API_KEY",
}


def insight_provider_order() -> list[str]:
    """Urutan provider AI Insight yang tersedia (kuncinya terisi).

    Sejalan dengan vision_provider_order(): satu akun yang kreditnya habis tidak
    boleh mematikan fitur Insight, dan perpindahan akun cukup lewat env tanpa
    deploy ulang. Nama provider yang tidak dikenal diabaikan.
    """
    raw = (getattr(settings, "INSIGHT_PROVIDER_ORDER", "") or "").strip()
    names = [n.strip().lower() for n in raw.split(",") if n.strip()]
    if not names:
        names = list(DEFAULT_INSIGHT_PROVIDER_ORDER)

    order: list[str] = []
    for name in names:
        attr = _INSIGHT_KEY_BY_PROVIDER.get(name)
        if attr is None:
            continue
        if getattr(settings, attr, None) and name not in order:
            order.append(name)
    return order


async def _deepseek_insight_json(prompt: str) -> str:
    """AI Insight lewat DeepSeek (endpoint kompatibel-OpenAI).

    Insight butuh penalaran, dan `deepseek-flash` adalah model reasoning: token
    untuk reasoning_content diambil dari anggaran yang sama, jadi max_tokens
    harus lega (INSIGHT_MAX_TOKENS). Jawaban kosong pada HTTP 200 diperlakukan
    sebagai kegagalan supaya provider berikutnya dicoba.
    """
    if not settings.DEEPSEEK_API_KEY:
        raise RuntimeError("DEEPSEEK_API_KEY belum dikonfigurasi di server.")

    payload = {
        "model": settings.DEEPSEEK_MODEL,
        "max_tokens": settings.INSIGHT_MAX_TOKENS,
        "temperature": 0,
        "messages": [{"role": "user", "content": prompt}],
    }

    async with httpx.AsyncClient(timeout=180) as client:
        response = await client.post(
            f"{settings.DEEPSEEK_BASE_URL.rstrip('/')}/chat/completions",
            headers={
                "Authorization": f"Bearer {settings.DEEPSEEK_API_KEY}",
                "Content-Type": "application/json",
            },
            json=payload,
        )

    if response.status_code >= 400:
        raise RuntimeError(
            f"DeepSeek error {response.status_code}: {response.text[:200]}"
        )

    choices = response.json().get("choices") or []
    if not choices:
        raise RuntimeError("DeepSeek tidak mengembalikan pilihan jawaban.")

    message = choices[0].get("message", {}) or {}
    content = (message.get("content") or "").strip()
    if not content:
        hint = (
            " (token habis untuk reasoning; naikkan INSIGHT_MAX_TOKENS)"
            if message.get("reasoning_content")
            else ""
        )
        raise RuntimeError(f"DeepSeek mengembalikan jawaban kosong{hint}")
    return content


async def _anthropic_insight_json(prompt: str) -> str:
    """AI Insight lewat Claude (cadangan)."""
    client = _get_async_anthropic_client()
    response = await client.messages.create(
        model=settings.ANTHROPIC_MODEL_INSIGHT,
        max_tokens=2048,
        messages=[{"role": "user", "content": prompt}],
    )
    return response.content[0].text


async def generate_financial_insight(user_data: dict, period: str = "monthly") -> dict:
    """Generate a structured financial insight dict.

    Provider mengikuti INSIGHT_PROVIDER_ORDER (bawaan: DeepSeek -> Claude).
    Always returns a dict with all required keys: kalau kunci tidak ada atau
    semua provider gagal, ringkasan lokal dikembalikan — never raises.
    """
    user_data = user_data or {}
    context = {
        "period": period,
        "transaction_count": user_data.get("transaction_count", 0),
        "has_previous_period": user_data.get("has_previous_period", False),
        "other_category_percent": user_data.get("other_category_percent"),
    }

    providers = insight_provider_order()
    if not providers:
        return normalize_insight_response(
            _build_local_insight_payload(user_data, period), context
        )

    prompt = f"""Kamu adalah financial advisor AI untuk aplikasi Catat.in.
Tugasmu: analisis data keuangan pengguna dan berikan insight yang actionable.

ATURAN PENTING:
- Response HARUS berupa JSON valid SAJA. Tidak boleh ada teks di luar JSON.
- Jangan gunakan markdown, code fence, atau penjelasan apapun di luar JSON.
- Gunakan Bahasa Indonesia yang ramah, tidak menghakimi.
- Jangan mengarang angka di luar data yang diberikan.
- Jangan memberikan saran investasi, pajak, atau hukum.
- Berikan rekomendasi yang actionable (bisa langsung dilakukan pengguna).
- Jika data kurang, akui keterbatasan data — jangan mengada-ada.

FORMAT JSON yang harus dikembalikan:
{{
  "summary": "ringkasan analisis keuangan",
  "highlights": ["poin penting 1", "poin penting 2"],
  "recommendations": ["saran 1", "saran 2"],
  "risk_flags": ["flag risiko 1"]
}}

{period_keterangan(period)}:
{json.dumps(user_data, ensure_ascii=False, indent=2)}

INGAT: HANYA kembalikan JSON. Tidak boleh ada teks lain."""

    last_error: Exception | None = None
    for provider in providers:
        try:
            if provider == "deepseek":
                raw_text = await _deepseek_insight_json(prompt)
            else:
                raw_text = await _anthropic_insight_json(prompt)
            cleaned = _strip_json_code_block(raw_text.strip())
            parsed = json.loads(cleaned)
            return normalize_insight_response(parsed, context)
        except Exception as exc:  # provider bermasalah -> coba berikutnya
            last_error = exc
            continue

    # Semua provider gagal: jangan 500 — balas ringkasan lokal dengan pesan jujur.
    import logging

    logging.getLogger("app.services.ai_service").exception(
        "generate_financial_insight gagal untuk provider=%s (error terakhir: %s)",
        providers,
        last_error,
    )
    error_msg = (
        "Maaf, insight AI gagal diproses. "
        "Silakan coba lagi nanti atau gunakan laporan dashboard."
    )
    fallback = _build_local_insight_payload(user_data, period)
    fallback["summary"] = (
        f"{error_msg} Berikut ringkasan lokal dari data yang tersedia."
    )
    return normalize_insight_response(fallback, context)


def period_keterangan(period: str) -> str:
    """Human-readable period label in Bahasa Indonesia."""
    labels = {
        "monthly": "Data keuangan bulan ini",
        "weekly": "Data keuangan minggu ini",
        "yearly": "Data keuangan tahun ini",
        "daily": "Data keuangan hari ini",
    }
    return labels.get(period, f"Data keuangan ({period})")


def normalize_insight_response(raw: dict, context: dict) -> dict:
    """Ensure the insight response dict is safe, well-shaped, and complete.

    Returns a dict with all required keys. Missing keys are filled with safe
    defaults. Arrays are capped, strings are sanitized, and HTML/script tags
    are stripped.
    """
    now = datetime.now(tz=timezone.utc).isoformat()

    # --- period: context > raw > default -----------------------------------
    period = context.get("period") or raw.get("period") or "monthly"

    # --- summary -----------------------------------------------------------
    summary = _sanitize_string(raw.get("summary") or "", max_len=500)

    # --- highlights (max 3) ------------------------------------------------
    highlights = _clean_array(raw.get("highlights"), max_items=3, max_item_len=200)

    # --- recommendations (max 2) -------------------------------------------
    recommendations = _clean_array(
        raw.get("recommendations"), max_items=2, max_item_len=200
    )

    # --- risk_flags (max 2) ------------------------------------------------
    risk_flags = _clean_array(raw.get("risk_flags"), max_items=2, max_item_len=200)

    # --- data_quality ------------------------------------------------------
    raw_dq = (
        raw.get("data_quality") if isinstance(raw.get("data_quality"), dict) else {}
    )
    data_quality = {
        "transaction_count": int(
            context.get("transaction_count") or raw_dq.get("transaction_count") or 0
        ),
        "has_previous_period": bool(
            context.get("has_previous_period")
            or raw_dq.get("has_previous_period")
            or False
        ),
        "other_category_percent": _safe_float(
            context.get("other_category_percent")
            if context.get("other_category_percent") is not None
            else raw_dq.get("other_category_percent")
        ),
    }

    return {
        "period": period,
        "generated_at": now,
        "summary": summary,
        "highlights": highlights,
        "recommendations": recommendations,
        "risk_flags": risk_flags,
        "data_quality": data_quality,
    }


# ---------------------------------------------------------------------------
# Internal helpers for normalize_insight_response
# ---------------------------------------------------------------------------


def _sanitize_string(value: str, max_len: int = 500) -> str:
    """Strip HTML tags, unescape HTML entities, and cap length."""
    if not isinstance(value, str):
        value = str(value) if value else ""
    # Remove HTML tags
    cleaned = re.sub(r"<[^>]*>", "", value)
    # Unescape HTML entities (e.g., &amp; → &)
    cleaned = html.unescape(cleaned)
    # Collapse whitespace
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len].rsplit(" ", 1)[0]
    return cleaned


def _clean_array(value, max_items: int, max_item_len: int) -> list[str]:
    """Normalize a list of strings: ensure list, strip empties, cap items, sanitize."""
    if not isinstance(value, list):
        return []
    result: list[str] = []
    for item in value:
        if not isinstance(item, str):
            continue
        cleaned = _sanitize_string(item, max_len=max_item_len)
        if cleaned:
            result.append(cleaned)
        if len(result) >= max_items:
            break
    return result


def _safe_float(value) -> float | None:
    """Convert to float if possible, else None."""
    if value is None:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _build_local_insight_payload(user_data: dict, period: str) -> dict:
    """Build deterministic insight from aggregate context.

    Used when Claude is unavailable or returns an unusable response, so Premium
    users still see useful information instead of an empty card.
    """
    transaction_count = int(user_data.get("transaction_count") or 0)
    income_total = _safe_float(user_data.get("income_total")) or 0.0
    expense_total = _safe_float(user_data.get("expense_total")) or 0.0
    net_total = _safe_float(user_data.get("net_total"))
    if net_total is None:
        net_total = income_total - expense_total
    top_categories = user_data.get("top_categories")
    if not isinstance(top_categories, list):
        top_categories = []
    previous_period = user_data.get("previous_period")
    if not isinstance(previous_period, dict):
        previous_period = None
    other_category_percent = _safe_float(user_data.get("other_category_percent")) or 0.0

    if transaction_count == 0:
        return {
            "period": period,
            "summary": "Belum ada transaksi pada periode ini, jadi Insight AI belum bisa membaca pola pengeluaran.",
            "highlights": [
                "Transaksi periode ini masih kosong.",
                "Insight akan muncul lebih akurat setelah ada pemasukan dan pengeluaran yang tercatat.",
            ],
            "recommendations": [
                "Catat minimal beberapa transaksi rutin seperti makan, transport, tagihan, dan pemasukan.",
                "Gunakan kategori yang konsisten agar AI bisa menemukan pola bulan ini.",
            ],
            "risk_flags": [],
        }

    top_category = top_categories[0] if top_categories else None
    top_category_name = (
        top_category.get("category") if isinstance(top_category, dict) else None
    )
    top_category_percent = (
        _safe_float(top_category.get("percent"))
        if isinstance(top_category, dict)
        else None
    )

    summary = (
        f"Periode ini mencatat {transaction_count} transaksi dengan cashflow bersih {_format_rupiah(net_total)}. "
        f"Total pemasukan {_format_rupiah(income_total)} dan pengeluaran {_format_rupiah(expense_total)}."
    )

    highlights = [f"Total pengeluaran periode ini {_format_rupiah(expense_total)}."]
    if income_total > 0:
        highlights.append(
            f"Total pemasukan periode ini {_format_rupiah(income_total)}."
        )
    if top_category_name and top_category_percent is not None:
        highlights.append(
            f"Kategori terbesar adalah {top_category_name}, sekitar {top_category_percent:.1f}% dari pengeluaran."
        )
    if previous_period:
        prev_expense = _safe_float(previous_period.get("expense_total")) or 0.0
        if prev_expense > 0:
            change = ((expense_total - prev_expense) / prev_expense) * 100
            arah = "naik" if change >= 0 else "turun"
            highlights.append(
                f"Pengeluaran {arah} {abs(change):.1f}% dibanding periode sebelumnya."
            )

    recommendations = []
    if top_category_name:
        recommendations.append(
            f"Cek ulang pengeluaran {top_category_name} dan tetapkan batas mingguan agar tetap terkendali."
        )
    recommendations.append(
        "Rapikan kategori Lainnya atau transaksi tanpa merchant supaya laporan berikutnya lebih detail."
    )
    if net_total < 0:
        recommendations.append(
            "Prioritaskan pengeluaran wajib dan tunda belanja non-esensial sampai cashflow kembali positif."
        )
    else:
        recommendations.append(
            "Sisihkan sebagian surplus ke tabungan atau budget wallet sebelum dipakai untuk belanja variabel."
        )

    risk_flags = []
    if net_total < 0:
        risk_flags.append(
            "Cashflow periode ini negatif; pengeluaran lebih besar dari pemasukan."
        )
    if other_category_percent >= 10:
        risk_flags.append(
            f"Kategori di luar top kategori masih {other_category_percent:.1f}%, laporan bisa kurang tajam."
        )

    return {
        "period": period,
        "summary": summary,
        "highlights": highlights[:3],
        "recommendations": recommendations[:2],
        "risk_flags": risk_flags[:2],
    }


def _format_rupiah(value: float) -> str:
    amount = int(round(value))
    return f"Rp {amount:,}".replace(",", ".")


OUTAGE_MAX_AMOUNT = 1_000_000_000_000
OUTAGE_FALLBACK_CONFIDENCE = 0.5


def _parse_outage_amount(raw: str, suffix: str) -> float | None:
    """Ubah nominal tertulis yang eksplisit menjadi angka, atau None bila ambigu."""
    if not re.fullmatch(r"\d[\d.,]*", raw or ""):
        return None
    if "," in raw and "." in raw:
        return None
    separator = "," if "," in raw else ("." if "." in raw else None)
    if separator is None:
        number = raw
    else:
        groups = raw.split(separator)
        if any(not group for group in groups):
            return None
        if not suffix and separator == "." and len(groups[0]) <= 3 and all(
            len(group) == 3 for group in groups[1:]
        ):
            number = "".join(groups)
        elif len(groups) == 2 and suffix and len(groups[1]) <= 2:
            number = f"{groups[0]}.{groups[1]}"
        else:
            return None
    try:
        base = float(number)
    except ValueError:
        return None
    if suffix in {"rb", "ribu"}:
        base *= 1_000
    elif suffix in {"jt", "juta"}:
        base *= 1_000_000
    if not math.isfinite(base) or base <= 0 or base > OUTAGE_MAX_AMOUNT:
        return None
    return float(round(base, 2))


def _outage_explicit_amount(user_text: str) -> float | None:
    """Satu nominal rupiah yang benar-benar tertulis, atau None bila ambigu.

    Batasan ini khusus jalur outage: kuantitas ("2 kopi"), nomor identitas, dan
    nominal campur tidak boleh berubah menjadi transaksi keuangan.
    """
    text = (user_text or "").lower()
    # Date cleanup strips boundary punctuation, so check signed money first.
    if re.search(r"[-−]\s*(?:rp\.?\s*)?\d|\brp\.?\s*[-−]\s*\d", text):
        return None
    without_dates = _remove_date_mentions(text)
    pattern = re.compile(
        r"(?<![\w.,])(?:rp\.?\s*(\d(?:[\d.,]*\d)?)|"
        r"(\d(?:[\d.,]*\d)?)\s*(rb|ribu|jt|juta))(?!\w|[.,]\d)"
    )
    matches = list(pattern.finditer(without_dates))
    if len(matches) != 1:
        return None
    match = matches[0]
    # Do not return the Rp prefix amount if a scale token follows it.
    if match.group(1) and re.match(
        r"\s*(?:rb|ribu|jt|juta|k|m)\b", without_dates[match.end():]
    ):
        return None
    remainder = f"{without_dates[: match.start()]} {without_dates[match.end():]}"
    if re.search(r"\d", remainder):
        return None
    return _parse_outage_amount(
        (match.group(1) or match.group(2) or "").strip(),
        (match.group(3) or "").lower(),
    )


def _outage_fallback_extraction(user_text: str) -> dict:
    """Draf konservatif saat semua provider gagal; selalu wajib dikonfirmasi."""
    amount = _outage_explicit_amount(user_text)
    if amount is None:
        return {
            "transactions": [],
            "unclear": (
                "Nominal belum terbaca jelas. Tulis nominalnya, misalnya 45rb "
                "atau Rp 45.000."
            ),
            "local_review_fallback": True,
        }

    local = _extract_transaction_locally(user_text)
    matches = [
        tx for tx in local.get("transactions", [])
        if float(tx.get("amount") or 0) == amount
    ]
    draft = matches[0] if len(matches) == 1 else {
        "type": "expense",
        "amount": amount,
        "category": "other",
        "merchant": None,
        "note": None,
        "wallet_hint": None,
        "date": None,
        "confidence": OUTAGE_FALLBACK_CONFIDENCE,
    }
    draft = {
        **draft,
        "confidence": min(
            float(draft.get("confidence") or 0.0), OUTAGE_FALLBACK_CONFIDENCE
        ),
    }
    return {
        "transactions": [draft],
        "unclear": "Nominal terbaca otomatis. Periksa dulu sebelum menyimpan.",
        "local_review_fallback": True,
    }


def _extract_transaction_locally(user_text: str) -> dict:
    text = (user_text or "").strip().lower()
    segments = _split_text_around_amounts(text)

    transactions = []
    for segment in segments:
        segment_without_date = _remove_date_mentions(segment)
        amount = _extract_amount(segment_without_date)
        if amount <= 0:
            continue
        tx_type = _infer_type(segment)
        category = _infer_category(segment, tx_type)
        wallet_hint = _extract_wallet_hint(segment) or _extract_wallet_hint(text)
        merchant = _extract_merchant(segment)
        date_hint = _extract_relative_date(segment, fallback_text=text)

        confidence = 0.62
        if wallet_hint:
            confidence += 0.14
        if merchant:
            confidence += 0.08
        if category != "other":
            confidence += 0.1
        confidence = min(confidence, 0.94)

        note = re.sub(r"\s+", " ", _strip_amounts(segment_without_date)).strip() or None
        transactions.append(
            {
                "type": tx_type,
                "amount": amount,
                "category": category,
                "merchant": merchant,
                "note": note,
                "wallet_hint": wallet_hint,
                "date": date_hint,
                "confidence": confidence,
            }
        )

    if not transactions:
        return {
            "transactions": [],
            "unclear": "Nominal belum terbaca. Coba tulis seperti 45rb, 120000, atau 1.5jt.",
        }

    has_wallet_hint = any(tx.get("wallet_hint") for tx in transactions)
    return {
        "transactions": transactions,
        "unclear": None
        if has_wallet_hint
        else "Wallet belum terbaca otomatis. Pilih wallet saat review.",
    }


def _amount_matches(text: str) -> list[re.Match[str]]:
    spans = _date_spans(text)
    matches = list(
        re.finditer(
            r"(?:rp\s*)?\d+(?:[.,]\d+)?\s*(?:rb|ribu|jt|juta|k|m)\b|rp\s*[\d.,]+|\b\d[\d.]{3,}\b|\b\d{4,}\b",
            text,
        )
    )
    return [
        match
        for match in matches
        if not any(match.start() < end and match.end() > start for start, end in spans)
    ]


def _split_text_around_amounts(text: str) -> list[str]:
    matches = _amount_matches(text)
    if len(matches) < 2:
        return [text]

    segments: list[str] = []
    for index, match in enumerate(matches):
        start = 0 if index == 0 else matches[index - 1].end()
        end = len(text) if index == len(matches) - 1 else match.end()
        segment = re.sub(
            r"^\s*(?:dan|lalu|terus|kemudian|,|;|\+)\s*",
            "",
            text[start:end],
            flags=re.IGNORECASE,
        ).strip()
        if segment:
            segments.append(segment)
    return segments or [text]


def _strip_amounts(text: str) -> str:
    return re.sub(
        r"(?:rp\s*)?\d+(?:[.,]\d+)?\s*(?:rb|ribu|jt|juta|k|m)\b|rp\s*[\d.,]+|\b\d[\d.]{3,}\b|\b\d{4,}\b",
        " ",
        text,
        flags=re.IGNORECASE,
    ).strip(" ,.;:-")


MONTH_ALIASES: dict[str, int] = {
    "januari": 1,
    "jan": 1,
    "februari": 2,
    "feb": 2,
    "maret": 3,
    "mar": 3,
    "april": 4,
    "apr": 4,
    "mei": 5,
    "may": 5,
    "juni": 6,
    "jun": 6,
    "juli": 7,
    "jul": 7,
    "agustus": 8,
    "agu": 8,
    "aug": 8,
    "september": 9,
    "sep": 9,
    "oktober": 10,
    "okt": 10,
    "oct": 10,
    "november": 11,
    "nov": 11,
    "desember": 12,
    "des": 12,
    "dec": 12,
}


def _safe_iso_date(year: int, month: int, day: int) -> str | None:
    try:
        return datetime(year, month, day).date().isoformat()
    except ValueError:
        return None


def _parse_year(value: str | None, fallback_year: int) -> int:
    if not value:
        return fallback_year
    return 2000 + int(value) if len(value) == 2 else int(value)


def _find_date_span(
    text: str, fallback_year: int | None = None
) -> tuple[str, int, int] | None:
    year = fallback_year or datetime.now(timezone.utc).date().year
    month_names = "|".join(MONTH_ALIASES)
    named_match = re.search(
        rf"\b(?:tanggal|tgl|pada)?\s*(\d{{1,2}})\s+({month_names})\s*(\d{{2,4}})?\b",
        text,
        flags=re.IGNORECASE,
    )
    if named_match:
        parsed = _safe_iso_date(
            _parse_year(named_match.group(3), year),
            MONTH_ALIASES[named_match.group(2).lower()],
            int(named_match.group(1)),
        )
        if parsed:
            return parsed, named_match.start(), named_match.end()

    numeric_full_match = re.search(
        r"\b(?:tanggal|tgl|pada)?\s*(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})\b",
        text,
        flags=re.IGNORECASE,
    )
    numeric_short_match = re.search(
        r"\b(?:tanggal|tgl|pada)\s*(\d{1,2})[/-](\d{1,2})\b", text, flags=re.IGNORECASE
    )
    numeric_match = numeric_full_match or numeric_short_match
    if numeric_match:
        parsed = _safe_iso_date(
            _parse_year(
                numeric_match.group(3) if len(numeric_match.groups()) >= 3 else None,
                year,
            ),
            int(numeric_match.group(2)),
            int(numeric_match.group(1)),
        )
        if parsed:
            return parsed, numeric_match.start(), numeric_match.end()

    iso_match = re.search(r"\b(20\d{2})-(\d{2})-(\d{2})\b", text)
    if iso_match:
        parsed = _safe_iso_date(
            int(iso_match.group(1)), int(iso_match.group(2)), int(iso_match.group(3))
        )
        if parsed:
            return parsed, iso_match.start(), iso_match.end()

    return None


def _date_spans(text: str) -> list[tuple[int, int]]:
    spans: list[tuple[int, int]] = []
    offset = 0
    remaining = text
    while remaining:
        found = _find_date_span(remaining)
        if not found:
            break
        _, start, end = found
        spans.append((offset + start, offset + end))
        offset += end
        remaining = remaining[end:]
    return spans


def _remove_date_mentions(text: str) -> str:
    current = text
    while True:
        found = _find_date_span(current)
        if not found:
            break
        _, start, end = found
        current = f"{current[:start]} {current[end:]}"
    return re.sub(r"\s+", " ", current).strip(" ,.;:-")


def _extract_amount(text: str) -> float:
    matches = list(re.finditer(r"(\d+(?:[.,]\d+)?)\s*(rb|ribu|jt|juta|k|m)?", text))
    if not matches:
        return 0.0

    values: list[float] = []
    for match in matches:
        raw = (match.group(1) or "").replace(".", "").replace(",", ".")
        suffix = (match.group(2) or "").lower()
        try:
            base = float(raw)
        except ValueError:
            continue
        if suffix in {"rb", "ribu", "k"}:
            base *= 1_000
        elif suffix in {"jt", "juta", "m"}:
            base *= 1_000_000
        values.append(base)

    return float(round(max(values) if values else 0.0))


def _infer_type(text: str) -> str:
    income_keywords = [
        "gaji",
        "bonus",
        "masuk",
        "pemasukan",
        "dibayar",
        "refund",
        "transfer masuk",
    ]
    return (
        "income" if any(keyword in text for keyword in income_keywords) else "expense"
    )


def _infer_category(text: str, tx_type: str) -> str:
    if tx_type == "income":
        if "gaji" in text:
            return "salary"
        if "freelance" in text or "proyek" in text:
            return "freelance"
        if "investasi" in text or "dividen" in text:
            return "investment"
        return "other"

    if any(word in text for word in ["makan", "sarapan", "kopi", "warteg", "resto"]):
        return "food"
    if any(word in text for word in ["bensin", "transport", "parkir", "tol"]):
        return "transport"
    if any(word in text for word in ["belanja", "supermarket", "minimarket"]):
        return "shopping"
    if any(word in text for word in ["obat", "dokter", "klinik"]):
        return "health"
    if any(word in text for word in ["bioskop", "hiburan", "netflix", "game"]):
        return "entertainment"
    if any(word in text for word in ["kursus", "buku", "sekolah"]):
        return "education"
    if any(word in text for word in ["listrik", "internet", "air", "kontrakan"]):
        return "housing"
    return "other"


def _extract_wallet_hint(text: str) -> str | None:
    match = re.search(r"(?:pakai|lewat|via|dengan)\s+([a-z0-9\s._-]+)", text)
    if not match:
        return None
    return match.group(1).strip() or None


def _extract_merchant(text: str) -> str | None:
    match = re.search(
        r"(?:di|ke)\s+([a-z0-9\s._-]+?)(?:\s+(?:pakai|lewat|via|dengan)\s+|$)", text
    )
    if not match:
        return None
    merchant = match.group(1).strip()
    return merchant or None


def _extract_relative_date(text: str, fallback_text: str | None = None) -> str:
    today = datetime.now(timezone.utc).date()
    found = _find_date_span(text, today.year)
    if found:
        return found[0]

    if "kemarin" in text:
        return (today - timedelta(days=1)).isoformat()
    if "besok" in text:
        return (today + timedelta(days=1)).isoformat()
    if "hari ini" in text:
        return today.isoformat()

    if fallback_text and fallback_text != text:
        fallback_date = _extract_relative_date(fallback_text)
        if fallback_date != today.isoformat():
            return fallback_date
    return today.isoformat()
