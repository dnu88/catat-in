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

	function mockTransactionAllocationSync(envelopes: BudgetEnvelope[]) {
		const envelopeRows = envelopes.map(({ parent_category_name, ...row }) => ({
			...row,
			category: parent_category_name ? { name: parent_category_name } : null,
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
		const supabase = {
			from: jest.fn((table: string) =>
				table === "budget_envelopes" ? envelopeChain : allocationChain,
			),
		};
		return { supabase, deleteBy: deleteChain.eq, insert: allocationChain.insert };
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

	it("backfills existing matching transactions when a budget envelope is created later", async () => {
		const calls: string[] = [];
		const transactionRows = [
			{
				id: "tx-food",
				type: "expense",
				nominal: 75000,
				kategori: "Makan & Minum",
				tanggal: "2026-05-16",
				catatan: "Kopi Kenangan",
				merchant: "Kopi Kenangan",
			},
			{
				id: "tx-transport",
				type: "expense",
				nominal: 50000,
				kategori: "Transportasi",
				tanggal: "2026-05-16",
			},
		];
		const transactionChain: any = {
			select: jest.fn(() => transactionChain),
			is: jest.fn(() => transactionChain),
			eq: jest.fn(() => transactionChain),
			then: jest.fn((resolve, reject) =>
				Promise.resolve({ data: transactionRows, error: null }).then(resolve, reject),
			),
		};
		const deleteChain = {
			eq: jest.fn((key: string, value: string) => {
				calls.push(`delete:${key}:${value}`);
				return Promise.resolve({ error: null });
			}),
		};
		const allocationChain = {
			delete: jest.fn(() => deleteChain),
			insert: jest.fn((rows) => {
				calls.push(`insert:${JSON.stringify(rows)}`);
				return Promise.resolve({ error: null });
			}),
		};
		const supabase = {
			from: jest.fn((table: string) =>
				table === "transactions" ? transactionChain : allocationChain,
			),
		};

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

		expect(calls).toContain("delete:envelope_id:env-food");
		expect(calls.some((call) => call.includes('"transaction_id":"tx-food"'))).toBe(true);
		expect(calls.some((call) => call.includes('"transaction_id":"tx-transport"'))).toBe(false);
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
