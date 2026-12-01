import {
  areCategoryNamesEquivalent,
  getCategoryCanonicalId,
} from "./category-taxonomy";

/**
 * Helper murni untuk kategori dua tingkat (induk tetap Kaswise + sub milik user).
 *
 * Semua fungsi di sini bebas dari Supabase supaya bisa diuji tanpa jaringan dan
 * dipakai ulang oleh picker, kelola kategori, laporan, dan backend prompt.
 */

export type CategoryNode = {
  id: string;
  user_id?: string | null;
  name: string;
  parent_id?: string | null;
  type?: "income" | "expense" | null;
  is_default?: boolean;
  is_archived?: boolean;
  merged_into?: string | null;
};

export type CategoryTreeNode = CategoryNode & {
  children: CategoryNode[];
};

export const MAX_SUB_CATEGORIES_PER_USER = 50;
export const SUB_CATEGORY_SOFT_WARNING = 40;

export function isParent(category: CategoryNode): boolean {
  return !category.parent_id;
}

export function activeCategories(categories: CategoryNode[]): CategoryNode[] {
  return categories.filter((category) => category.is_archived !== true);
}

export function childrenOf(categories: CategoryNode[], parentId: string): CategoryNode[] {
  return activeCategories(categories).filter((category) => category.parent_id === parentId);
}

/** Bangun pohon 2 tingkat: induk (tanpa parent_id) + anak-anaknya. */
export function buildCategoryTree(categories: CategoryNode[]): CategoryTreeNode[] {
  const active = activeCategories(categories);
  const parents = active.filter(isParent);
  const byParent = new Map<string, CategoryNode[]>();
  for (const category of active) {
    if (!category.parent_id) continue;
    const bucket = byParent.get(category.parent_id) ?? [];
    bucket.push(category);
    byParent.set(category.parent_id, bucket);
  }
  return parents.map((parent) => ({
    ...parent,
    children: (byParent.get(parent.id) ?? []).sort((a, b) => a.name.localeCompare(b.name)),
  }));
}

/**
 * Induk efektif dari sebuah kategori. Transaksi boleh menunjuk sub atau induk;
 * laporan selalu memakai nilai ini.
 */
export function resolveCategoryRootId(
  categoryId: string | null | undefined,
  categories: CategoryNode[],
): string | null {
  if (!categoryId) return null;
  const byId = new Map(categories.map((category) => [category.id, category]));
  const seen = new Set<string>();
  let current = byId.get(categoryId) ?? null;
  while (current?.parent_id && !seen.has(current.id)) {
    seen.add(current.id);
    const parent = byId.get(current.parent_id);
    if (!parent) return current.parent_id;
    current = parent;
  }
  return current?.id ?? null;
}

