import {
	areCategoryNamesEquivalent,
	getCategoryDefinitionByName,
	normalizeCategoryName,
} from "./category-taxonomy";
import {
	applyFinanceContextFilter,
	buildFinanceInsertAudit,
	canCreateInContext,
	type FinanceContext,
} from "./finance-context-query";

export type BudgetEnvelopeStatus = "active" | "archived";

const defaultContext: FinanceContext = { type: "personal" };

export type BudgetEnvelope = {
	id: string;
	user_id: string;
	name: string;
	parent_category_id: string | null;
	parent_category_name: string | null;
	parent_category_is_default?: boolean | null;
	parent_category_type?: string | null;
	limit_amount: number;
	start_date: string;
	end_date: string;
	icon: string | null;
	color: string | null;
	notes: string | null;
	status: BudgetEnvelopeStatus;
	created_at: string;
	updated_at: string;
};

export type EnvelopeAllocation = {
	id: string;
	transaction_id: string;
	envelope_id: string;
	amount: number;
	confidence: number | null;
	needs_review: boolean;
	transaction_date: string | null;
	transaction_description: string | null;
	created_at: string;
	updated_at: string;
};

export type EnvelopeProgress = {
	spent_amount: number;
	remaining_amount: number;
	used_percentage: number;
	is_near_limit: boolean;
	is_over_budget: boolean;
	over_budget_amount: number;
};

export type EnvelopeSummary = {
	envelope: BudgetEnvelope;
	progress: EnvelopeProgress;
	reviewCount: number;
};

export type EnvelopeTransactionCandidate = {
	description: string | null;
	merchant: string | null;
	categoryName: string | null;
	amount: number;
};

export type EnvelopeAllocationSyncTransaction = EnvelopeTransactionCandidate & {
	id: string;
	categoryId?: string | null;
	ownerId?: string;
	transaction_type?: string | null;
	type?: string | null;
	date?: string | null;
	tanggal?: string | null;
	created_at?: string | null;
};

type CategoryIdentity = { id: string; name: string; is_default: boolean; type?: string | null };
const CATEGORY_IDENTITY_FIELDS = "id,name,is_default,type";
const ENVELOPE_SELECT = `*, category:categories(${CATEGORY_IDENTITY_FIELDS})`;
const LEGACY_SYNC_FIELDS = "id,user_id,type,nominal,kategori,tanggal,created_at,catatan,merchant";

export type EnvelopeMatch = {
	envelope: BudgetEnvelope;
	confidence: number;
	needs_review: boolean;
};

export type BudgetEnvelopeUpdateInput = Partial<
	Omit<BudgetEnvelopeInput, "user_id">
>;

const NEAR_LIMIT_THRESHOLD = 80;
const HIGH_CONFIDENCE_THRESHOLD = 0.85;

function toDateKey(value: string | null | undefined) {
	return value ? value.slice(0, 10) : "";
}

