import {
	buildEnvelopeProgress,
	getEnvelopeStatus,
	getHomeEnvelopeAlerts,
	createEnvelopeAllocation,
	syncEnvelopeAllocationForTransaction,
	syncEnvelopeAllocationsForBudgetEnvelope,
	listBudgetEnvelopes,
	listEnvelopeAllocations,
	matchEnvelopeForTransaction,
	type BudgetEnvelope,
	type EnvelopeAllocation,
	type EnvelopeTransactionCandidate,
} from "./budget-envelopes";

const envelope = (overrides: Partial<BudgetEnvelope> = {}): BudgetEnvelope => ({
	id: "env-1",
	user_id: "user-1",
	name: "Kopi",
	parent_category_id: "cat-food",
	parent_category_name: "Makan & Minum",
	limit_amount: 250_000,
	start_date: "2026-05-10",
	end_date: "2026-05-25",
	icon: "coffee",
	color: "#4A80F0",
	notes: "Starbucks, Kopi Kenangan, Fore, kopi kampus",
	status: "active",
	created_at: "2026-05-01T00:00:00Z",
	updated_at: "2026-05-01T00:00:00Z",
	...overrides,
});

const allocation = (
	overrides: Partial<EnvelopeAllocation> = {},
): EnvelopeAllocation => ({
	id: "alloc-1",
	transaction_id: "tx-1",
	envelope_id: "env-1",
	amount: 100_000,
	confidence: 0.92,
	needs_review: false,
	transaction_date: "2026-05-15",
	transaction_description: "Kopi Kenangan",
	created_at: "2026-05-15T00:00:00Z",
	updated_at: "2026-05-15T00:00:00Z",
	...overrides,
});

describe("budget envelope helpers", () => {
	it("marks active envelopes as archived after end_date", () => {
		expect(getEnvelopeStatus(envelope(), "2026-05-25")).toBe("active");
		expect(getEnvelopeStatus(envelope(), "2026-05-26")).toBe("archived");
	});

	it("calculates progress only from allocations inside the envelope period", () => {
		const progress = buildEnvelopeProgress(envelope(), [
			allocation({ amount: 90_000, transaction_date: "2026-05-09" }),
			allocation({ amount: 100_000, transaction_date: "2026-05-12" }),
			allocation({ amount: 120_000, transaction_date: "2026-05-20" }),
			allocation({ amount: 80_000, transaction_date: "2026-05-26" }),
		]);

		expect(progress.spent_amount).toBe(220_000);
		expect(progress.remaining_amount).toBe(30_000);
		expect(progress.used_percentage).toBe(88);
		expect(progress.is_near_limit).toBe(true);
		expect(progress.is_over_budget).toBe(false);
	});

	it("calculates over-budget state without blocking transactions", () => {
		const progress = buildEnvelopeProgress(envelope(), [
			allocation({ amount: 258_000 }),
		]);

		expect(progress.remaining_amount).toBe(-8_000);
		expect(progress.is_over_budget).toBe(true);
		expect(progress.over_budget_amount).toBe(8_000);
	});

	it("selects only actionable Home alerts and excludes review-only noise", () => {
		const alerts = getHomeEnvelopeAlerts([
			{
				envelope: envelope({ id: "safe", name: "Ojol" }),
				progress: buildEnvelopeProgress(envelope({ id: "safe" }), [
					allocation({ envelope_id: "safe", amount: 50_000 }),
				]),
				reviewCount: 2,
			},
			{
				envelope: envelope({ id: "near", name: "Kopi" }),
				progress: buildEnvelopeProgress(envelope({ id: "near" }), [
					allocation({ envelope_id: "near", amount: 220_000 }),
				]),
				reviewCount: 0,
			},
			{
				envelope: envelope({ id: "over", name: "Nongkrong" }),
				progress: buildEnvelopeProgress(envelope({ id: "over" }), [
					allocation({ envelope_id: "over", amount: 280_000 }),
				]),
				reviewCount: 1,
			},
		]);

		expect(alerts.map((item) => item.envelope.name)).toEqual([
			"Nongkrong",
			"Kopi",
		]);
	});

	it("matches transaction to envelope using category and notes with confidence", () => {
		const tx: EnvelopeTransactionCandidate = {
			description: "Kopi Kenangan kampus",
			merchant: "Kopi Kenangan",
			categoryName: "Makan & Minum",
			amount: 25_000,
		};

		const match = matchEnvelopeForTransaction(tx, [envelope()]);

		expect(match?.envelope.id).toBe("env-1");
		expect(match?.confidence).toBeGreaterThanOrEqual(0.85);
		expect(match?.needs_review).toBe(false);
	});

	it("keeps low-confidence guesses reviewable", () => {
		const tx: EnvelopeTransactionCandidate = {
			description: "Cafe dekat kampus",
			merchant: "Cafe",
			categoryName: "Makan & Minum",
			amount: 48_000,
		};

		const match = matchEnvelopeForTransaction(tx, [envelope()]);

		expect(match?.envelope.id).toBe("env-1");
		expect(match?.confidence).toBeLessThan(0.85);
		expect(match?.needs_review).toBe(true);
	});
});

