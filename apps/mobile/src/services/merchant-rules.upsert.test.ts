import { upsertMerchantRule } from "./merchant-rules";

/**
 * `merchant_category_rules` has no `category_name` column and `category_id` is
 * NOT NULL (see 202611280001_category_discipline.sql). Sending an unknown key
 * fails the whole write, so these tests pin the exact payload shape.
 */
function mockSupabase(existingRows: unknown[]) {
	const updates: Array<Record<string, unknown>> = [];
	const inserts: Array<Record<string, unknown>> = [];

	const chain: Record<string, unknown> = {};
	chain.from = () => chain;
	chain.select = () => chain;
	chain.eq = () => chain;
	chain.is = () => chain;
	chain.limit = async () => ({ data: existingRows, error: null });
	chain.update = (payload: Record<string, unknown>) => {
		updates.push(payload);
		return chain;
	};
	chain.insert = (payload: Record<string, unknown>) => {
		inserts.push(payload);
		return chain;
	};

	return { supabase: chain, updates, inserts };
}

describe("upsertMerchantRule payload", () => {
	it("inserts only schema columns for a new merchant rule", async () => {
		const { supabase, inserts } = mockSupabase([]);

		await upsertMerchantRule(
			supabase as never,
			"user-1",
			null,
			"Indomaret",
			"Groceries",
			"cat-groceries",
		);

		expect(inserts).toHaveLength(1);
		expect(inserts[0]).not.toHaveProperty("category_name");
		expect(inserts[0]).toMatchObject({
			merchant_norm: "indomaret",
			category_id: "cat-groceries",
			source: "user_correction",
			hits: 1,
		});
	});

	it("skips the insert when no category id can be resolved", async () => {
		const { supabase, inserts } = mockSupabase([]);

		await upsertMerchantRule(
			supabase as never,
			"user-1",
			null,
			"Indomaret",
			"Groceries",
			null,
		);

		expect(inserts).toHaveLength(0);
	});

	it("bumps hits on an existing rule without touching category_name", async () => {
		const { supabase, updates, inserts } = mockSupabase([
			{ id: "rule-1", hits: 3, category_id: "cat-groceries", categories: [{ name: "Groceries" }] },
		]);

		await upsertMerchantRule(
			supabase as never,
			"user-1",
			null,
			"Indomaret",
			"Groceries",
			"cat-groceries",
		);

		expect(inserts).toHaveLength(0);
		expect(updates).toHaveLength(1);
		expect(updates[0]).not.toHaveProperty("category_name");
		expect(updates[0]).toMatchObject({ category_id: "cat-groceries", hits: 4 });
	});
});
