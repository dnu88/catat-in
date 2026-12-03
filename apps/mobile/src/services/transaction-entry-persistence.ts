import { supabase } from "../lib/supabase";
import { Sentry } from "../lib/sentry";
import { getCurrentUserId } from "./currentUser";
import { syncEnvelopeAllocationForTransaction } from "./budget-envelopes";
import {
	canSaveDraft,
	resolveDraftCategory,
	validateDraft,
	type CategoryOption,
	type DraftFieldErrors,
	type DraftValidationContext,
	type TransactionDraft,
	type WalletOption,
} from "../features/transaction-entry/draft";
import type { ContextSnapshot } from "../features/transaction-entry/state";
import {
	canCreateInContext,
	type FinanceContext,
} from "./finance-context-query";
import { normalizeTransaction, type Transaction } from "./transactions";
import { featureFlags } from "../config/features";

/**
 * Atomic, idempotent persistence for a reviewed transaction-entry batch.
 *
 * The server owns the write: create_transaction_entry_v2 inserts every draft in
 * one statement, records the request id and returns the rows. Replaying the same
 * request id returns the already-written rows instead of inserting again, so a
 * retry after a timeout cannot double-charge the user. Wallet balances keep
 * being maintained by the existing database trigger; this module never writes a
 * balance.
 */

export type SaveEntryInput = {
	/** Fresh uuid minted per user-initiated save; reused verbatim on retries. */
	requestId: string;
	/** Stable hash of the exact drafts, used to detect a changed replay. */
	fingerprint: string;
	context: ContextSnapshot;
	drafts: TransactionDraft[];
	/**
	 * Optional client-side validation context. When wallets are omitted the
	 * local wallet-membership rules are skipped (the server is authoritative).
	 * Categories are never invented — omit them and category membership is not
	 * checked locally.
	 */
	wallets?: WalletOption[];
	categories?: CategoryOption[];
	/**
	 * Allowlisted alias matching for non-receipt AI drafts. Explicit selections
	 * and verified receipt identities are independent of this flag.
	 */
	categoryDiscipline?: boolean;
	/**
	 * Simpan otomatis tanpa layar review (teks yang sudah jelas). Transaksi seperti
	 * ini tidak perlu dicek lagi, jadi langsung ditandai final: `is_verified`
	 * true dan `review_required` false. Tanpa flag ini perilaku lama dipertahankan.
	 */
	autoConfirmed?: boolean;
};

export type SaveEntryResult = {
	transactions: Transaction[];
	/** True when the (non-blocking) budget-allocation sync failed after a save. */
	budgetSyncWarning: boolean;
};

export type EntryPersistenceErrorKind =
	"validation" | "permission" | "conflict" | "network" | "unknown";

const USER_MESSAGES: Record<EntryPersistenceErrorKind, string> = {
	validation: "Periksa kembali data transaksi.",
	permission: "Akses lihat saja",
	conflict: "Permintaan ini sudah tercatat dengan data berbeda.",
	network: "Koneksi bermasalah. Coba lagi.",
	unknown: "Gagal menyimpan transaksi.",
};

/**
 * Carries a user-safe message plus a machine-readable kind. The raw backend
 * error is kept on `cause` for logging only and is never shown to the user.
 */
export class EntryPersistenceError extends Error {
	readonly kind: EntryPersistenceErrorKind;
	readonly fields?: Record<string, DraftFieldErrors>;
	/** Raw backend error, for logging only. Never surfaced to the user. */
	readonly cause?: unknown;

	constructor(
		kind: EntryPersistenceErrorKind,
		message: string,
		options?: { fields?: Record<string, DraftFieldErrors>; cause?: unknown },
	) {
		super(message);
		this.name = "EntryPersistenceError";
		this.kind = kind;
		this.fields = options?.fields;
		this.cause = options?.cause;
	}
}

function toFinanceContext(context: ContextSnapshot): FinanceContext {
	if (context.id === "personal") return { type: "personal" };
	// ContextSnapshot only carries canCreate; a non-writer is a viewer.
	return {
		type: "household",
		householdId: context.id,
		role: context.canCreate ? "member" : "viewer",
	};
}

/**
 * Wallet options derived from the drafts themselves, used only when the caller
 * did not pass a wallet list. This keeps amount/date/permission checks active
 * without inventing wallets the user never chose.
 */
function deriveWalletsFromDrafts(drafts: TransactionDraft[]): WalletOption[] {
	const ids = new Set<string>();
	for (const draft of drafts) {
		if (draft.walletId) ids.add(draft.walletId);
		if (draft.targetWalletId) ids.add(draft.targetWalletId);
	}
	return Array.from(ids).map((id) => ({ id, name: id }));
}