describe("budget envelope service query builders", () => {
	it("lists envelopes with parent category and allocations", async () => {
		const calls: string[] = [];
		const chain = {
			select: jest.fn((value: string) => {
				calls.push(`select:${value}`);
				return chain;
			}),
			eq: jest.fn((key: string, value: string) => {
				calls.push(`eq:${key}:${value}`);
				return chain;
			}),
			is: jest.fn((key: string, value: null) => {
				calls.push(`is:${key}:${value}`);
				return chain;
			}),
			order: jest.fn((key: string) => {
				calls.push(`order:${key}`);
				return Promise.resolve({ data: [], error: null });
			}),
		};
		const supabase = { from: jest.fn(() => chain) };

		await listBudgetEnvelopes(supabase as never, "user-1");

		expect(supabase.from).toHaveBeenCalledWith("budget_envelopes");
		expect(calls.some((call) => call.startsWith("select:"))).toBe(true);
		expect(calls).toContain("eq:user_id:user-1");
		expect(calls).toContain("is:household_id:null");
		expect(calls).toContain("order:end_date");
	});

	it("filters household envelopes by household_id", async () => {
		const calls: string[] = [];
		const chain = {
			select: jest.fn((value: string) => {
				calls.push(`select:${value}`);
				return chain;
			}),
			eq: jest.fn((key: string, value: string) => {
				calls.push(`eq:${key}:${value}`);
				return chain;
			}),
			is: jest.fn((key: string, value: null) => {
				calls.push(`is:${key}:${value}`);
				return chain;
			}),
			order: jest.fn((key: string) => {
				calls.push(`order:${key}`);
				return Promise.resolve({ data: [], error: null });
			}),
		};
		const supabase = { from: jest.fn(() => chain) };

		await listBudgetEnvelopes(supabase as never, "user-1", {
			type: "household",
			householdId: "hh-1",
			role: "admin",
		});

		expect(calls).toContain("eq:household_id:hh-1");
		expect(calls).not.toContain("eq:user_id:user-1");
	});

	it("returns no allocations without querying when envelope id list is empty", async () => {
		const supabase = { from: jest.fn() };

		await expect(
			listEnvelopeAllocations(supabase as never, []),
		).resolves.toEqual([]);

		expect(supabase.from).not.toHaveBeenCalled();
	});

	it("maps allocation transaction fields from existing tanggal and catatan columns", async () => {
		const calls: string[] = [];
		const chain = {
			select: jest.fn((value: string) => {
				calls.push(`select:${value}`);
				return chain;
			}),
			in: jest.fn((key: string, values: string[]) => {
				calls.push(`in:${key}:${values.join(",")}`);
				return Promise.resolve({
					data: [
						{
							id: "alloc-1",
							transaction_id: "tx-1",
							envelope_id: "env-1",
							amount: "25000",
							confidence: "0.920",
							needs_review: false,
							created_at: "2026-05-15T00:00:00Z",
							updated_at: "2026-05-15T00:00:00Z",
							transaction: {
								tanggal: "2026-05-15",
								catatan: "Kopi Kenangan kampus",
								merchant: "Kopi Kenangan",
							},
						},
					],
					error: null,
				});
			}),
		};
		const supabase = { from: jest.fn(() => chain) };

		const result = await listEnvelopeAllocations(supabase as never, ["env-1"]);

		expect(supabase.from).toHaveBeenCalledWith(
			"transaction_envelope_allocations",
		);
		expect(calls).toContain(
			"select:*, transaction:transactions(id,tanggal,catatan,merchant)",
		);
		expect(calls).toContain("in:envelope_id:env-1");
		expect(result).toEqual([
			{
				id: "alloc-1",
				transaction_id: "tx-1",
				envelope_id: "env-1",
				amount: 25000,
				confidence: 0.92,
				needs_review: false,
				transaction_date: "2026-05-15",
				transaction_description: "Kopi Kenangan kampus",
				created_at: "2026-05-15T00:00:00Z",
				updated_at: "2026-05-15T00:00:00Z",
			},
		]);
	});

	it("falls back to merchant when allocation transaction catatan is empty", async () => {
		const chain = {
			select: jest.fn(() => chain),
			in: jest.fn(() =>
				Promise.resolve({
					data: [
						{
							id: "alloc-2",
							transaction_id: "tx-2",
							envelope_id: "env-1",
							amount: 48000,
							confidence: null,
							needs_review: true,
							created_at: "2026-05-16T00:00:00Z",
							updated_at: "2026-05-16T00:00:00Z",
							transaction: {
								tanggal: "2026-05-16",
								catatan: null,
								merchant: "Fore Coffee",
							},
						},
					],
					error: null,
				}),
			),
		};
		const supabase = { from: jest.fn(() => chain) };

		const result = await listEnvelopeAllocations(supabase as never, ["env-1"]);

		expect(result[0].transaction_date).toBe("2026-05-16");
		expect(result[0].transaction_description).toBe("Fore Coffee");
	});

	function mockTransactionAllocationSync(
		envelopes: BudgetEnvelope[],
		categories: { id: string; name: string; is_default: boolean }[] = [],
		transactions: Record<string, unknown>[] = [],
		transactionSchema: "current" | "text-only" = "current",
	) {
		const envelopeRows = envelopes.map(({ parent_category_name, ...row }) => ({
			...row,
			category: categories.find(({ id }) => id === row.parent_category_id) ??
				(parent_category_name ? { id: row.parent_category_id, name: parent_category_name } : null),
		}));
		const deleteChain = {
			eq: jest.fn(() => Promise.resolve({ error: null })),
		};
		const envelopeChain = {
			select: jest.fn(() => envelopeChain),
			is: jest.fn(() => envelopeChain),
			eq: jest.fn(() => envelopeChain),
			order: jest.fn(() => Promise.resolve({ data: envelopeRows, error: null })),
		};
		const allocationChain = {
			delete: jest.fn(() => deleteChain),
			insert: jest.fn(() => Promise.resolve({ error: null })),
		};
		const categoryChain = {
			select: jest.fn(() => categoryChain),
			eq: jest.fn((_key: string, id: string) => ({
				maybeSingle: async () => ({ data: categories.find((category) => category.id === id) ?? null, error: null }),
			})),
		};
		let selected = "";
		const transactionChain = {
			select: jest.fn((fields: string) => {
				selected = fields;
				return transactionChain;
			}),
			is: jest.fn(() => transactionChain),
			eq: jest.fn(() => transactionChain),
			then: (resolve: (value: unknown) => void) => {
				const code = transactionSchema === "text-only" && (selected.includes("category_identity:")
					? "PGRST200" : selected.includes("category_id") ? "42703" : null);
				resolve(code ? { data: null, error: { code } } : { data: transactions, error: null });
			},
		};
		const tables = {
			budget_envelopes: envelopeChain,
			categories: categoryChain,
			transactions: transactionChain,
			transaction_envelope_allocations: allocationChain,
		};
		const supabase = { from: jest.fn((table: keyof typeof tables) => tables[table]) };
		return { supabase, deleteBy: deleteChain.eq, insert: allocationChain.insert, envelopeChain, transactionChain };
	}

	const foodExpense = {
		id: "tx-1",
		transaction_type: "expense",
		amount: 35000,
		categoryName: "Food & Beverage",
		description: "Beli kopi",
		merchant: "Kopi Kenangan",
		date: "2026-05-12",
	};
	const household = { type: "household", householdId: "home-1", role: "member" } as const;

	it("allocates the same amount on member save and owner backfill with owner-only category RLS", async () => {
		const memberCategory = { id: "member-food-id", name: "Food & Beverage", type: "expense", is_default: true };
		const ownerCategory = { id: "owner-food-id", name: "Makan & Minum", type: "expense", is_default: true };
		const customCategory = { id: "custom-food-id", name: "Makan & Minum", type: "expense", is_default: false };
		const ownerEnvelope = envelope({
			id: "env-owner", user_id: "owner", parent_category_id: ownerCategory.id,
			parent_category_name: null, name: "Weekly café",
		});
		const customEnvelope = envelope({
			id: "env-custom", user_id: "someone-else", parent_category_id: customCategory.id,
			parent_category_name: null, name: "Food & Beverage",
		});
		const member = mockTransactionAllocationSync([ownerEnvelope, customEnvelope], [memberCategory]);
		const owner = mockTransactionAllocationSync([ownerEnvelope, customEnvelope], [ownerCategory], [
			{ id: foodExpense.id, user_id: "member", type: "expense", nominal: foodExpense.amount,
				kategori: foodExpense.categoryName, tanggal: foodExpense.date,
				category_id: memberCategory.id, category_identity: null },
		]);
		const attach = (mock: typeof member, data: unknown[]) => Object.assign(mock.supabase, {
			rpc: jest.fn().mockResolvedValue({ data, error: null }),
		});
		const memberClient = attach(member, [
			{ reference_kind: "envelope", reference_id: ownerEnvelope.id, category_id: ownerCategory.id, ...ownerCategory },
			{ reference_kind: "envelope", reference_id: customEnvelope.id, category_id: customCategory.id, ...customCategory },
		]);
		await syncEnvelopeAllocationForTransaction(memberClient,
			{ ...foodExpense, categoryId: memberCategory.id, ownerId: "member" }, "member", household);

		const rows = [{ transaction_id: foodExpense.id, envelope_id: ownerEnvelope.id,
			amount: foodExpense.amount, confidence: 0.98, needs_review: false }];
		expect(member.envelopeChain.eq.mock.calls).toEqual([["household_id", "home-1"]]);
		expect(member.insert).toHaveBeenCalledWith(rows);

		const ownerClient = attach(owner, [
			{ reference_kind: "transaction", reference_id: foodExpense.id, category_id: memberCategory.id, ...memberCategory },
			{ reference_kind: "envelope", reference_id: customEnvelope.id, category_id: customCategory.id, ...customCategory },
		]);
		const ownerContext = { ...household, role: "owner" } as const;
		await syncEnvelopeAllocationsForBudgetEnvelope(ownerClient, ownerEnvelope, "owner", ownerContext);
		await syncEnvelopeAllocationsForBudgetEnvelope(ownerClient, customEnvelope, "owner", ownerContext);
		expect(owner.transactionChain.eq.mock.calls).toEqual([["household_id", "home-1"], ["household_id", "home-1"]]);
		expect(owner.insert.mock.calls).toEqual([[rows]]);
	});

	it("does not infer an RLS-hidden linked category from a bilingual household envelope title", async () => {
		const hidden = envelope({
			id: "env-hidden", user_id: "owner", parent_category_id: "owner-hidden-food",
			parent_category_name: null, name: "Makan & Minum",
		});
		const memberCategory = { id: "member-food-id", name: "Food & Beverage", is_default: true };
		const memberTransaction = { id: foodExpense.id, user_id: "member", type: "expense", nominal: foodExpense.amount,
			kategori: foodExpense.categoryName, tanggal: foodExpense.date,
			category_id: memberCategory.id, category_identity: memberCategory };
		const { supabase, insert, transactionChain } = mockTransactionAllocationSync([hidden], [memberCategory], [
			memberTransaction,
			{ ...memberTransaction, id: "tx-exact-hidden-id", category_id: hidden.parent_category_id, category_identity: null },
		]);
		const client = Object.assign(supabase, { rpc: jest.fn().mockResolvedValue({ data: null, error: { code: "PGRST202" } }) });
		await syncEnvelopeAllocationForTransaction(client,
			{ ...foodExpense, categoryId: memberCategory.id }, "member", household);
		expect(insert).not.toHaveBeenCalled();
		expect(client.rpc).toHaveBeenCalledTimes(1);
		await syncEnvelopeAllocationsForBudgetEnvelope(client, hidden, "member", household);
		expect(transactionChain.eq.mock.calls).toEqual([["household_id", "home-1"], ["created_by", "member"]]);
		expect(insert).toHaveBeenCalledWith([
			expect.objectContaining({ transaction_id: "tx-exact-hidden-id", envelope_id: hidden.id }),
		]);
	});

	it("charges only the explicitly linked custom category when labels are aliases", async () => {
		const { supabase, deleteBy, insert } = mockTransactionAllocationSync([
			envelope({ id: "env-food", parent_category_name: "Makan & Minum" }),
			envelope({
				id: "env-custom",
				parent_category_id: "cat-custom",
				parent_category_name: "Food & Beverage",
			}),
		]);
		const transaction = { ...foodExpense, categoryId: "cat-custom" };

		await syncEnvelopeAllocationForTransaction(supabase as never, transaction, "user-1");

		expect(deleteBy).toHaveBeenCalledWith("transaction_id", "tx-1");
		expect(insert).toHaveBeenCalledTimes(1);
		expect(insert).toHaveBeenCalledWith([
			{
				transaction_id: "tx-1",
				envelope_id: "env-custom",
				amount: 35000,
				confidence: 0.98,
				needs_review: false,
			},
		]);
	});

	it("falls back only to a literal unlinked envelope when no category ID matches", async () => {
		const { supabase, insert } = mockTransactionAllocationSync([
			envelope({
				id: "env-other-link",
				parent_category_name: foodExpense.categoryName,
			}),
			envelope({
				id: "env-unlinked-alias",
				name: "Makan & Minum",
				parent_category_id: null,
				parent_category_name: null,
			}),
			envelope({
				id: "env-unlinked-literal",
				name: foodExpense.categoryName,
				parent_category_id: null,
				parent_category_name: null,
			}),
		]);

		await syncEnvelopeAllocationForTransaction(
			supabase as never,
			{ ...foodExpense, categoryId: "cat-custom" },
			"user-1",
		);

		expect(insert).toHaveBeenCalledWith([
			expect.objectContaining({ envelope_id: "env-unlinked-literal" }),
		]);
	});

	it("keeps canonical alias matching for an unlinked envelope when the category ID is omitted", async () => {
		const { supabase, insert } = mockTransactionAllocationSync([
			envelope({
				id: "env-legacy",
				name: "Makan & Minum",
				parent_category_id: null,
				parent_category_name: null,
			}),
		]);

		await syncEnvelopeAllocationForTransaction(supabase as never, foodExpense, "user-1");

		expect(insert).toHaveBeenCalledWith([
			expect.objectContaining({ envelope_id: "env-legacy", amount: 35000 }),
		]);
	});

	it("keeps all exact ID matches without also charging a literal unlinked duplicate", async () => {
		const { supabase, insert } = mockTransactionAllocationSync([
			envelope({ id: "env-linked-1" }),
			envelope({ id: "env-linked-2" }),
			envelope({
				id: "env-unlinked",
				name: foodExpense.categoryName,
				parent_category_id: null,
				parent_category_name: null,
			}),
		]);

		await syncEnvelopeAllocationForTransaction(
			supabase as never,
			{ ...foodExpense, categoryId: "cat-food" },
			"user-1",
		);

		expect(insert).toHaveBeenCalledWith([
			expect.objectContaining({ envelope_id: "env-linked-1" }),
			expect.objectContaining({ envelope_id: "env-linked-2" }),
		]);
	});

	it("backfills Tokopedia only to its explicit custom envelope, not to Personal Shopping or an unlinked duplicate", async () => {
		const category = { id: "custom-tokopedia", name: "Tokopedia", is_default: false };
		const custom = envelope({ id: "env-tokopedia", parent_category_id: category.id, parent_category_name: category.name });
		const shopping = envelope({ id: "env-shopping", name: "Personal Shopping", parent_category_id: "default-shopping", parent_category_name: "Personal Shopping", parent_category_is_default: true });
		const unlinked = envelope({ id: "env-unlinked", name: "Tokopedia", parent_category_id: null, parent_category_name: null });
		const { supabase, insert, transactionChain } = mockTransactionAllocationSync([custom, shopping, unlinked], [
			category,
			{ id: "default-shopping", name: "Personal Shopping", is_default: true },
		], [{ id: "tx-market", type: "expense", nominal: 35000, kategori: "Tokopedia", tanggal: "2026-05-12", category_id: category.id, category_identity: category }]);

		for (const target of [shopping, unlinked, custom]) {
			await syncEnvelopeAllocationsForBudgetEnvelope(supabase as never, target, "user-1");
		}
		expect(insert.mock.calls).toEqual([[
			[expect.objectContaining({ transaction_id: "tx-market", envelope_id: "env-tokopedia" })],
		]]);
		expect(transactionChain.select).toHaveBeenCalledWith(expect.stringContaining("categories!transactions_category_id_fkey"));
		expect(transactionChain.is).toHaveBeenCalledWith("household_id", null);
		expect(transactionChain.eq).toHaveBeenCalledWith("user_id", "user-1");
	});

	it("backfills text-only legacy rows when the category FK and relationship are not installed yet", async () => {
		const transactionRows = [
			{
				id: "tx-food",
				user_id: "user-1",
				type: "expense",
				nominal: 75000,
				kategori: "Makan & Minum",
				tanggal: "2026-05-16",
				catatan: "Kopi Kenangan",
				merchant: "Kopi Kenangan",
			},
			{
				id: "tx-transport",
				user_id: "user-1",
				type: "expense",
				nominal: 50000,
				kategori: "Transportasi",
				tanggal: "2026-05-16",
			},
		];
		const { supabase, deleteBy, insert, transactionChain } = mockTransactionAllocationSync([], [], transactionRows, "text-only");

		await syncEnvelopeAllocationsForBudgetEnvelope(
			supabase as never,
			envelope({
				id: "env-food",
				parent_category_name: "Makan & Minum",
				start_date: "2026-05-01",
				end_date: "2026-05-31",
			}),
			"user-1",
		);

		expect(deleteBy).toHaveBeenCalledWith("envelope_id", "env-food");
		expect(insert).toHaveBeenCalledWith([expect.objectContaining({ transaction_id: "tx-food", amount: 75000 })]);
		expect(transactionChain.eq.mock.calls).toEqual(Array(3).fill(["user_id", "user-1"]));
	});

	it("does not allocate when no category matches", async () => {
		const calls: string[] = [];
		const envelopeRows = [
			{
				id: "env-monthly",
				user_id: "user-1",
				name: "Budget Mei",
				parent_category_id: null,
				limit_amount: 500000,
				start_date: "2026-05-01",
				end_date: "2026-05-31",
				icon: null,
				color: null,
				notes: null,
				status: "active",
				created_at: "2026-05-01T00:00:00Z",
				updated_at: "2026-05-01T00:00:00Z",
				category: null,
			},
		];
		const deleteChain = {
			eq: jest.fn(() => Promise.resolve({ error: null })),
		};
		const envelopeChain = {
			select: jest.fn(() => envelopeChain),
			is: jest.fn(() => envelopeChain),
			eq: jest.fn(() => envelopeChain),
			order: jest.fn(() => Promise.resolve({ data: envelopeRows, error: null })),
		};
		const allocationChain = {
			delete: jest.fn(() => deleteChain),
			upsert: jest.fn((value) => {
				calls.push(JSON.stringify(value));
				return Promise.resolve({ error: null });
			}),
		};
		const supabase = {
			from: jest.fn((table: string) =>
				table === "budget_envelopes" ? envelopeChain : allocationChain,
			),
		};

		await syncEnvelopeAllocationForTransaction(
			supabase as never,
			{
				id: "tx-any",
				transaction_type: "expense",
				amount: 50000,
				categoryName: "Lainnya",
				description: "Biaya admin",
				date: "2026-05-12",
			},
			"user-1",
		);

		expect(calls).toEqual([]);
	});

	it("creates an envelope allocation for a suggested envelope", async () => {
		const calls: string[] = [];
		const chain = {
			insert: jest.fn((value) => {
				calls.push(`insert:${JSON.stringify(value)}`);
				return chain;
			}),
			select: jest.fn((value: string) => {
				calls.push(`select:${value}`);
				return chain;
			}),
			single: jest.fn(() =>
				Promise.resolve({
					data: {
						id: "alloc-3",
						transaction_id: "tx-3",
						envelope_id: "env-1",
						amount: "25000",
						confidence: "0.910",
						needs_review: false,
						created_at: "2026-05-17T00:00:00Z",
						updated_at: "2026-05-17T00:00:00Z",
						transaction: {
							tanggal: "2026-05-17",
							catatan: "Kopi Kenangan",
							merchant: "Kopi Kenangan",
						},
					},
					error: null,
				}),
			),
		};
		const supabase = { from: jest.fn(() => chain) };

		const result = await createEnvelopeAllocation(supabase as never, {
			transaction_id: "tx-3",
			envelope_id: "env-1",
			amount: 25000,
			confidence: 0.91,
			needs_review: false,
		});

		expect(supabase.from).toHaveBeenCalledWith(
			"transaction_envelope_allocations",
		);
		expect(calls[0]).toContain('"transaction_id":"tx-3"');
		expect(calls[0]).toContain('"envelope_id":"env-1"');
		expect(calls[0]).toContain('"amount":25000');
		expect(calls).toContain(
			"select:*, transaction:transactions(id,tanggal,catatan,merchant)",
		);
		expect(result.envelope_id).toBe("env-1");
		expect(result.amount).toBe(25000);
	});
});
