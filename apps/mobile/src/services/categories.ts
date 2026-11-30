import { supabase } from '../lib/supabase';
import { getCurrentUserId } from './currentUser';
import {
  getCategoryCanonicalId,
  getDefaultCategoryCreates,
  getMissingDefaultCategoryCreates,
} from './category-taxonomy';

export interface CategoryCreate {
  name: string;
  icon?: string;
  type?: 'income' | 'expense' | null;
  color?: string | null;
  visual_locked_by_user?: boolean;
}

export interface CategoryVisualUpdate {
  icon?: string | null;
  color?: string | null;
  visual_locked_by_user?: boolean;
}

export interface Category {
  id: string;
  user_id: string;
  name: string;
  icon: string | null;
  color: string | null;
  /** Induk kategori (dua tingkat). null = induk itu sendiri. */
  parent_id?: string | null;
  is_archived?: boolean;
  merged_into?: string | null;
  visual_locked_by_user: boolean;
  is_default: boolean;
  type: 'income' | 'expense' | null;
  created_at: string;
}

const defaultCategories: Array<Required<Pick<CategoryCreate, 'name' | 'icon' | 'type'>>> = getDefaultCategoryCreates();

function isMissingColumn(error: unknown, column: string) {
  const anyError = error as { code?: string; message?: string } | null;
  return (
    anyError?.code === '42703' ||
    anyError?.code === 'PGRST204' ||
    new RegExp(`column .*${column}|${column} .*does not exist|schema cache`, 'i').test(anyError?.message ?? '')
  );
}

function isMissingTypeColumn(error: unknown) {
  return isMissingColumn(error, 'type');
}

function isMissingVisualColumn(error: unknown) {
  return isMissingColumn(error, 'color') || isMissingColumn(error, 'visual_locked_by_user');
}

function normalizeCategory(row: any): Category {
  return {
    ...row,
    type: row.type ?? null,
    color: row.color ?? null,
    parent_id: row.parent_id ?? null,
    is_archived: Boolean(row.is_archived),
    merged_into: row.merged_into ?? null,
    visual_locked_by_user: Boolean(row.visual_locked_by_user),
  } as Category;
}

export async function createCategory(category: CategoryCreate): Promise<Category> {
  const userId = await getCurrentUserId();

  const payload: Record<string, unknown> = {
    user_id: userId,
    name: category.name,
    icon: category.icon ?? 'otherExpenses',
    is_default: false,
  };
  if (category.type) payload.type = category.type;
  if (category.color) payload.color = category.color;
  if (typeof category.visual_locked_by_user === 'boolean') {
    payload.visual_locked_by_user = category.visual_locked_by_user;
  }

  let response = await supabase
    .from('categories')
    .insert(payload)
    .select()
    .single();

  if (response.error && (isMissingTypeColumn(response.error) || isMissingVisualColumn(response.error))) {
    const { type: _type, color: _color, visual_locked_by_user: _visualLocked, ...fallbackPayload } = payload;
    response = await supabase
      .from('categories')
      .insert(fallbackPayload)
      .select()
      .single();
  }

  if (response.error) throw response.error;
  return normalizeCategory(response.data);
}

async function insertDefaultCategories(categoriesToInsert = defaultCategories): Promise<Category[]> {
  if (categoriesToInsert.length === 0) return [];
  const userId = await getCurrentUserId();
  const payloadWithType = categoriesToInsert.map((category) => ({
    user_id: userId,
    name: category.name,
    icon: category.icon,
    type: category.type,
    is_default: true,
  }));

  let response = await supabase
    .from('categories')
    .insert(payloadWithType)
    .select();

  if (response.error && (isMissingTypeColumn(response.error) || isMissingVisualColumn(response.error))) {
    const payloadWithoutType = payloadWithType.map(({ type: _type, ...item }) => item);
    response = await supabase
      .from('categories')
      .insert(payloadWithoutType)
      .select();
  }

  if (response.error) throw response.error;
  return (response.data ?? []).map(normalizeCategory);
}

/**
 * Satu kategori kanonik = satu baris di UI.
 *
 * Riwayat: seed lama menulis label Indonesia ("Kartu Kredit") sementara seed
 * baru menulis label Inggris ("Credit Card"), jadi satu user bisa punya dua
 * baris untuk kategori yang sama. Kategori kembar itu membuat picker dan
 * "Kelola budget" menampilkan dua entri identik. Dedup di sini menyembunyikan
 * baris kedua (data tetap utuh; skrip repair terpisah merapikannya).
 *
 * Preferensi: default lebih dulu, lalu baris terlama supaya transaksi lama
 * tetap menunjuk baris yang ditampilkan.
 */
export function dedupeCategoriesByCanonicalId(categories: Category[]): Category[] {
  const chosen = new Map<string, Category>();
  for (const category of categories) {
    const key = getCategoryCanonicalId(category.name) ?? category.name.toLowerCase();
    const current = chosen.get(key);
    if (!current) {
      chosen.set(key, category);
      continue;
    }
    const candidateRank = [category.is_default ? 0 : 1, category.created_at ?? ''] as const;
    const currentRank = [current.is_default ? 0 : 1, current.created_at ?? ''] as const;
    const candidateWins =
      candidateRank[0] < currentRank[0] ||
      (candidateRank[0] === currentRank[0] && candidateRank[1] < currentRank[1]);
    if (candidateWins) chosen.set(key, category);
  }
  return Array.from(chosen.values());
}

export async function listCategories(): Promise<Category[]> {
  let response = await supabase
    .from('categories')
    .select('*')
    .order('name', { ascending: true });

  if (response.error && isMissingTypeColumn(response.error)) {
    response = await supabase
      .from('categories')
      .select('id,user_id,name,icon,is_default,created_at')
      .order('name', { ascending: true });
  }

  if (response.error) throw response.error;

  const categories = (response.data ?? []).map(normalizeCategory);
  if (categories.length > 0) {
    const defaultNames = categories
      .filter((category) => category.is_default === true)
      .map((category) => category.name);
    if (defaultNames.length === 0) return dedupeCategoriesByCanonicalId(categories);

    const missingDefaults = getMissingDefaultCategoryCreates(defaultNames);
    if (missingDefaults.length === 0) return dedupeCategoriesByCanonicalId(categories);
    const inserted = await insertDefaultCategories(missingDefaults);
    return dedupeCategoriesByCanonicalId([...categories, ...inserted]).sort((left, right) =>
      left.name.localeCompare(right.name),
    );
  }

  return dedupeCategoriesByCanonicalId(await insertDefaultCategories());
}

export async function updateCategory(id: string, updates: Partial<CategoryCreate>): Promise<Category> {
  let response = await supabase
    .from('categories')
    .update(updates)
    .eq('id', id)
    .select()
    .single();

  if (response.error && (isMissingTypeColumn(response.error) || isMissingVisualColumn(response.error))) {
    const { type: _type, color: _color, visual_locked_by_user: _visualLocked, ...fallbackUpdates } = updates;
    response = await supabase
      .from('categories')
      .update(fallbackUpdates)
      .eq('id', id)
      .select()
      .single();
  }

  if (response.error) throw response.error;
  return normalizeCategory(response.data);
}

export async function updateCategoryVisual(
  id: string,
  visual: CategoryVisualUpdate,
): Promise<Category> {
  return updateCategory(id, {
    icon: visual.icon ?? undefined,
    color: visual.color ?? undefined,
    visual_locked_by_user: visual.visual_locked_by_user ?? true,
  });
}

export async function deleteCategory(id: string): Promise<void> {
  const { error } = await supabase.from('categories').delete().eq('id', id);

  if (error) throw error;
}