export function formatLocalDate(date: Date) {
	const year = date.getFullYear();
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

function dateFromDateKey(dateKey: string) {
	return new Date(`${dateKey}T12:00:00`);
}

function clampDay(year: number, monthIndex: number, day: number) {
	const lastDay = new Date(year, monthIndex + 1, 0).getDate();
	return Math.min(Math.max(day, 1), lastDay);
}

function dateFromDay(year: number, monthIndex: number, day: number) {
	return new Date(year, monthIndex, clampDay(year, monthIndex, day));
}

export function resolveMonthlyEnvelopePeriod(
	startDate: string,
	endDate: string,
	reference = new Date(),
) {
	const startDay = Number(startDate.slice(8, 10)) || 1;
	const endDay = Number(endDate.slice(8, 10)) || startDay;
	let startMonth = reference.getMonth();
	let startYear = reference.getFullYear();
	let endMonth = startMonth;
	let endYear = startYear;

	if (startDay > endDay) {
		if (reference.getDate() < startDay) {
			startMonth -= 1;
			if (startMonth < 0) {
				startMonth = 11;
				startYear -= 1;
			}
			endMonth = reference.getMonth();
			endYear = reference.getFullYear();
		} else {
			endMonth += 1;
			if (endMonth > 11) {
				endMonth = 0;
				endYear += 1;
			}
		}
	}

	return {
		start: formatLocalDate(dateFromDay(startYear, startMonth, startDay)),
		end: formatLocalDate(dateFromDay(endYear, endMonth, endDay)),
		startDay,
		endDay,
	};
}

function normalize(value: string | null | undefined) {
	return (value ?? "").trim().toLowerCase();
}

function tokenize(value: string | null | undefined) {
	return normalize(value)
		.replace(/[^a-z0-9\s&]/gi, " ")
		.split(/\s+/)
		.filter((token) => token.length >= 3);
}

export function getEnvelopeStatus(
	envelope: Pick<BudgetEnvelope, "end_date" | "status">,
	todayKey = new Date().toISOString().slice(0, 10),
): BudgetEnvelopeStatus {
	if (envelope.status === "archived") return "archived";
	return toDateKey(envelope.end_date) < todayKey ? "archived" : "active";
}

export function buildEnvelopeProgress(
	envelope: Pick<
		BudgetEnvelope,
		"id" | "limit_amount" | "start_date" | "end_date"
	>,
	allocations: EnvelopeAllocation[],
): EnvelopeProgress {
	const start = toDateKey(envelope.start_date);
	const end = toDateKey(envelope.end_date);
	const spent = allocations
		.filter((allocation) => allocation.envelope_id === envelope.id)
		.filter((allocation) => {
			const transactionDate = toDateKey(allocation.transaction_date);
			return transactionDate >= start && transactionDate <= end;
		})
		.reduce((sum, allocation) => sum + Number(allocation.amount ?? 0), 0);

	const limit = Number(envelope.limit_amount ?? 0);
	const usedPercentage = limit > 0 ? Math.round((spent / limit) * 100) : 0;
	const remaining = limit - spent;
	const isOverBudget = spent > limit;

	return {
		spent_amount: spent,
		remaining_amount: remaining,
		used_percentage: usedPercentage,
		is_near_limit: usedPercentage >= NEAR_LIMIT_THRESHOLD && !isOverBudget,
		is_over_budget: isOverBudget,
		over_budget_amount: Math.max(spent - limit, 0),
	};
}

export function getHomeEnvelopeAlerts(items: EnvelopeSummary[], maxItems = 3) {
	return items
		.filter(
			(item) => item.progress.is_over_budget || item.progress.is_near_limit,
		)
		.sort((a, b) => {
			if (a.progress.is_over_budget !== b.progress.is_over_budget) {
				return a.progress.is_over_budget ? -1 : 1;
			}
			return b.progress.used_percentage - a.progress.used_percentage;
		})
		.slice(0, maxItems);
}

// Text-only records can establish a locale-label match, not a merchant/keyword alias.
function builtInLabelKey(name: string | null | undefined) {
	const definition = getCategoryDefinitionByName(name);
	const normalizedName = normalizeCategoryName(name);
	return definition && Object.values(definition.labels).some(
		(label) => normalizeCategoryName(label) === normalizedName,
	) ? definition.id : null;
}

function findAutoAllocationEnvelopes(
	{ categoryId, categoryName }: EnvelopeAllocationSyncTransaction,
	envelopes: BudgetEnvelope[],
	category: CategoryIdentity | null,
	allowLegacyLinkedMatch: boolean,
): BudgetEnvelope[] {
	const linked = envelopes.filter((envelope) => envelope.parent_category_id != null);
	const unlinked = envelopes.filter((envelope) => envelope.parent_category_id == null);
	const exact = linked.filter((envelope) => envelope.parent_category_id === categoryId);
	if (exact.length > 0) return exact;

	const identity = category?.id === categoryId ? category : null;
	const label = identity?.name ?? categoryName;
	const name = normalize(label);
	if (!name) return [];

	if (categoryId == null && allowLegacyLinkedMatch) {
		const literalLinks = linked.filter((envelope) => normalize(envelope.parent_category_name) === name);
		if (literalLinks.length) {
			// With text alone we can't choose between distinct category rows sharing a label.
			return new Set(literalLinks.map((envelope) => envelope.parent_category_id)).size === 1
				? literalLinks
				: [];
		}
	}

	const builtInKey = categoryId == null
		? builtInLabelKey(label)
		: identity?.is_default === true && identity.type !== "income" ? getCategoryDefinitionByName(identity.name)?.id : null;
	if (builtInKey && (categoryId != null || allowLegacyLinkedMatch)) {
		// RLS can hide another member's category. The envelope title is not proof of its identity.
		const localeLinks = linked.filter((envelope) => envelope.parent_category_is_default === true &&
			envelope.parent_category_type !== "income" &&
			getCategoryDefinitionByName(envelope.parent_category_name)?.id === builtInKey);
		if (localeLinks.length) return localeLinks;
	}

	const literal = unlinked.filter((envelope) => normalize(envelope.name) === name);
	if (literal.length) return literal;
	return builtInKey ? unlinked.filter((envelope) => builtInLabelKey(envelope.name) === builtInKey) : [];
}

function scoreEnvelopeForTransaction(
	candidate: EnvelopeTransactionCandidate,
	envelope: BudgetEnvelope,
) {
	const sourceText = `${candidate.description ?? ""} ${candidate.merchant ?? ""}`;
	const sourceTokens = new Set(tokenize(sourceText));
	const sourceNormalized = normalize(sourceText);
	let score = 0;
	const envelopeName = normalize(envelope.name);
	const noteTokens = tokenize(envelope.notes);

	if (envelopeName && sourceTokens.has(envelopeName)) score += 4;
	if (envelopeName && sourceNormalized.includes(envelopeName)) score += 2;

	for (const token of noteTokens) {
		if (sourceTokens.has(token)) score += 2;
	}

	if (
		candidate.categoryName &&
		envelope.parent_category_name &&
		areCategoryNamesEquivalent(candidate.categoryName, envelope.parent_category_name)
	) {
		score += 2;
	}

	// Users often name budget wallets after the same category they pick in transactions.
	if (
		candidate.categoryName &&
		envelopeName &&
		(areCategoryNamesEquivalent(candidate.categoryName, envelope.name) ||
			normalize(candidate.categoryName) === envelopeName)
	) {
		score += 3;
	}

	return score;
}

export function matchEnvelopesForTransaction(
	candidate: EnvelopeTransactionCandidate,
	envelopes: BudgetEnvelope[],
): EnvelopeMatch[] {
	return envelopes
		.map((envelope) => ({
			envelope,
			score: scoreEnvelopeForTransaction(candidate, envelope),
		}))
		.filter((item) => item.score > 0)
		.sort((a, b) => b.score - a.score)
		.map(({ envelope, score }) => {
			const confidence = Math.min(0.98, 0.45 + score * 0.08);
			return {
				envelope,
				confidence,
				needs_review: confidence < HIGH_CONFIDENCE_THRESHOLD,
			};
		});
}

export function matchEnvelopeForTransaction(
	candidate: EnvelopeTransactionCandidate,
	envelopes: BudgetEnvelope[],
): EnvelopeMatch | null {
	return matchEnvelopesForTransaction(candidate, envelopes)[0] ?? null;
}

type SupabaseLike = {
	from: (table: string) => any;
	rpc?: (name: string, args: Record<string, unknown>) => PromiseLike<{
		data: unknown;
		error: { code?: string } | null;
	}>;
};

export type BudgetEnvelopeInput = {
	user_id: string;
	name: string;
	parent_category_id: string | null;
	limit_amount: number;
	start_date: string;
	end_date: string;
	icon: string | null;
	color: string | null;
	notes: string | null;
};

export type EnvelopeAllocationInput = {
	transaction_id: string;
	envelope_id: string;
	amount: number;
	confidence: number | null;
	needs_review: boolean;
};

type BudgetEnvelopeRow = {
	id: string;
	user_id: string;
	name: string;
	parent_category_id: string | null;
	limit_amount: number | string | null;
	start_date: string;
	end_date: string;
	icon: string | null;
	color: string | null;
	notes: string | null;
	status: BudgetEnvelopeStatus;
	created_at: string;
	updated_at: string;
	category?: CategoryIdentity | null;
};

type EnvelopeAllocationRow = {
	id: string;
	transaction_id: string;
	envelope_id: string;
	amount: number | string | null;
	confidence: number | string | null;
	needs_review: boolean | null;
	created_at: string;
	updated_at: string;
	transaction?: {
		tanggal?: string | null;
		catatan?: string | null;
		merchant?: string | null;
	} | null;
};

type BudgetSyncTransactionRow = {
	id: string;
	user_id: string;
	category_id?: string | null;
	category_identity?: CategoryIdentity | null;
	type?: string | null;
	transaction_type?: string | null;
	nominal?: number | string | null;
	amount?: number | string | null;
	kategori?: string | null;
	category?: string | null;
	tanggal?: string | null;
	date?: string | null;
	created_at?: string | null;
	catatan?: string | null;
	description?: string | null;
	merchant?: string | null;
};

function mapBudgetEnvelope(row: BudgetEnvelopeRow, referenceDate = new Date()): BudgetEnvelope {
	const period = resolveMonthlyEnvelopePeriod(row.start_date, row.end_date, referenceDate);
	const category = row.category?.id === row.parent_category_id ? row.category : null;
	return {
		id: row.id,
		user_id: row.user_id,
		name: row.name,
		parent_category_id: row.parent_category_id,
		parent_category_name: category?.name ?? null,
		parent_category_is_default: category?.is_default ?? null,
		parent_category_type: category?.type ?? null,
		limit_amount: Number(row.limit_amount ?? 0),
		start_date: period.start,
		end_date: period.end,
		icon: row.icon,
		color: row.color,
		notes: row.notes,
		status: row.status,
		created_at: row.created_at,
		updated_at: row.updated_at,
	};
}

async function loadHouseholdAllocationCategories(
	supabase: SupabaseLike,
	context: FinanceContext,
	envelopes: { id: string; categoryId?: string | null }[],
	transactions: { id: string; categoryId?: string | null }[],
) {
	const result = { envelope: new Map<string, CategoryIdentity>(), transaction: new Map<string, CategoryIdentity>() };
	if (context.type !== "household" || !supabase.rpc) return result;
	const refs = {
		envelope: new Map(envelopes.filter((row) => row.categoryId).map((row) => [row.id, row.categoryId])),
		transaction: new Map(transactions.filter((row) => row.categoryId).map((row) => [row.id, row.categoryId])),
	};
	const envelopeIds = [...refs.envelope.keys()];
	const transactionIds = [...refs.transaction.keys()];
	const batchSize = 100;
	for (let offset = 0; offset < Math.max(envelopeIds.length, transactionIds.length); offset += batchSize) {
		const { data, error } = await supabase.rpc("get_household_budget_category_refs", {
			p_household_id: context.householdId,
			p_envelope_ids: envelopeIds.slice(offset, offset + batchSize),
			p_transaction_ids: transactionIds.slice(offset, offset + batchSize),
		});
		if (error) {
			// Before the migration, keep visible identities and exact IDs; never infer hidden titles.
			if (error.code === "PGRST202" || error.code === "42883") return result;
			throw error;
		}
		for (const row of (data ?? []) as (Omit<CategoryIdentity, "id"> & {
			reference_kind: keyof typeof refs; reference_id: string; category_id: string;
		})[]) {
			const expected = refs[row.reference_kind];
			if (expected?.get(row.reference_id) !== row.category_id) continue;
			result[row.reference_kind].set(row.reference_id, {
				id: row.category_id, name: row.name, type: row.type, is_default: row.is_default,
			});
		}
	}
	return result;
}

function withAllocationCategory(envelope: BudgetEnvelope, category: CategoryIdentity | undefined): BudgetEnvelope {
	if (!category || category.id !== envelope.parent_category_id) return envelope;
	return {
		...envelope,
		parent_category_name: category.name,
		parent_category_is_default: category.is_default,
		parent_category_type: category.type,
	};
}

async function listBudgetEnvelopeRows(
	supabase: SupabaseLike,
	userId: string,
	context: FinanceContext,
): Promise<BudgetEnvelopeRow[]> {
	let query = supabase
		.from("budget_envelopes")
		.select(ENVELOPE_SELECT);
	query = applyFinanceContextFilter(query, context) as typeof query;
	if (context.type === "personal") {
		query = query.eq("user_id", userId);
	}
	const { data, error } = await query.order("end_date");

	if (error) throw error;
	return data ?? [];
}

export async function listBudgetEnvelopes(
	supabase: SupabaseLike,
	userId: string,
	context: FinanceContext = defaultContext,
	referenceDate = new Date(),
): Promise<BudgetEnvelope[]> {
	return (await listBudgetEnvelopeRows(supabase, userId, context))
		.map((row) => mapBudgetEnvelope(row, referenceDate));
}

export async function createBudgetEnvelope(
	supabase: SupabaseLike,
	input: BudgetEnvelopeInput,
	context: FinanceContext = defaultContext,
): Promise<BudgetEnvelope> {
	if (!canCreateInContext(context)) throw new Error("Akses lihat saja");
	const { data, error } = await supabase
		.from("budget_envelopes")
		.insert({
			...input,
			status: "active",
			...buildFinanceInsertAudit(context, input.user_id),
		})
		.select(ENVELOPE_SELECT)
		.single();

	if (error) throw error;
	return mapBudgetEnvelope(data);
}

export async function updateBudgetEnvelope(
	supabase: SupabaseLike,
	id: string,
	updates: BudgetEnvelopeUpdateInput,
	userId: string,
	context: FinanceContext = defaultContext,
): Promise<BudgetEnvelope> {
	if (!canCreateInContext(context)) throw new Error("Akses lihat saja");
	const { data, error } = await supabase
		.from("budget_envelopes")
		.update({
			...updates,
			updated_by: userId,
		})
		.eq("id", id)
		.select(ENVELOPE_SELECT)
		.single();

	if (error) throw error;
	return mapBudgetEnvelope(data);
}

export async function deleteBudgetEnvelope(
	supabase: SupabaseLike,
	id: string,
	userId: string,
): Promise<void> {
	const { error } = await supabase
		.from("budget_envelopes")
		.update({ status: "archived", updated_by: userId })
		.eq("id", id);

	if (error) throw error;
}

function mapEnvelopeAllocation(row: EnvelopeAllocationRow): EnvelopeAllocation {
	return {
		id: row.id,
		transaction_id: row.transaction_id,
		envelope_id: row.envelope_id,
		amount: Number(row.amount ?? 0),
		confidence: row.confidence == null ? null : Number(row.confidence),
		needs_review: Boolean(row.needs_review),
		transaction_date: row.transaction?.tanggal ?? null,
		transaction_description:
			row.transaction?.catatan ?? row.transaction?.merchant ?? null,
		created_at: row.created_at,
		updated_at: row.updated_at,
	};
}

export async function listEnvelopeAllocations(
	supabase: SupabaseLike,
	envelopeIds: string[],
): Promise<EnvelopeAllocation[]> {
	if (envelopeIds.length === 0) return [];

	const { data, error } = await supabase
		.from("transaction_envelope_allocations")
		.select("*, transaction:transactions(id,tanggal,catatan,merchant)")
		.in("envelope_id", envelopeIds);

	if (error) throw error;
	return (data ?? []).map(mapEnvelopeAllocation);
}

export async function createEnvelopeAllocation(
	supabase: SupabaseLike,
	input: EnvelopeAllocationInput,
): Promise<EnvelopeAllocation> {
	const { data, error } = await supabase
		.from("transaction_envelope_allocations")
		.insert(input)
		.select("*, transaction:transactions(id,tanggal,catatan,merchant)")
		.single();

	if (error) throw error;
	return mapEnvelopeAllocation(data);
}


export async function deleteEnvelopeAllocationsForTransaction(
	supabase: SupabaseLike,
	transactionId: string,
): Promise<void> {
	const { error } = await supabase
		.from("transaction_envelope_allocations")
		.delete()
		.eq("transaction_id", transactionId);

	if (error) throw error;
}

export async function deleteEnvelopeAllocationsForEnvelope(
	supabase: SupabaseLike,
	envelopeId: string,
): Promise<void> {
	const { error } = await supabase
		.from("transaction_envelope_allocations")
		.delete()
		.eq("envelope_id", envelopeId);

	if (error) throw error;
}

function normalizeBudgetSyncTransaction(
	row: BudgetSyncTransactionRow,
): EnvelopeAllocationSyncTransaction {
	return {
		id: row.id,
		ownerId: row.user_id,
		transaction_type: row.transaction_type ?? row.type,
		type: row.type,
		amount: Number(row.amount ?? row.nominal ?? 0),
		categoryId: row.category_id ?? null,
		categoryName: row.category ?? row.kategori ?? null,
		description: row.description ?? row.catatan ?? null,
		merchant: row.merchant ?? null,
		date: row.date ?? row.tanggal ?? null,
		tanggal: row.tanggal ?? row.date ?? null,
		created_at: row.created_at ?? null,
	};
}

function envelopeCoversDate(envelope: BudgetEnvelope, date: string) {
	return getEnvelopeStatus(envelope, date) === "active" &&
		toDateKey(envelope.start_date) <= date && toDateKey(envelope.end_date) >= date;
}

async function listBudgetSyncTransactionRows(supabase: SupabaseLike, userId: string, context: FinanceContext) {
	const list = (fields: string) => {
		let query = applyFinanceContextFilter(supabase.from("transactions").select(fields), context);
		if (context.type === "personal") query = query.eq("user_id", userId);
		// Members can only write allocations for transactions they created.
		else if (context.role === "member") query = query.eq("created_by", userId);
		return query;
	};
	let response = await list(`${LEGACY_SYNC_FIELDS},category_id,category_identity:categories!transactions_category_id_fkey(${CATEGORY_IDENTITY_FIELDS})`);
	if (response.error?.code === "PGRST200") {
		response = await list(`${LEGACY_SYNC_FIELDS},category_id`);
	}
	if (["42703", "PGRST204"].includes(response.error?.code)) {
		response = await list(LEGACY_SYNC_FIELDS);
	}
	if (response.error) throw response.error;
	return (response.data ?? []) as BudgetSyncTransactionRow[];
}

export async function syncEnvelopeAllocationsForBudgetEnvelope(
	supabase: SupabaseLike,
	envelope: BudgetEnvelope,
	userId: string,
	context: FinanceContext = defaultContext,
): Promise<void> {
	const start = toDateKey(envelope.start_date);
	const end = toDateKey(envelope.end_date);
	if (!canCreateInContext(context)) return;
	if (!start || !end || getEnvelopeStatus(envelope, end) !== "active") {
		await deleteEnvelopeAllocationsForEnvelope(supabase, envelope.id);
		return;
	}

	const [transactionRows, envelopeRows] = await Promise.all([
		listBudgetSyncTransactionRows(supabase, userId, context),
		listBudgetEnvelopeRows(supabase, userId, context),
	]);

	const datedExpenses = transactionRows.flatMap((row) => {
		const transaction = normalizeBudgetSyncTransaction(row);
		const date = toDateKey(transaction.date ?? transaction.tanggal ?? transaction.created_at);
		return (transaction.transaction_type ?? transaction.type) === "expense" &&
			transaction.amount > 0 && date >= start && date <= end ? [{ row, transaction, date }] : [];
	});
	const refs = await loadHouseholdAllocationCategories(supabase, context,
		datedExpenses.length === 0 ? [] : envelopeRows.filter((row) => !row.category).map((row) => ({
			id: row.id, categoryId: row.parent_category_id,
		})), datedExpenses.filter(({ row }) => !row.category_identity).map(({ transaction }) => transaction));
	const targetRow = envelopeRows.find((row) => row.id === envelope.id);
	const target = targetRow ? {
		...envelope, ...mapBudgetEnvelope(targetRow, dateFromDateKey(start)), start_date: start, end_date: end,
	} : envelope;
	const peers = envelopeRows.filter((row) => row.id !== envelope.id);
	const candidatesByDate = new Map<string, BudgetEnvelope[]>();
	const rows = datedExpenses.flatMap(({ row, transaction, date }) => {
		// Use the same peers as a live save, even when only rebuilding one envelope.
		let candidates = candidatesByDate.get(date);
		if (!candidates) {
			const reference = dateFromDateKey(date);
			candidates = [target, ...peers.map((peer) => mapBudgetEnvelope(peer, reference))]
				.filter((candidate) => envelopeCoversDate(candidate, date))
				.map((candidate) => withAllocationCategory(candidate, refs.envelope.get(candidate.id)));
			candidatesByDate.set(date, candidates);
		}
		const matches = findAutoAllocationEnvelopes(
			transaction, candidates, row.category_identity ?? refs.transaction.get(row.id) ?? null,
			transaction.ownerId === userId,
		);
		return matches.some((match) => match.id === envelope.id)
			? [buildAutoAllocation(transaction, envelope)] : [];
	});

	await deleteEnvelopeAllocationsForEnvelope(supabase, envelope.id);
	if (rows.length === 0) return;

	const { error: insertError } = await supabase
		.from("transaction_envelope_allocations")
		.insert(rows);
	if (insertError) throw insertError;
}

function buildAutoAllocation(transaction: EnvelopeAllocationSyncTransaction, envelope: BudgetEnvelope): EnvelopeAllocationInput {
	return {
		transaction_id: transaction.id,
		envelope_id: envelope.id,
		amount: transaction.amount,
		confidence: 0.98,
		needs_review: false,
	};
}

export async function syncEnvelopeAllocationForTransaction(
	supabase: SupabaseLike,
	transaction: EnvelopeAllocationSyncTransaction,
	userId: string,
	context: FinanceContext = defaultContext,
): Promise<void> {
	const transactionType = transaction.transaction_type ?? transaction.type;
	const amount = Number(transaction.amount ?? 0);
	const transactionDate = toDateKey(
		transaction.date ?? transaction.tanggal ?? transaction.created_at,
	);

	if (transactionType !== "expense" || !(amount > 0) || !transactionDate) {
		await deleteEnvelopeAllocationsForTransaction(supabase, transaction.id);
		return;
	}

	const envelopes = (
		await listBudgetEnvelopes(
			supabase,
			userId,
			context,
			dateFromDateKey(transactionDate),
		)
	).filter((envelope) => envelopeCoversDate(envelope, transactionDate));

	let category: CategoryIdentity | null = null;
	const exactMatch = transaction.categoryId != null &&
		envelopes.some((envelope) => envelope.parent_category_id === transaction.categoryId);
	if (transaction.categoryId && envelopes.length > 0 && !exactMatch) {
		const { data, error } = await supabase.from("categories")
			.select(CATEGORY_IDENTITY_FIELDS)
			.eq("id", transaction.categoryId)
			.maybeSingle();
		if (error) throw error;
		category = data;
	}
	const refs = await loadHouseholdAllocationCategories(supabase, context,
		exactMatch ? [] : envelopes.filter((envelope) => envelope.parent_category_name == null).map((envelope) => ({
			id: envelope.id, categoryId: envelope.parent_category_id,
		})), !exactMatch && category == null && envelopes.length > 0 ? [transaction] : []);
	const matchingEnvelopes = findAutoAllocationEnvelopes(
		transaction, envelopes.map((envelope) => withAllocationCategory(envelope, refs.envelope.get(envelope.id))),
		category ?? refs.transaction.get(transaction.id) ?? null, (transaction.ownerId ?? userId) === userId,
	);

	await deleteEnvelopeAllocationsForTransaction(supabase, transaction.id);

	if (matchingEnvelopes.length === 0) return;

	const rows = matchingEnvelopes.map((envelope) => buildAutoAllocation(transaction, envelope));

	// Delete-first + insert avoids noisy browser 400s on live databases that do not
	// yet have the unique constraint required by PostgREST upsert on this table.
	const { error: insertError } = await supabase
		.from("transaction_envelope_allocations")
		.insert(rows);

	if (insertError) throw insertError;
}
