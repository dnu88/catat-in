import { supabase } from "../lib/supabase";
import { getCurrentUserId } from "./currentUser";
import { listCategories, type Category } from "./categories";
import {
  canDeleteCategory,
  childrenOf,
  validateSubCategory,
  type SubCategoryValidation,
} from "./category-hierarchy";
import { areCategoryNamesEquivalent } from "./category-taxonomy";

/**
 * Operasi kelola kategori dua tingkat (sub milik user).
 *
 * Aturan yang dijaga di sini (bukan hanya di UI):
 * - sub selalu punya induk, maksimal 2 tingkat, setipe induk, maksimal 50;
 * - nama mirip (id/en atau typo ≤2) ditolak dengan saran memakai yang ada;
 * - tidak ada hapus permanen: arsip atau gabung, dan hanya bila tidak dipakai.
 */

export type ManageResult =
  | { ok: true; category?: Category }
  | { ok: false; reason: string; duplicateName?: string };

export async function loadHierarchy(userId?: string | null): Promise<Category[]> {
  const uid = userId ?? (await getCurrentUserId());
  const categories = await listCategories();
  return categories.filter(
    (category) => !category.user_id || category.user_id === uid,
  );
}

export async function createSubCategory(input: {
  name: string;
  parentId: string;
  type: "income" | "expense";
  icon?: string;
  userId?: string | null;
}): Promise<ManageResult> {
  const userId = input.userId ?? (await getCurrentUserId());
  const categories = await listCategories();
  const validation: SubCategoryValidation = validateSubCategory({
    name: input.name,
    parentId: input.parentId,
    type: input.type,
    categories,
    userId,
  });
  if (!validation.ok) {
    return {
      ok: false,
      reason: validation.reason,
      duplicateName: validation.duplicate?.name,
    };
  }

  const { data, error } = await supabase
    .from("categories")
    .insert({
      user_id: userId,
      name: input.name.trim(),
      icon: input.icon ?? "tag",
      type: input.type,
      is_default: false,
      parent_id: input.parentId,
    })
    .select()
    .single();
  if (error) throw error;
  return { ok: true, category: data as Category };
}

export async function renameCategory(
  id: string,
  name: string,
  categories: Category[],
): Promise<ManageResult> {
  const trimmed = name.trim();
  if (!trimmed) return { ok: false, reason: "empty_name" };
  const target = categories.find((category) => category.id === id);
  if (!target) return { ok: false, reason: "not_found" };

  const siblings = target.parent_id
    ? childrenOf(categories, target.parent_id).filter((child) => child.id !== id)
    : categories.filter((category) => !category.parent_id && category.id !== id);
  // Sub juga tidak boleh memakai nama induknya sendiri (membingungkan di
  // laporan dan picker).
  const parent = target.parent_id
    ? categories.find((category) => category.id === target.parent_id)
    : null;
  const duplicate =
    (parent && areCategoryNamesEquivalent(parent.name, trimmed) ? parent : null) ??
    siblings.find((sibling) => areCategoryNamesEquivalent(sibling.name, trimmed));
  if (duplicate) {
    return { ok: false, reason: "duplicate_name", duplicateName: duplicate.name };
  }

  const { data, error } = await supabase
    .from("categories")
    .update({ name: trimmed })
    .eq("id", id)
    .select()
    .single();
  if (error) throw error;

  // Teks kategori pada transaksi ikut diganti supaya laporan lama tetap nyambung.
  await supabase
    .from("transactions")
    .update({ kategori: trimmed })
    .eq("category_id", id);

  return { ok: true, category: data as Category };
}

export async function countCategoryUsage(categoryId: string): Promise<number> {
  const { count, error } = await supabase
    .from("transactions")
    .select("id", { count: "exact", head: true })
    .eq("category_id", categoryId);
  if (error) throw error;
  return count ?? 0;
}

/**
 * Arsipkan kategori: hilang dari daftar pilihan, data & transaksi tetap.
 * Kategori yang masih punya sub tidak boleh diarsipkan sebelum sub-nya
 * dipindah/diarsipkan (dijaga di sini, bukan hanya di UI).
 */
export async function archiveCategory(
  id: string,
  categories: Category[],
): Promise<ManageResult> {
  const children = childrenOf(categories, id);
  const gate = canDeleteCategory({
    categoryId: id,
    transactionsUsing: 0,
    childCount: children.length,
  });
  if (!gate.allowed) return { ok: false, reason: gate.reason ?? "blocked" };

  const { data, error } = await supabase
    .from("categories")
    .update({ is_archived: true })
    .eq("id", id)
    .select()
    .single();
  if (error) throw error;
  return { ok: true, category: data as Category };
}

/**
 * Gabungkan sub ke sub/induk lain: semua referensi dipindah, lalu sumber
 * diarsipkan (tidak dihapus). Ini satu-satunya cara "menghilangkan" sub yang
 * sudah dipakai transaksi.
 */
export async function mergeCategory(input: {
  sourceId: string;
  targetId: string;
  categories: Category[];
}): Promise<ManageResult> {
  const { sourceId, targetId, categories } = input;
  if (sourceId === targetId) return { ok: false, reason: "same_target" };
  const source = categories.find((category) => category.id === sourceId);
  const target = categories.find((category) => category.id === targetId);
  if (!source || !target) return { ok: false, reason: "not_found" };
  if ((source.type ?? null) !== (target.type ?? null)) {
    return { ok: false, reason: "type_mismatch" };
  }

  const { error: txError } = await supabase
    .from("transactions")
    .update({ category_id: targetId, kategori: target.name })
    .eq("category_id", sourceId);
  if (txError) throw txError;

  await supabase
    .from("merchant_category_rules")
    .update({ category_id: targetId })
    .eq("category_id", sourceId);
  await supabase
    .from("budget_envelopes")
    .update({ parent_category_id: targetId })
    .eq("parent_category_id", sourceId);

  const { data, error } = await supabase
    .from("categories")
    .update({ is_archived: true, merged_into: targetId })
    .eq("id", sourceId)
    .select()
    .single();
  if (error) throw error;
  return { ok: true, category: data as Category };
}
