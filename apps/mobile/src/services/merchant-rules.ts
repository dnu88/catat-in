import type { SupabaseClient } from "@supabase/supabase-js";
import { areCategoryNamesEquivalent, isCategoryAvailable, type CategoryIdentityRow } from "./category-taxonomy";

/**
 * Aturan merchant → kategori yang dipelajari dari koreksi user (prinsip 3,
 * discipline mode). Setiap kali user mengubah kategori sebuah draf yang punya
 * merchant, satu aturan ditulis; catatan berikutnya dengan merchant yang sama
 * memakai kategori itu SEBELUM tebakan AI dipakai.
 *
 * Tabel: `merchant_category_rules` (RLS per user/household — lihat migrasi
 * 202611280001_category_discipline.sql).
 */

export type MerchantRule = {
	id: string;
	merchant_norm: string;
	category_name: string;
	category_id: string | null;
	source: string;
	hits: number;
};

type RuleRow = {
	id: string;
	merchant_norm: string;
	category_id: string | null;
	source: string;
	hits: number;
	categories?: { name: string | null } | null;
};

function normalizeMerchant(merchant: string): string {
	return merchant.trim().toLowerCase().replace(/\s+/g, " ");
}

export async function listMerchantRules(
	supabase: SupabaseClient,
	userKey: string,
	householdId: string | null,
): Promise<MerchantRule[]> {
	let query = supabase
		.from("merchant_category_rules")
		.select("id, merchant_norm, category_id, source, hits, categories(name)")
		.eq("user_id", userKey)
		.order("hits", { ascending: false })
		.limit(100);
	query = householdId
		? query.eq("household_id", householdId)
		: query.is("household_id", null);

	const { data, error } = await query;
	if (error) throw error;
	return ((data ?? []) as unknown as RuleRow[]).map((row) => ({
		id: row.id,
		merchant_norm: row.merchant_norm,
		category_name: row.categories?.name ?? "",
		category_id: row.category_id,
		source: row.source,
		hits: row.hits ?? 0,
	}));
}

export async function upsertMerchantRule(
	supabase: SupabaseClient,
	userKey: string,
	householdId: string | null,
	merchant: string,
	categoryName: string,
	categoryId: string | null,
): Promise<void> {
	const merchantNorm = normalizeMerchant(merchant);
	if (!merchantNorm) return;

	const existingQuery = supabase
		.from("merchant_category_rules")
		.select("id, hits, category_id, categories(name)")
		.eq("user_id", userKey)
		.eq("merchant_norm", merchantNorm);
	const { data: existing, error: selectError } = await (householdId
		? existingQuery.eq("household_id", householdId)
		: existingQuery.is("household_id", null)).limit(1);

	if (selectError) throw selectError;

	const prevRow = (existing ?? [])[0] as
		| { id: string; hits: number; category_id: string | null; categories?: Array<{ name: string | null }> | { name: string | null } | null }
		| undefined;
	const resolvedCategoryId = categoryId ?? prevRow?.category_id ?? null;
	if (prevRow) {
		await supabase
			.from("merchant_category_rules")
			.update({
				category_id: resolvedCategoryId,
				hits: (prevRow.hits ?? 0) + 1,
				updated_at: new Date().toISOString(),
			})
			.eq("id", prevRow.id);
		return;
	}

	// `category_id` is NOT NULL and the table has no `category_name` column, so a
	// rule can only be recorded when the caller resolved a real category id.
	if (!resolvedCategoryId) return;

	await supabase.from("merchant_category_rules").insert({
		user_id: userKey,
		household_id: householdId,
		merchant_norm: merchantNorm,
		category_id: resolvedCategoryId,
		source: "user_correction",
		hits: 1,
	});
}

/**
 * Terapkan aturan ke draf: kategori dari aturan menang atas tebakan AI untuk
 * merchant yang sama (hanya bila kategori aturan benar-benar berbeda dari
 * tebakan dan masih cocok tipe transaksi).
 */
export function applyMerchantRulesToDrafts(
	drafts: Array<{ merchant: string | null; categoryName?: string; category?: string; categoryId?: string; transactionType?: string; suggestedCategory?: string | null }>,
	rules: MerchantRule[],
	categories?: readonly CategoryIdentityRow[],
): number {
	if (rules.length === 0) return 0;
	let applied = 0;
	for (const draft of drafts) {
		if (!draft.merchant?.trim()) continue;
		const norm = normalizeMerchant(draft.merchant);
		const rule = rules.find((item) => item.merchant_norm === norm);
		if (!rule) continue;
		const category = categories?.find((row) => row.id && row.id === rule.category_id &&
			draft.transactionType !== "transfer" && isCategoryAvailable(row, draft.transactionType ?? ""));
		if (categories && !category) continue;
		const name = category?.name ?? rule.category_name;
		if (!name) continue;
		const current = draft.categoryName ?? draft.category ?? "";
		if (category ? draft.categoryId !== category.id || current !== name : !areCategoryNamesEquivalent(current, name)) {
			if (draft.categoryName != null) draft.categoryName = name;
			else if (draft.category != null) draft.category = name;
			if (category?.id) draft.categoryId = category.id;
			// Aturan menang — saran AI untuk merchant ini tidak lagi relevan.
			draft.suggestedCategory = null;
			applied++;
		}
	}
	return applied;
}