function normalizeName(value: string | null | undefined) {
  return (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Pasangan kata id/en yang sering dipakai user untuk sub yang sama. Taksonomi
 * induk punya alias sendiri; daftar ini khusus sub buatan user supaya "Coffee"
 * tidak lolos berdampingan dengan "Kopi".
 */
const SUB_NAME_PAIRS: Array<[string, string]> = [
  ["kopi", "coffee"],
  ["makan", "eat"],
  ["sarapan", "breakfast"],
  ["bensin", "fuel"],
  ["parkir", "parking"],
  ["listrik", "electricity"],
  ["air", "water"],
  ["obat", "medicine"],
  ["dokter", "doctor"],
  ["gaji", "salary"],
  ["hadiah", "gift"],
  ["donasi", "donation"],
  ["investasi", "investment"],
  ["tabungan", "savings"],
  ["arisan", "social fund"],
];

export function areSubNamesEquivalent(left: string, right: string): boolean {
  if (areCategoryNamesEquivalent(left, right)) return true;
  const a = normalizeName(left);
  const b = normalizeName(right);
  if (!a || !b) return false;
  if (a === b) return true;
  return SUB_NAME_PAIRS.some(
    ([id, en]) => (a === id && b === en) || (a === en && b === id),
  );
}

/** Levenshtein terbatas: cukup tahu jarak ≤ 2 untuk saran "sudah ada". */
export function nameDistance(left: string, right: string): number {
  const a = normalizeName(left);
  const b = normalizeName(right);
  if (a === b) return 0;
  if (!a.length || !b.length) return Math.max(a.length, b.length);
  const prev = new Array(b.length + 1).fill(0).map((_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const temp = prev[j];
      prev[j] = Math.min(
        prev[j] + 1,
        prev[j - 1] + 1,
        diagonal + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      diagonal = temp;
    }
  }
  return prev[b.length];
}

export function findSimilarCategory(
  name: string,
  candidates: CategoryNode[],
): CategoryNode | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  for (const candidate of candidates) {
    if (areSubNamesEquivalent(candidate.name, trimmed)) return candidate;
    // Ambang toleransi harus ikut panjang nama: "Kopi" vs "Roti" berjarak 2
    // huruf tapi maknanya beda, sementara "Kopi" vs "Kopy" jelas typo.
    const shortest = Math.min(candidate.name.trim().length, trimmed.length);
    const tolerance = Math.max(1, Math.floor(shortest * 0.34));
    if (nameDistance(candidate.name, trimmed) <= tolerance) return candidate;
  }
  return null;
}

export type SubCategoryRejection =
  | "empty_name"
  | "missing_parent"
  | "parent_not_found"
  | "parent_is_sub"
  | "type_mismatch"
  | "duplicate_name"
  | "limit_reached";

export type SubCategoryValidation =
  | { ok: true; duplicate?: never; warning?: string }
  | { ok: false; reason: SubCategoryRejection; duplicate?: CategoryNode; warning?: string };

/**
 * Validasi pembuatan sub. Aturan (disetujui Danu):
 * - induk wajib dan harus induk (bukan sub lain) → maksimal 2 tingkat;
 * - tipe anak = tipe induk (pemasukan & pengeluaran tetap terpisah);
 * - nama mirip (id/en atau jarak ≤2) → tolak dengan saran memakai yang ada;
 * - batas 50 sub aktif per user, peringatan lunak di 40.
 */
export function validateSubCategory(input: {
  name: string;
  parentId: string | null | undefined;
  type: "income" | "expense";
  categories: CategoryNode[];
  userId?: string | null;
  limit?: number;
  warningAt?: number;
}): SubCategoryValidation {
  const limit = input.limit ?? MAX_SUB_CATEGORIES_PER_USER;
  const warningAt = input.warningAt ?? SUB_CATEGORY_SOFT_WARNING;
  const name = input.name.trim();
  if (!name) return { ok: false, reason: "empty_name" };
  if (!input.parentId) return { ok: false, reason: "missing_parent" };

  const parent = input.categories.find((category) => category.id === input.parentId);
  if (!parent) return { ok: false, reason: "parent_not_found" };
  if (parent.parent_id) return { ok: false, reason: "parent_is_sub" };
  if (parent.type && parent.type !== input.type) return { ok: false, reason: "type_mismatch" };

  const siblings = childrenOf(input.categories, parent.id).filter(
    (child) => !input.userId || !child.user_id || child.user_id === input.userId,
  );
  const duplicate = findSimilarCategory(name, siblings);
  if (duplicate) return { ok: false, reason: "duplicate_name", duplicate };

  const totalSubs = activeCategories(input.categories).filter((category) => {
    if (!category.parent_id) return false;
    return !input.userId || !category.user_id || category.user_id === input.userId;
  }).length;
  if (totalSubs >= limit) return { ok: false, reason: "limit_reached" };

  const warning =
    totalSubs + 1 >= warningAt
      ? `Kamu sudah punya ${totalSubs + 1} sub. Batas ${limit}.`
      : undefined;
  return { ok: true, warning };
}

/**
 * Kategori tidak boleh dihapus permanen kalau masih dipakai. Dipakai UI untuk
 * menampilkan alasan inline dan backend untuk menolak request.
 */
export function canDeleteCategory(input: {
  categoryId: string;
  transactionsUsing: number;
  childCount?: number;
}): { allowed: boolean; reason?: string } {
  if (input.transactionsUsing > 0) {
    return {
      allowed: false,
      reason: `Dipakai ${input.transactionsUsing} transaksi — pakai Arsipkan atau Gabungkan.`,
    };
  }
  if ((input.childCount ?? 0) > 0) {
    return { allowed: false, reason: "Masih punya sub — pindahkan atau arsipkan sub-nya dulu." };
  }
  return { allowed: true };
}

/** Nama induk dari id kanonik (untuk prompt backend & label laporan). */
export function canonicalRootId(nameOrId: string | null | undefined): string | null {
  if (!nameOrId) return null;
  return getCategoryCanonicalId(nameOrId);
}