function buildValidationContext(input: SaveEntryInput): DraftValidationContext {
	const wallets =
		input.wallets === undefined
			? deriveWalletsFromDrafts(input.drafts)
			: input.wallets;
	return {
		wallets,
		categories: input.categories ?? [],
		canCreate: input.context.canCreate,
		allowMissingWallet: false,
		requireReceiptCategoryId: true,
	};
}

function buildDraftPayload(
	draft: TransactionDraft,
	categories: CategoryOption[] | undefined,
	categoryDiscipline?: boolean,
	autoConfirmed?: boolean,
): Record<string, unknown> {
	const payload: Record<string, unknown> = {
		wallet_id: draft.walletId,
		target_wallet_id: draft.targetWalletId,
		transaction_type: draft.transactionType,
		amount: draft.amount,
		category: draft.category,
		description: draft.description,
		merchant: draft.merchant,
		date: draft.date,
		receipt_url: draft.receiptUrl,
		input_type: draft.source,
		status: "done",
		raw_input: null,
		review_required: autoConfirmed ? false : draft.unresolvedFields.length > 0,
		is_verified: autoConfirmed === true,
		confidence: draft.confidence,
	};
	const category = resolveDraftCategory(draft, categories ?? [], categoryDiscipline ?? featureFlags.categoryAiDiscipline);
	if (category?.id) payload.category_id = category.id;
	return payload;
}

function extractMessage(error: unknown): string {
	if (error && typeof error === "object" && "message" in error) {
		const message = (error as { message?: unknown }).message;
		if (typeof message === "string") return message;
	}
	if (typeof error === "string") return error;
	return "";
}

function extractCode(error: unknown): string {
	if (error && typeof error === "object" && "code" in error) {
		const code = (error as { code?: unknown }).code;
		if (typeof code === "string") return code;
	}
	return "";
}

function classifyError(error: unknown): EntryPersistenceErrorKind {
	const message = extractMessage(error).toLowerCase();
	const code = extractCode(error);
	const name =
		error && typeof error === "object" && "name" in error
			? String((error as { name?: unknown }).name ?? "")
			: "";

	// A replayed request id with a different payload.
	if (
		message.includes("entry_request_conflict") ||
		message.includes("fingerprint")
	) {
		return "conflict";
	}

	// RLS / Postgres permission failures.
	if (
		code === "42501" ||
		message.includes("akses lihat saja") ||
		message.includes("permission denied") ||
		message.includes("row-level security") ||
		message.includes("row level security")
	) {
		return "permission";
	}

	// A receipt category became invalid while the save was in flight. This is a
	// known, deterministic failure: the RPC rolled back, so retry is safe after
	// the user selects another category.
	if (message.includes("entry_invalid_receipt_category")) {
		return "validation";
	}

	// The category row was deleted between selection and insert. The write was
	// rejected whole, so the user just needs to pick a category again; sending
	// them to reconciliation would misreport a deterministic validation failure.
	if (code === "23503" && message.includes("category")) {
		return "validation";
	}

	// Transport-level failures (fetch throws, not a PostgREST error object).
	if (
		name === "AbortError" ||
		message.includes("network request failed") ||
		message.includes("failed to fetch") ||
		message.includes("network") ||
		message.includes("timeout") ||
		message.includes("timed out") ||
		message.includes("offline") ||
		message.includes("econn") ||
		message.includes("enotfound")
	) {
		return "network";
	}

	return "unknown";
}

function toEntryError(error: unknown): EntryPersistenceError {
	const kind = classifyError(error);
	return new EntryPersistenceError(kind, USER_MESSAGES[kind], { cause: error });
}

function toBudgetSyncTransaction(transaction: Transaction) {
	return {
		id: transaction.id,
		ownerId: transaction.user_id,
		categoryId: transaction.category_id,
		transaction_type: transaction.transaction_type,
		type: transaction.type,
		amount: transaction.amount,
		description: transaction.description,
		merchant: transaction.merchant,
		categoryName: transaction.category,
		...(transaction.category_id ? { categoryId: transaction.category_id } : {}),
		date: transaction.date,
		tanggal: transaction.tanggal,
		created_at: transaction.created_at,
	};
}

/**
 * Validates, then persists the whole draft batch atomically and idempotently.
 *
 * Throws EntryPersistenceError('validation') before any network call when a
 * draft is unsaveable, carrying per-draft field errors keyed by draft.key.
 * A budget-allocation failure never fails the save; it only sets
 * budgetSyncWarning.
 */
export async function saveEntry(
	input: SaveEntryInput,
): Promise<SaveEntryResult> {
	const financeContext = toFinanceContext(input.context);

	if (!input.context.canCreate || !canCreateInContext(financeContext)) {
		throw new EntryPersistenceError("permission", USER_MESSAGES.permission);
	}

	if (input.drafts.length === 0) {
		throw new EntryPersistenceError("validation", USER_MESSAGES.validation, {
			fields: {},
		});
	}

	const validationContext = buildValidationContext(input);
	const fields: Record<string, DraftFieldErrors> = {};
	for (const draft of input.drafts) {
		if (!canSaveDraft(draft, validationContext)) {
			fields[draft.key] = validateDraft(draft, validationContext);
		}
	}
	if (Object.keys(fields).length > 0) {
		throw new EntryPersistenceError("validation", USER_MESSAGES.validation, {
			fields,
		});
	}

	let data: unknown;
	let error: unknown;
	try {
		const response = await supabase.rpc("create_transaction_entry_v2", {
			p_request_id: input.requestId,
			p_fingerprint: input.fingerprint,
			p_context_type: financeContext.type,
			p_household_id:
				financeContext.type === "household" ? financeContext.householdId : null,
			p_drafts: input.drafts.map((draft) =>
				buildDraftPayload(
					draft,
					input.categories,
					input.categoryDiscipline,
					input.autoConfirmed,
				),
			),
		});
		data = response.data;
		error = response.error;
	} catch (thrown) {
		throw toEntryError(thrown);
	}

	if (error) throw toEntryError(error);

	const rows = Array.isArray(data) ? data : data ? [data] : [];
	const transactions = rows.map((row) => normalizeTransaction(row));

	let budgetSyncWarning = false;
	try {
		const userId = await getCurrentUserId();
		for (const transaction of transactions) {
			try {
				await syncEnvelopeAllocationForTransaction(
					supabase,
					toBudgetSyncTransaction(transaction),
					userId,
					financeContext,
				);
			} catch (syncError) {
				budgetSyncWarning = true;
				console.error(
					"[entry-persistence] budget allocation sync failed after a successful save:",
					syncError,
				);
				Sentry.captureException(syncError);
			}
		}
	} catch (userError) {
		budgetSyncWarning = true;
		console.error(
			"[entry-persistence] could not resolve user for budget sync:",
			userError,
		);
		Sentry.captureException(userError);
	}

	return { transactions, budgetSyncWarning };
}

/**
 * Read-only recovery of the exact save request. Only its operation record can
 * prove identity; financial field similarity or a time window cannot.
 * [] means UNCONFIRMED (missing/in-flight operation, incomplete IDs, deleted or
 * inaccessible rows), never proof that the original write did not commit.
 * The existing RPC commits the operation and its complete batch atomically.
 */
export async function reconcileEntry(
	input: Pick<
		SaveEntryInput,
		"requestId" | "fingerprint" | "context" | "drafts"
	>,
): Promise<Transaction[]> {
	if (!input.requestId || !input.fingerprint || input.drafts.length === 0)
		return [];
	const financeContext = toFinanceContext(input.context);
	const householdId =
		financeContext.type === "household" ? financeContext.householdId : null;
	try {
		const userId = await getCurrentUserId();
		const operationBase = supabase
			.from("transaction_entry_operations")
			.select("user_id, household_id, request_id, fingerprint, transaction_ids")
			.eq("user_id", userId)
			.eq("request_id", input.requestId);
		const operationQuery =
			financeContext.type === "personal"
				? operationBase.is("household_id", null)
				: operationBase.eq("household_id", householdId);
		const { data: operations, error: operationError } = await operationQuery;
		if (operationError) throw operationError;
		if (!Array.isArray(operations) || operations.length !== 1) return [];
		const operation = operations[0];
		if (
			operation.user_id !== userId ||
			operation.household_id !== householdId ||
			operation.request_id !== input.requestId
		)
			return [];
		if (operation.fingerprint !== input.fingerprint) {
			throw new EntryPersistenceError("conflict", USER_MESSAGES.conflict);
		}
		const ids: unknown = operation.transaction_ids;
		if (
			!Array.isArray(ids) ||
			ids.length !== input.drafts.length ||
			ids.some((id) => typeof id !== "string" || id.length === 0) ||
			new Set(ids).size !== ids.length
		)
			return [];

		const transactionBase = supabase
			.from("transactions")
			.select("*")
			.eq("user_id", userId)
			.in("id", ids);
		const transactionQuery =
			financeContext.type === "personal"
				? transactionBase.is("household_id", null)
				: transactionBase.eq("household_id", householdId);
		const { data: rows, error: transactionError } = await transactionQuery;
		if (transactionError) throw transactionError;
		if (!Array.isArray(rows) || rows.length !== ids.length) return [];
		const byId = new Map(rows.map((row) => [row.id, row]));
		if (
			byId.size !== ids.length ||
			rows.some(
				(row) =>
					row.user_id !== userId ||
					row.household_id !== householdId ||
					!ids.includes(row.id),
			) ||
			ids.some((id) => !byId.has(id))
		)
			return [];
		return ids.map((id) => normalizeTransaction(byId.get(id)));
	} catch (error) {
		if (error instanceof EntryPersistenceError) throw error;
		throw toEntryError(error);
	}
}
