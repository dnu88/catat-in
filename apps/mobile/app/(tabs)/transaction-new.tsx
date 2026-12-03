import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	ActivityIndicator,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { PageEntrance, StaggeredStack } from "../../src/components/motion";
import { useFocusEffect, useLocalSearchParams, useRouter, useUnstableGlobalHref } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";

import { goBackSafely } from "../../src/lib/safe-back";
import { useDraftExitGuard } from "../../src/features/capture/use-draft-exit-guard";

import { IOSWheelDatePicker } from "../../src/components/date/IOSWheelDatePicker";
import { KaswiseIcon } from "../../src/components/icons/kaswise-icons";
import type { KaswiseIconName } from "../../src/components/icons/kaswise-icons";
import { IconBubble } from "../../src/components/ui";
import { LoadingState } from "../../src/components/ui/LoadingState";
import { useTheme } from "../../src/theme/theme-context";
import { financeEditorial as fe } from "../../src/theme/finance-editorial";
import { isPwaPolish, pwaHeroCaption } from "../../src/theme/pwa-polish";
import { useI18n } from "../../src/i18n/i18n-context";
import { useFinanceContext } from "../../src/state/finance-context";
import {
	createTransaction,
	getTransaction,
	type TransactionType,
	updateTransaction,
} from "../../src/services/transactions";
import { listWallets, type Wallet } from "../../src/services/wallets";
import { listCategories, type Category } from "../../src/services/categories";
import {
	areCategoryNamesEquivalent,
	categoryDefinitions,
	getCategoryCanonicalId,
	getCategoryDefinitionByName,
	getLocalizedCategoryName,
} from "../../src/services/category-taxonomy";
import { resolveCategoryVisual } from "../../src/theme/category-visuals";
import {
	canSaveDraft,
	createDraft,
	localToday,
	validateDraft,
	type CategoryOption as DraftCategoryOption,
	type TransactionDraft,
	type WalletOption as DraftWalletOption,
} from "../../src/features/transaction-entry/draft";
import {
	TransactionFields,
	type EntryPickerKind,
} from "../../src/components/transaction-entry/TransactionFields";
import { EntrySheet } from "../../src/components/transaction-entry/EntrySheet";
import { entryCopy } from "../../src/components/transaction-entry/copy";
import { featureFlags } from "../../src/config/features";
import { getCurrentUserId } from "../../src/services/currentUser";

type CategoryOption = {
	name: string;
	icon: KaswiseIconName;
	type: "expense" | "income";
	isDefault: boolean;
	/** id baris kategori (dipakai hierarki). */
	id?: string;
	/** Induk kategori (dua tingkat). null/undefined = induk itu sendiri. */
	parentId?: string | null;
};

function fallbackCategories(
	isEn: boolean,
	mode: "light" | "dark",
): CategoryOption[] {
	return categoryDefinitions.map((definition) => ({
		name: definition.labels[isEn ? "en" : "id"],
		icon: resolveCategoryVisual({
			categoryName: definition.labels.en,
			mode,
		}).icon,
		type: definition.type,
		isDefault: true,
	}));
}

function todayIso(): string {
	return new Date().toISOString().slice(0, 10);
}

function parseAmount(raw: string): number {
	const cleaned = raw.replace(/[^\d]/g, "");
	if (!cleaned) return 0;
	return Number(cleaned);
}

function formatAmount(value: number): string {
	if (!value) return "";
	return value.toLocaleString("id-ID");
}

export default function TransactionNewScreen() {
	const { theme } = useTheme();
	const { language } = useI18n();
	const isEn = language === "en";
	const tx = useMemo(
		() =>
			isEn
				? {
						notFound: "Transaction not found",
						loadError: "Failed to load transaction form",
						readonlyError: "View-only access. You cannot change transactions in this context.",
						incompleteError: "Complete amount, category, and description first",
						dateError: "Date format must be YYYY-MM-DD",
						walletError: "Choose a valid wallet for the active context.",
						updateSuccess: "Transaction changes saved.",
						createSuccess: "Transaction saved.",
						updateFailed: "Failed to update transaction",
						createFailed: "Failed to save transaction",
						loading: "Loading transaction form...",
						editTitle: "Edit Transaction",
						createTitle: "Manual Entry",
						editSubtitle: "Update the details of an existing transaction.",
						createSubtitle: "Input a transaction manually without AI.",
						backLabel: "Back from manual entry",
						readonlyNotice: "View-only mode is active. Transactions cannot be created or changed.",
						expense: "Expense",
						income: "Income",
						pickExpense: "Choose expense",
						pickIncome: "Choose income",
						amount: "Amount",
						amountLabel: "Transaction amount",
						description: "Description",
						descriptionLabel: "Transaction description",
						descriptionPlaceholder: "example: Lunch at warteg",
						wallet: "Wallet",
						noWallet: "No active wallet. Wallet balance will not be updated.",
						pickWallet: (name: string) => `Choose wallet ${name}`,
						category: "Category",
						pickCategory: (name: string) => `Choose category ${name}`,
						customCategory: "Custom",
						pickCustomCategory: "Choose custom category",
						customCategoryLabel: "Custom category name",
						customCategoryPlaceholder: "Category name",
						date: "Date",
						dateLabel: "Transaction date",
						dateDraft: "Wheel selection",
						dateConfirmed: "Confirmed date",
						confirmDate: "Confirm",
						merchant: "Merchant (optional)",
						merchantLabel: "Optional transaction merchant",
						merchantPlaceholder: "example: Indomaret",
						note: "Note (optional)",
						noteLabel: "Optional transaction note",
						notePlaceholder: "example: grab ride from office to home",
						saveEditLabel: "Save transaction changes",
						saveCreateLabel: "Save manual transaction",
						saveEdit: "Save Changes",
						saveCreate: "Save Transaction",
						cancel: "Cancel",
						cancelLabel: "Cancel editing transaction",
						transfer: "Transfer",
						pickTransfer: "Choose transfer",
						targetWallet: "To Wallet",
						pickTargetWallet: (name: string) => `Choose destination wallet ${name}`,
						targetWalletHint: "Money will be moved to this wallet.",
						transferIncomplete: "Select source wallet, destination wallet, and amount for transfer.",
					}
				: {
						notFound: "Transaksi tidak ditemukan",
						loadError: "Gagal memuat form transaksi",
						readonlyError: "Akses lihat saja. Kamu tidak bisa mengubah transaksi di konteks ini.",
						incompleteError: "Lengkapi nominal, kategori, dan deskripsi dulu",
						dateError: "Format tanggal harus YYYY-MM-DD",
						walletError: "Pilih dompet yang valid untuk konteks aktif.",
						updateSuccess: "Perubahan transaksi tersimpan.",
						createSuccess: "Transaksi tersimpan.",
						updateFailed: "Gagal memperbarui transaksi",
						createFailed: "Gagal menyimpan transaksi",
						loading: "Memuat form transaksi...",
						editTitle: "Edit Transaksi",
						createTitle: "Catat Manual",
						editSubtitle: "Perbarui detail transaksi yang sudah tercatat.",
						createSubtitle: "Input transaksi secara manual tanpa AI.",
						backLabel: "Kembali dari catat manual",
						readonlyNotice: "Mode lihat saja aktif. Transaksi tidak bisa dibuat atau diubah.",
						expense: "Pengeluaran",
						income: "Pemasukan",
						pickExpense: "Pilih pengeluaran",
						pickIncome: "Pilih pemasukan",
						amount: "Nominal",
						amountLabel: "Nominal transaksi",
						description: "Deskripsi",
						descriptionLabel: "Deskripsi transaksi",
						descriptionPlaceholder: "contoh: Makan siang di warteg",
						wallet: "Dompet",
						noWallet: "Belum ada dompet aktif. Saldo dompet tidak akan terupdate.",
						pickWallet: (name: string) => `Pilih dompet ${name}`,
						category: "Kategori",
						pickCategory: (name: string) => `Pilih kategori ${name}`,
						customCategory: "Kustom",
						pickCustomCategory: "Pilih kategori kustom",
						customCategoryLabel: "Nama kategori kustom",
						customCategoryPlaceholder: "Nama kategori",
						date: "Tanggal",
						dateLabel: "Tanggal transaksi",
						dateDraft: "Pilihan roda",
						dateConfirmed: "Tanggal terkonfirmasi",
						confirmDate: "Konfirmasi",
						merchant: "Merchant (opsional)",
						merchantLabel: "Merchant transaksi opsional",
						merchantPlaceholder: "contoh: Indomaret",
						note: "Catatan (opsional)",
						noteLabel: "Catatan transaksi opsional",
						notePlaceholder: "contoh: bayar grab dari kantor pulang",
						saveEditLabel: "Simpan perubahan transaksi",
						saveCreateLabel: "Simpan transaksi manual",
						saveEdit: "Simpan Perubahan",
						saveCreate: "Simpan Transaksi",
						cancel: "Batal",
						cancelLabel: "Batal edit transaksi",
						transfer: "Transfer",
						pickTransfer: "Pilih transfer",
						targetWallet: "Ke Dompet",
						pickTargetWallet: (name: string) => `Pilih dompet tujuan ${name}`,
						targetWalletHint: "Uang akan dipindahkan ke dompet ini.",
						transferIncomplete: "Pilih dompet sumber, dompet tujuan, dan nominal untuk transfer.",
					},
		[isEn],
	);
	const { activeContext, canCreate } = useFinanceContext();
	const router = useRouter();
	// Expo route state updates before its browser URL/history commit on focus.
	const manualBrowserUrl = typeof useUnstableGlobalHref === "function" ? useUnstableGlobalHref() : undefined;
	const rawParams = useLocalSearchParams() ?? {};
	const transactionId = Array.isArray(rawParams.transactionId)
		? rawParams.transactionId[0]
		: rawParams.transactionId;
	const isEditMode =
		typeof transactionId === "string" && transactionId.length > 0;
	const polish = isPwaPolish();
	const styles = useMemo(() => createStyles(theme, polish), [theme, polish]);
	const activeContextKey =
		activeContext.type === "household"
			? `household:${activeContext.householdId}:${activeContext.role}`
			: "personal";

	const [wallets, setWallets] = useState<Wallet[]>([]);
	// Flag global ON menyalakan dua tingkat untuk semua; bila allowlist berisi
	// user, hanya user itu (refine async di bawah).
	const [hierarchyEnabled, setHierarchyEnabled] = useState(
		() => featureFlags.categoryHierarchy,
	);
	const [categories, setCategories] =
		useState<CategoryOption[]>(() => fallbackCategories(isEn, theme.mode));
	const [loading, setLoading] = useState(true);
	const [submitting, setSubmitting] = useState(false);
	const submitLockRef = useRef(false);
	const [error, setError] = useState<string | null>(null);
	const [successMessage, setSuccessMessage] = useState<string | null>(null);

	const [txType, setTxType] = useState<TransactionType>("expense");
	const [amountInput, setAmountInput] = useState("");
	const [walletId, setWalletId] = useState<string | null>(null);
	const [targetWalletId, setTargetWalletId] = useState<string | null>(null);
	const [category, setCategory] = useState<string>("");
	const [customCategory, setCustomCategory] = useState<string>("");
	const [description, setDescription] = useState("");
	const [date, setDate] = useState(todayIso());
	const [draftDate, setDraftDate] = useState(todayIso());
	const [merchant, setMerchant] = useState("");
	const [note, setNote] = useState("");

	// Compact (review-first) manual entry, flag-gated by
	// featureFlags.transactionEntryV2. The draft lives alongside the legacy
	// field state so the classic form keeps working untouched when the flag is
	// off, while the compact branch reuses the shared TransactionFields/draft
	// contract that the AI review flow already ships.
	const compactMode = featureFlags.transactionEntryV2;
	const [draft, setDraft] = useState<TransactionDraft>(() =>
		createDraft({ source: "manual" }),
	);
	const [compactDate, setCompactDate] = useState<string>(() => localToday());
	const [picker, setPicker] = useState<EntryPickerKind | null>(null);

	const loadRequestRef = useRef(0);

	const loadInitialData = useCallback(async () => {
		const requestId = ++loadRequestRef.current;
		const isCurrentRequest = () => loadRequestRef.current === requestId;

		setLoading(true);
		setError(null);
		setSuccessMessage(null);
		try {
			const [walletData, categoryData] = await Promise.all([
				listWallets(activeContext),
				listCategories().catch(() => [] as Category[]),
			]);
			if (featureFlags.hasCategoryHierarchyUsers()) {
				void getCurrentUserId()
					.then((owner) =>
						setHierarchyEnabled(featureFlags.isCategoryHierarchyUser(owner)),
					)
					.catch(() => undefined);
			}
			if (!isCurrentRequest()) return;

			const activeWallets = walletData.filter((w) => w.is_active !== false);
			let categoryOptions = fallbackCategories(isEn, theme.mode);
			if (categoryData.length > 0) {
				const seenDefaults = new Set<string>();
				categoryOptions = [];
				for (const c of categoryData) {
					const definition = getCategoryDefinitionByName(c.name);
					const canonicalId = getCategoryCanonicalId(c.name);
					if (c.is_default !== false && canonicalId && seenDefaults.has(canonicalId)) continue;
					if (c.is_default !== false && canonicalId) seenDefaults.add(canonicalId);
					const localizedName = c.is_default === false
						? c.name
						: getLocalizedCategoryName(c.name, isEn ? "en" : "id");
					categoryOptions.push({
						name: localizedName,
						id: c.id,
						parentId: c.parent_id ?? null,
						icon: resolveCategoryVisual({
							categoryId: c.id,
							categoryName: c.name,
							categories: [c],
							mode: theme.mode,
						}).icon,
						type: c.type ?? definition?.type ?? "expense",
						isDefault: c.is_default !== false,
					});
				}
			}

			let transaction: Awaited<ReturnType<typeof getTransaction>> = null;
			if (isEditMode) {
				transaction = await getTransaction(transactionId);
				if (!isCurrentRequest()) return;
				if (!transaction) {
					setWallets(activeWallets);
					setWalletId(activeWallets[0]?.id ?? null);
					setCategories(categoryOptions);
					setDraft(
						createDraft({
							source: "manual",
							date: localToday(),
							walletId: activeWallets[0]?.id ?? null,
						}),
					);
					setCompactDate(localToday());
					setError(tx.notFound);
					return;
				}
			}

			if (!isCurrentRequest()) return;
			setWallets(activeWallets);
			setCategories(categoryOptions);

			if (transaction) {
				const nextCategory = transaction.category || transaction.kategori || "";
				const nextWalletId = activeWallets.some(
					(wallet) => wallet.id === transaction?.wallet_id,
				)
					? (transaction.wallet_id ?? null)
					: (activeWallets[0]?.id ?? null);
				setTxType(
					transaction.transaction_type || transaction.type || "expense",
				);
				setAmountInput(
					formatAmount(Number(transaction.amount ?? transaction.nominal ?? 0)),
				);
				setWalletId(nextWalletId);
				const matchedCategoryOption = categoryOptions.find((option) =>
					areCategoryNamesEquivalent(option.name, nextCategory),
				);
				if (matchedCategoryOption) {
					setCategory(matchedCategoryOption.name);
					setCustomCategory("");
				} else if (nextCategory) {
					setCategory("__custom__");
					setCustomCategory(nextCategory);
				}
				setDescription(transaction.description || transaction.catatan || "");
				const nextDate = transaction.date || transaction.tanggal || todayIso();
				setDate(nextDate);
				setDraftDate(nextDate);
				setMerchant(transaction.merchant || "");
				setNote(transaction.note || "");
				// Hydrate the compact draft from every saved field so an edit
				// starts from the real row and never loses merchant/description.
				setDraft(
					createDraft({
						source: "manual",
						transactionType:
							transaction.transaction_type || transaction.type || "expense",
						amount:
							Number(transaction.amount ?? transaction.nominal ?? 0) > 0
								? Number(transaction.amount ?? transaction.nominal ?? 0)
								: null,
						category: nextCategory,
						description: transaction.description || transaction.catatan || "",
						walletId: nextWalletId,
						targetWalletId: transaction.target_wallet_id ?? null,
						date: nextDate,
						merchant: transaction.merchant || null,
					}),
				);
				setCompactDate(nextDate);
			} else {
				// When this route is reused after leaving edit mode, clear any stale
				// transaction values so Manual Entry always starts from a blank form.
				setTxType("expense");
				setAmountInput("");
				setWalletId(activeWallets[0]?.id ?? null);
				setCategory("");
				setCustomCategory("");
				setDescription("");
				const nextDate = todayIso();
				setDate(nextDate);
				setDraftDate(nextDate);
				setMerchant("");
				setNote("");
				setDraft(
					createDraft({
						source: "manual",
						date: localToday(),
						walletId: activeWallets[0]?.id ?? null,
					}),
				);
				setCompactDate(localToday());
			}
		} catch (e) {
			if (!isCurrentRequest()) return;
			console.error("Failed to load form data:", e);
			setError(tx.loadError);
		} finally {
			if (isCurrentRequest()) setLoading(false);
		}
	}, [activeContext, activeContextKey, isEditMode, transactionId, isEn, tx]);

	useFocusEffect(
		useCallback(() => {
			void loadInitialData();
			return () => {
				loadRequestRef.current += 1;
			};
		}, [loadInitialData]),
	);

	const amountValue = parseAmount(amountInput);
	const resolvedCategory = (
		category === "__custom__" ? customCategory : category
	).trim();
	const resolvedDescription = description.trim();
	const selectedWalletIsValid =
		walletId == null || wallets.some((wallet) => wallet.id === walletId);
	const selectedTargetWalletIsValid =
		targetWalletId == null || wallets.some((wallet) => wallet.id === targetWalletId);
	const canSubmit =
		canCreate &&
		amountValue > 0 &&
		(txType === "transfer"
			? walletId != null && targetWalletId != null && walletId !== targetWalletId
			: resolvedCategory.length > 0 && resolvedDescription.length > 0) &&
		!submitting;

	const displayedCategories = categories.filter(
		(option) =>
			option.type === txType &&
			(isEditMode ? option.isDefault : true),
	);


	const resetForm = useCallback(() => {
		// Keep the last selected type so the user doesn't accidentally switch back to expense.
		setAmountInput("");
		setWalletId(wallets[0]?.id ?? null);
		setTargetWalletId(null);
		setCategory("");
		setCustomCategory("");
		setDescription("");
		const nextDate = todayIso();
		setDate(nextDate);
		setDraftDate(nextDate);
		setMerchant("");
		setNote("");
	}, [wallets]);

	const resetCompactForm = useCallback(() => {
		setDraft(
			createDraft({
				source: "manual",
				date: localToday(),
				walletId: wallets[0]?.id ?? null,
			}),
		);
		setCompactDate(localToday());
		setPicker(null);
		setNote("");
	}, [wallets]);

	const handleDraftChange = useCallback((patch: Partial<TransactionDraft>) => {
		setDraft((previous) => {
			const next = { ...previous, ...patch };
			// A transfer may never point at its own source wallet.
			if (patch.walletId !== undefined && next.targetWalletId === next.walletId) {
				next.targetWalletId = null;
			}
			return next;
		});
	}, []);

	const openCompactPicker = useCallback(
		(kind: EntryPickerKind) => {
			if (kind === "date") setCompactDate(draft.date);
			setPicker(kind);
		},
		[draft.date],
	);

	const closeCompactPicker = useCallback(() => setPicker(null), []);

	const cancelCompactDate = useCallback(() => {
		// Backdrop/close means "discard": keep the saved draft date untouched.
		setCompactDate(draft.date);
		setPicker(null);
	}, [draft.date]);

	const confirmCompactDate = useCallback(() => {
		handleDraftChange({ date: compactDate });
		setPicker(null);
	}, [compactDate, handleDraftChange]);

	const draftWallets = useMemo<DraftWalletOption[]>(
		() => wallets.map(({ id, name, is_active }) => ({ id, name, is_active })),
		[wallets],
	);

	const draftCategories = useMemo<DraftCategoryOption[]>(() => {
		// Keep `id` (and the flags validation reads): the picker now stores the
		// selected id on the draft, and a name-only context cannot resolve it.
		const base = categories.map((option) => ({
			id: option.id,
			name: option.name,
			type: option.type,
			is_default: option.isDefault,
			parent_id: option.parentId ?? null,
		}));
		if (
			draft.category &&
			!base.some((option) => areCategoryNamesEquivalent(option.name, draft.category))
		) {
			// Keep a hydrated custom category valid so an edit can be re-saved.
			return [{ name: draft.category }, ...base];
		}
		return base;
	}, [categories, draft.category]);

	const draftValidationContext = useMemo(
		() => ({ wallets: draftWallets, categories: draftCategories, canCreate }),
		[draftWallets, draftCategories, canCreate],
	);

	const draftErrors = useMemo(
		() => (compactMode ? validateDraft(draft, draftValidationContext) : {}),
		[compactMode, draft, draftValidationContext],
	);

	const compactCanSubmit =
		compactMode &&
		canCreate &&
		canSaveDraft(draft, draftValidationContext) &&
		!submitting;

	// A draft may carry only the label while the user picked a concrete row; keep
	// the identity so the saved transaction stores category_id, not just a name.
	// Declared as a hoisted function: the submit handler above this line uses it.
	function categoryIdForName(name: string | null | undefined) {
		return (
			categories.find((option) => option.name === name)?.id ??
			categories.find((option) => areCategoryNamesEquivalent(option.name, name))?.id
		);
	}

	const compactCategoryOptions = useMemo(() => {
		const names = categories
			.filter(
				(option) =>
					option.type === draft.transactionType &&
					(isEditMode ? option.isDefault : true),
			)
			.map((option) => option.name);
		if (
			draft.category &&
			!names.some((name) => areCategoryNamesEquivalent(name, draft.category))
		) {
			return [draft.category, ...names];
		}
		return names;
	}, [categories, draft.transactionType, draft.category, isEditMode]);

	// Dua tingkat (flag ON): induk tetap + sub user. Flag OFF = daftar datar.
	const compactCategoryGroups = useMemo(() => {
		if (!hierarchyEnabled) return null;
		const options = categories.filter(
			(option) =>
				option.type === draft.transactionType &&
				(isEditMode ? option.isDefault : true),
		);
		const parents = options.filter((option) => !option.parentId);
		const childrenByParent = new Map<string, CategoryOption[]>();
		for (const option of options) {
			if (!option.parentId) continue;
			const bucket = childrenByParent.get(option.parentId) ?? [];
			bucket.push(option);
			childrenByParent.set(option.parentId, bucket);
		}
		return parents.map((parent) => ({
			parent,
			children: (childrenByParent.get(parent.id ?? "") ?? []).sort((a, b) =>
				a.name.localeCompare(b.name),
			),
		}));
	}, [hierarchyEnabled, categories, draft.transactionType, isEditMode]);

	const onSubmit = async () => {
		if (!canCreate) {
			setError(tx.readonlyError);
			return;
		}
		if (!canSubmit) {
			setError(txType === "transfer" ? tx.transferIncomplete : tx.incompleteError);
			return;
		}
		const effectiveDate = draftDate || date;
		if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) {
			setError(tx.dateError);
			return;
		}
		if (!selectedWalletIsValid) {
			setError(tx.walletError);
			return;
		}

		setDate(effectiveDate);
		setSubmitting(true);
		setError(null);
		setSuccessMessage(null);
		const payload = {
			wallet_id: walletId,
			target_wallet_id: txType === "transfer" ? targetWalletId : undefined,
			transaction_type: txType,
			amount: amountValue,
			category: txType === "transfer" ? "Transfer" : resolvedCategory,
			category_id: txType === "transfer" ? undefined : draft.categoryId ?? categoryIdForName(resolvedCategory),
			description: txType === "transfer"
				? `${wallets.find((w) => w.id === walletId)?.name ?? "Sumber"} → ${wallets.find((w) => w.id === targetWalletId)?.name ?? "Tujuan"}`
				: resolvedDescription,
			merchant: merchant.trim() || null,
			date: effectiveDate,
			note: note.trim() || null,
			is_verified: true,
		};
		try {
			if (isEditMode) {
				await updateTransaction(transactionId, payload, activeContext);
				resetForm();
				setSuccessMessage(
					tx.updateSuccess + (walletId ? "" : " (" + tx.noWallet + ")"),
				);
				setSubmitting(false);
				return;
			}

			await createTransaction(payload, activeContext);
			resetForm();
			setSuccessMessage(
				tx.createSuccess + (walletId ? "" : " (" + tx.noWallet + ")"),
			);
			setSubmitting(false);
		} catch (e) {
			const message =
				e instanceof Error
					? e.message
					: isEditMode
						? tx.updateFailed
						: tx.createFailed;
			setError(message);
			setSubmitting(false);
		}
	};

	const onSubmitCompact = async () => {
		if (!canCreate) {
			setError(tx.readonlyError);
			return;
		}
		const errors = validateDraft(draft, draftValidationContext);
		if (Object.keys(errors).length > 0) {
			setError(
				draft.transactionType === "transfer"
					? tx.transferIncomplete
					: tx.incompleteError,
			);
			return;
		}
		const sourceName =
			wallets.find((wallet) => wallet.id === draft.walletId)?.name ?? "Sumber";
		const targetName =
			wallets.find((wallet) => wallet.id === draft.targetWalletId)?.name ?? "Tujuan";
		setSubmitting(true);
		setError(null);
		setSuccessMessage(null);
		const payload = {
			wallet_id: draft.walletId,
			target_wallet_id:
				draft.transactionType === "transfer" ? draft.targetWalletId : undefined,
			transaction_type: draft.transactionType,
			amount: draft.amount ?? 0,
			category:
				draft.transactionType === "transfer" ? "Transfer" : draft.category.trim(),
			category_id:
				draft.transactionType === "transfer"
					? undefined
					: draft.categoryId ?? categoryIdForName(draft.category),
			description:
				draft.transactionType === "transfer"
					? `${sourceName} → ${targetName}`
					: draft.description.trim(),
			merchant: draft.merchant?.trim() || null,
			date: draft.date,
			note: note.trim() || null,
			is_verified: true,
		};
		try {
			if (isEditMode) {
				await updateTransaction(transactionId, payload, activeContext);
				resetCompactForm();
				setSuccessMessage(
					tx.updateSuccess + (draft.walletId ? "" : " (" + tx.noWallet + ")"),
				);
				setSubmitting(false);
				return;
			}

			await createTransaction(payload, activeContext);
			resetCompactForm();
			setSuccessMessage(
				tx.createSuccess + (draft.walletId ? "" : " (" + tx.noWallet + ")"),
			);
			setSubmitting(false);
		} catch (e) {
			const message =
				e instanceof Error
					? e.message
					: isEditMode
						? tx.updateFailed
						: tx.createFailed;
			setError(message);
			setSubmitting(false);
		}
	};

	const submitHandler = async () => {
		// React state disables the button only after the next render. Guard
		// synchronously too, so two taps in one frame cannot issue two writes.
		if (submitLockRef.current) return;
		submitLockRef.current = true;
		try {
			await (compactMode ? onSubmitCompact() : onSubmit());
		} finally {
			submitLockRef.current = false;
		}
	};
	const submitDisabled = compactMode ? !compactCanSubmit : !canSubmit;
	const manualExitDirty = compactMode
		? Boolean(draft.amount !== null || draft.category || draft.description || draft.merchant || draft.transactionType !== "expense" || draft.targetWalletId || draft.date !== localToday() || note)
		: Boolean(amountInput || category || customCategory || description || merchant || note || txType !== "expense" || targetWalletId || date !== todayIso());
	const returnToCapture = () => router.replace("/(tabs)/capture");
	const requestManualExit = useDraftExitGuard({
		enabled: featureFlags.simplePremiumExperience, scopeKey: activeContextKey,
		dirty: manualExitDirty, blocked: submitting || submitLockRef.current, isEn,
		onDiscard: () => { resetForm(); resetCompactForm(); },
		browserBack: returnToCapture, browserUrl: manualBrowserUrl,
	});

	if (loading) {
		return (
			<View style={styles.screen}>
				<LoadingState label={tx.loading} />
			</View>
		);
	}

	return (
		<PageEntrance testID="transaction-new-page-entrance" style={styles.screen}>
			<ScrollView
				contentContainerStyle={styles.content}
				showsVerticalScrollIndicator={false}
				keyboardShouldPersistTaps="handled"
			>
				<StaggeredStack testIDPrefix="transaction-new-entrance">
				<LinearGradient
					key="transaction-form-header"
					testID="transaction-form-header"
					colors={[fe.navySurface, fe.blueDeep, fe.blueBright]}
					start={{ x: 0, y: 0 }}
					end={{ x: 1, y: 1 }}
					style={styles.headerRow}
				>
					<View>
						<Text style={styles.title}>
							{isEditMode ? tx.editTitle : tx.createTitle}
						</Text>
						<Text style={styles.subtitle}>
							{isEditMode ? tx.editSubtitle : tx.createSubtitle}
						</Text>
					</View>
					<Pressable
						accessibilityRole="button"
						accessibilityLabel={tx.backLabel}
						onPress={() => requestManualExit(() => featureFlags.simplePremiumExperience ? returnToCapture() : goBackSafely(router, "/(tabs)/capture"))}
						style={styles.closeBtn}
					>
						<KaswiseIcon
							name="back"
							color={fe.white}
							size={16}
							weight="bold"
						/>
					</Pressable>
				</LinearGradient>

				{!canCreate && (
					<View key="transaction-form-readonly" testID="transaction-form-readonly" style={styles.warningCard}>
						<Text style={styles.warningText}>
							{tx.readonlyNotice}
						</Text>
					</View>
				)}

				{/* Type Toggle */}
				{!compactMode && (
				<View key="transaction-form-type" testID="transaction-form-type" style={styles.typeRow}>
					{(["expense", "income", "transfer"] as TransactionType[]).map((t) => (
						<Pressable
							key={t}
							accessibilityRole="button"
							accessibilityLabel={
								t === "expense" ? tx.pickExpense : t === "income" ? tx.pickIncome : tx.pickTransfer
							}
							accessibilityState={{ selected: txType === t }}
							onPress={() => setTxType(t)}
							style={[
								styles.typeChip,
								txType === t && {
									backgroundColor:
										t === "income" ? fe.financialIncome
										: t === "transfer" ? theme.colors.info
										: fe.financialExpense,
									borderColor:
										t === "income" ? fe.financialIncome
										: t === "transfer" ? theme.colors.info
										: fe.financialExpense,
								},
							]}
						>
							<Text
								style={[
									styles.typeChipText,
									txType === t && { color: theme.colors.textInverse },
								]}
							>
								{t === "expense" ? tx.expense : t === "income" ? tx.income : tx.transfer}
							</Text>
						</Pressable>
					))}
				</View>

				)}
				{/* Amount */}
				{!compactMode && (
				<View key="transaction-form-amount" testID="transaction-form-amount" style={styles.field}>
					<Text style={styles.label}>{tx.amount}</Text>
					<View style={styles.amountRow}>
						<Text style={styles.amountPrefix}>Rp</Text>
						<TextInput
							accessibilityLabel={tx.amountLabel}
							style={styles.amountInput}
							value={formatAmount(amountValue)}
							onChangeText={(text) => setAmountInput(text)}
							placeholder="0"
							placeholderTextColor={theme.colors.textMuted}
							keyboardType="numeric"
						/>
					</View>
				</View>

				)}
				{/* Description (auto-generated for transfer) */}
				{!compactMode && txType !== "transfer" && (
				<View key="transaction-form-description" testID="transaction-form-description" style={styles.field}>
					<Text style={styles.label}>{tx.description}</Text>
					<TextInput
						accessibilityLabel={tx.descriptionLabel}
						style={styles.textInput}
						value={description}
						onChangeText={setDescription}
						placeholder={tx.descriptionPlaceholder}
						placeholderTextColor={theme.colors.textMuted}
					/>
				</View>
				)}

				{/* Wallet */}
				{!compactMode && (
				<View key="transaction-form-wallet" testID="transaction-form-wallet" style={styles.field}>
					<Text style={styles.label}>{txType === "transfer" ? (isEn ? "From Wallet" : "Dari Dompet") : tx.wallet}</Text>
					{wallets.length === 0 ? (
						<View style={styles.warningCard}>
							<Text style={styles.warningText}>
								{tx.noWallet}
							</Text>
						</View>
					) : (
						<View style={styles.chipRow}>
							{wallets.map((w) => (
								<Pressable
									key={w.id}
									accessibilityRole="button"
									accessibilityLabel={tx.pickWallet(w.name)}
									accessibilityState={{ selected: walletId === w.id }}
									onPress={() => setWalletId(w.id)}
									style={[
										styles.chip,
										walletId === w.id && {
											backgroundColor: theme.colors.brandPrimary,
											borderColor: theme.colors.brandPrimary,
										},
									]}
								>
									<Text
										style={[
											styles.chipText,
											walletId === w.id && { color: theme.colors.textInverse },
										]}
									>
										{w.name}
									</Text>
								</Pressable>
							))}
						</View>
					)}
				</View>

				)}
				{/* Target Wallet (transfer only) */}
				{!compactMode && txType === "transfer" && (
					<View key="transaction-form-target-wallet" testID="transaction-form-target-wallet" style={styles.field}>
						<Text style={styles.label}>{tx.targetWallet}</Text>
						{wallets.length === 0 ? (
							<View style={styles.warningCard}>
								<Text style={styles.warningText}>{tx.noWallet}</Text>
							</View>
						) : (
							<View style={styles.chipRow}>
								{wallets
									.filter((w) => w.id !== walletId)
									.map((w) => (
										<Pressable
											key={w.id}
											accessibilityRole="button"
											accessibilityLabel={tx.pickTargetWallet(w.name)}
											accessibilityState={{ selected: targetWalletId === w.id }}
											onPress={() => setTargetWalletId(w.id)}
											style={[
												styles.chip,
												targetWalletId === w.id && {
													backgroundColor: theme.colors.info,
													borderColor: theme.colors.info,
												},
											]}
										>
											<Text
												style={[
													styles.chipText,
													targetWalletId === w.id && { color: theme.colors.textInverse },
												]}
											>
												{w.name}
											</Text>
										</Pressable>
									))}
							</View>
						)}
						<Text style={{ color: theme.colors.textMuted, fontSize: 11, marginTop: 4 }}>
							{tx.targetWalletHint}
						</Text>
					</View>
				)}

				{/* Category (hidden for transfer) */}
				{!compactMode && txType !== "transfer" && (
				<View key="transaction-form-category" testID="transaction-form-category" style={styles.field}>
					<Text style={styles.label}>{tx.category}</Text>
					<View style={styles.chipRow}>
						{displayedCategories.map((c) => (
							<Pressable
								key={c.name}
								testID={`transaction-category-${c.name}`}
								accessibilityRole="button"
								accessibilityLabel={tx.pickCategory(c.name)}
								accessibilityHint={c.icon}
								accessibilityState={{ selected: category === c.name }}
								onPress={() => setCategory(c.name)}
								style={[
									styles.chip,
									category === c.name && {
										backgroundColor: theme.colors.brandPrimary,
										borderColor: theme.colors.brandPrimary,
									},
								]}
							>
								<View style={styles.categoryChipContent}>
									<IconBubble
										name={c.icon}
										tone={category === c.name ? "accent" : "primary"}
										size={22}
									/>
									<Text
										style={[
											styles.chipText,
											category === c.name && {
												color: theme.colors.textInverse,
											},
										]}
									>
										{c.name}
									</Text>
								</View>
							</Pressable>
						))}
						{!isEditMode && (
							<Pressable
								accessibilityRole="button"
								accessibilityLabel={tx.pickCustomCategory}
								accessibilityState={{ selected: category === "__custom__" }}
								onPress={() => setCategory("__custom__")}
								style={[
									styles.chip,
									category === "__custom__" && {
										backgroundColor: theme.colors.brandPrimary,
										borderColor: theme.colors.brandPrimary,
									},
								]}
							>
								<Text
									style={[
										styles.chipText,
										category === "__custom__" && {
											color: theme.colors.textInverse,
										},
									]}
								>
									+ {tx.customCategory}
								</Text>
							</Pressable>
						)}
					</View>
					{category === "__custom__" && (
						<TextInput
							accessibilityLabel={tx.customCategoryLabel}
							style={styles.textInput}
							value={customCategory}
							onChangeText={setCustomCategory}
							placeholder={tx.customCategoryPlaceholder}
							placeholderTextColor={theme.colors.textMuted}
					/>
					)}
				</View>
			)}

				{/* Date */}
				{!compactMode && (
				<View key="transaction-form-date" testID="transaction-form-date" style={styles.field}>
					<Text style={styles.label}>{tx.date}</Text>
					<IOSWheelDatePicker
						value={draftDate}
						onChange={setDraftDate}
						locale={isEn ? "en" : "id"}
						testID="transaction-date-wheel-picker"
						showValueLabel={false}
					/>
					<View style={styles.dateConfirmCard}>
						<View style={styles.dateConfirmCopy}>
							<Text style={styles.dateDraftText}>{tx.dateDraft}: {draftDate}</Text>
							<Text style={styles.dateConfirmedText}>{tx.dateConfirmed}: {date}</Text>
						</View>
						<Pressable
							accessibilityRole="button"
							accessibilityLabel={tx.confirmDate}
							testID="transaction-date-confirm"
							style={({ pressed }) => [
								styles.dateConfirmButton,
								pressed && { opacity: 0.78 },
							]}
							onPress={() => setDate(draftDate)}
						>
							<Text style={styles.dateConfirmButtonText}>{tx.confirmDate}</Text>
						</Pressable>
					</View>
				</View>

				)}
				{/* Merchant */}
				{!compactMode && (
				<View key="transaction-form-merchant" testID="transaction-form-merchant" style={styles.field}>
					<Text style={styles.label}>{tx.merchant}</Text>
					<TextInput
						accessibilityLabel={tx.merchantLabel}
						style={styles.textInput}
						value={merchant}
						onChangeText={setMerchant}
						placeholder={tx.merchantPlaceholder}
						placeholderTextColor={theme.colors.textMuted}
					/>
				</View>

				)}
				{/* Note */}
				{!compactMode && (
				<View key="transaction-form-note" testID="transaction-form-note" style={styles.field}>
					<Text style={styles.label}>{tx.note}</Text>
					<TextInput
						accessibilityLabel={tx.noteLabel}
						style={[
							styles.textInput,
							{ minHeight: 70, textAlignVertical: "top" },
						]}
						value={note}
						onChangeText={setNote}
						placeholder={tx.notePlaceholder}
						placeholderTextColor={theme.colors.textMuted}
						multiline
					/>
				</View>

				)}

				{compactMode && (
					<View
						key="transaction-form-compact"
						testID="transaction-form-compact"
						style={styles.compactFields}
					>
						{wallets.length === 0 ? (
							<View style={styles.warningCard}>
								<Text style={styles.warningText}>{tx.noWallet}</Text>
							</View>
						) : null}
						<TransactionFields
							draft={draft}
							onChange={handleDraftChange}
							wallets={draftWallets}
							categories={draftCategories}
							canCreate={canCreate}
							onOpenPicker={openCompactPicker}
							errors={draftErrors}
						/>

						<EntrySheet
							visible={picker === "category"}
							title={entryCopy(language).categoryLabel}
							onClose={closeCompactPicker}
							testID="transaction-category-sheet"
							premium={featureFlags.simplePremiumExperience}
						>
							{compactCategoryGroups
								? compactCategoryGroups.map(({ parent, children }) => (
										<View
											key={`group-${parent.name}`}
											testID={`transaction-category-group-${parent.name}`}
											style={styles.sheetGroup}
										>
											<Text style={styles.sheetGroupLabel}>{parent.name}</Text>
											{[parent, ...children].map((option) => {
												const name = option.name;
												const selected = Boolean(
													draft.category &&
														areCategoryNamesEquivalent(name, draft.category),
												);
												const isChild = Boolean(option.parentId);
												const label = !isChild
													? isEn
														? `All ${name}`
														: `Semua ${name}`
													: name;
												return (
													<Pressable
														key={`${parent.name}-${name}`}
														testID={`transaction-category-option-${name}`}
														accessibilityRole="button"
														accessibilityLabel={tx.pickCategory(label)}
														accessibilityState={{ selected }}
														onPress={() => {
															handleDraftChange({ category: name, categoryId: categoryIdForName(name) });
															closeCompactPicker();
														}}
														style={[
															styles.sheetOption,
															isChild && styles.sheetOptionChild,
															selected && styles.sheetOptionSelected,
														]}
													>
														<Text
															style={[
																styles.sheetOptionText,
																selected && styles.sheetOptionTextSelected,
															]}
														>
															{label}
														</Text>
													</Pressable>
												);
											})}
										</View>
									))
								: compactCategoryOptions.map((name) => {
								const selected = Boolean(
									draft.category &&
										areCategoryNamesEquivalent(name, draft.category),
								);
								return (
									<Pressable
										key={name}
										testID={`transaction-category-option-${name}`}
										accessibilityRole="button"
										accessibilityLabel={featureFlags.simplePremiumExperience && selected ? `${tx.pickCategory(name)}, ${isEn ? "Selected" : "Terpilih"}` : tx.pickCategory(name)}
										accessibilityState={{ selected }}
										onPress={() => {
											handleDraftChange({ category: name, categoryId: categoryIdForName(name) });
											closeCompactPicker();
										}}
										style={[
											styles.sheetOption,
											selected && styles.sheetOptionSelected,
										]}
									>
										<Text
											style={[
												styles.sheetOptionText,
												selected && styles.sheetOptionTextSelected,
											]}
										>
											{name}{featureFlags.simplePremiumExperience && selected ? " ✓" : null}
										</Text>
									</Pressable>
								);
							})}
						</EntrySheet>

						<EntrySheet
							visible={picker === "wallet"}
							title={entryCopy(language).walletLabel}
							onClose={closeCompactPicker}
							testID="transaction-wallet-sheet"
							premium={featureFlags.simplePremiumExperience}
						>
							{wallets.map((wallet) => {
								const selected = draft.walletId === wallet.id;
								return (
									<Pressable
										key={wallet.id}
										testID={`transaction-wallet-option-${wallet.id}`}
										accessibilityRole="button"
										accessibilityLabel={featureFlags.simplePremiumExperience && selected ? `${tx.pickWallet(wallet.name)}, ${isEn ? "Selected" : "Terpilih"}` : tx.pickWallet(wallet.name)}
										accessibilityState={{ selected }}
										onPress={() => {
											handleDraftChange({ walletId: wallet.id });
											closeCompactPicker();
										}}
										style={[
											styles.sheetOption,
											selected && styles.sheetOptionSelected,
										]}
									>
										<Text
											style={[
												styles.sheetOptionText,
												selected && styles.sheetOptionTextSelected,
											]}
										>
											{wallet.name}{featureFlags.simplePremiumExperience && selected ? " ✓" : null}
										</Text>
									</Pressable>
								);
							})}
						</EntrySheet>

						<EntrySheet
							visible={picker === "targetWallet"}
							title={entryCopy(language).targetWalletLabel}
							onClose={closeCompactPicker}
							testID="transaction-target-wallet-sheet"
							premium={featureFlags.simplePremiumExperience}
						>
							{wallets
								.filter((wallet) => wallet.id !== draft.walletId)
								.map((wallet) => {
									const selected = draft.targetWalletId === wallet.id;
									return (
										<Pressable
											key={wallet.id}
											testID={`transaction-target-wallet-option-${wallet.id}`}
											accessibilityRole="button"
											accessibilityLabel={featureFlags.simplePremiumExperience && selected ? `${tx.pickTargetWallet(wallet.name)}, ${isEn ? "Selected" : "Terpilih"}` : tx.pickTargetWallet(wallet.name)}
											accessibilityState={{ selected }}
											onPress={() => {
												handleDraftChange({ targetWalletId: wallet.id });
												closeCompactPicker();
											}}
											style={[
												styles.sheetOption,
												selected && styles.sheetOptionSelected,
											]}
										>
											<Text
												style={[
													styles.sheetOptionText,
													selected && styles.sheetOptionTextSelected,
												]}
											>
												{wallet.name}{featureFlags.simplePremiumExperience && selected ? " ✓" : null}
											</Text>
										</Pressable>
									);
								})}
						</EntrySheet>

						<EntrySheet
							visible={picker === "date"}
							title={entryCopy(language).datePickerTitle}
							onClose={cancelCompactDate}
							testID="transaction-date-sheet"
							premium={featureFlags.simplePremiumExperience}
						>
							<IOSWheelDatePicker
								value={compactDate}
								onChange={setCompactDate}
								locale={isEn ? "en" : "id"}
								testID="transaction-date-wheel-picker"
								showValueLabel={false}
							/>
							<Pressable
								accessibilityRole="button"
								accessibilityLabel={tx.confirmDate}
								testID="transaction-date-confirm"
								onPress={confirmCompactDate}
								style={styles.dateConfirmButton}
							>
								<Text style={styles.dateConfirmButtonText}>
									{tx.confirmDate}
								</Text>
							</Pressable>
						</EntrySheet>
					</View>
				)}

				{error && <Text key="transaction-form-error" testID="transaction-form-error" style={styles.errorText}>{error}</Text>}
				{successMessage && <Text key="transaction-form-success" testID="transaction-form-success" style={styles.successText}>{successMessage}</Text>}

				<View key="transaction-form-actions" style={styles.actionRow}>
					{isEditMode ? (
						<Pressable
							testID="transaction-form-cancel"
							accessibilityRole="button"
							accessibilityLabel={tx.cancelLabel}
							onPress={() => {
								resetForm();
								resetCompactForm();
								router.back();
							}}
							style={styles.cancelButton}
						>
							<Text style={styles.cancelText}>{tx.cancel}</Text>
						</Pressable>
					) : null}
					<Pressable
						testID="transaction-form-submit"
						accessibilityRole="button"
						accessibilityLabel={isEditMode ? tx.saveEditLabel : tx.saveCreateLabel}
						accessibilityState={{ disabled: submitDisabled, busy: submitting }}
						onPress={submitHandler}
						disabled={submitDisabled}
						style={[styles.submitButton, styles.actionButton, submitDisabled && { opacity: 0.4 }]}
					>
						{submitting ? (
							<ActivityIndicator color={theme.colors.textInverse} />
						) : (
							<Text style={styles.submitText}>
								{isEditMode ? tx.saveEdit : tx.saveCreate}
							</Text>
						)}
					</Pressable>
				</View>
				</StaggeredStack>


				<View style={{ height: 60 }} />
			</ScrollView>
		</PageEntrance>
	);
}

function createStyles(theme: ReturnType<typeof useTheme>["theme"], polish = false) {
	return StyleSheet.create({
		screen: { flex: 1, backgroundColor: fe.paper },
		content: { padding: 20, gap: 16, paddingBottom: 30 },
		headerRow: {
			minHeight: 132,
			flexDirection: "row",
			justifyContent: "space-between",
			alignItems: "flex-start",
			gap: 12,
			padding: 20,
			borderRadius: 28,
			overflow: "hidden",
			shadowColor: fe.navy,
			shadowOpacity: 0.18,
			shadowRadius: 24,
			shadowOffset: { width: 0, height: 12 },
			elevation: 8,
		},
		title: {
			color: fe.white,
			fontSize: 26,
			fontWeight: "800",
			letterSpacing: -0.4,
		},
		subtitle: { color: polish ? pwaHeroCaption : "rgba(255,255,255,0.68)", fontSize: 13, marginTop: 4 },
		closeBtn: {
			minWidth: 44,
			minHeight: 44,
			borderRadius: 22,
			backgroundColor: "rgba(255,255,255,0.14)",
			alignItems: "center",
			justifyContent: "center",
		},
		typeRow: { flexDirection: "row", gap: 10 },
		typeChip: {
			flex: 1,
			paddingVertical: 12,
			borderRadius: 12,
			borderWidth: 1,
			borderColor: theme.colors.borderSoft,
			backgroundColor: theme.colors.surface,
			alignItems: "center",
		},
		typeChipText: {
			color: theme.colors.textPrimary,
			fontSize: 14,
			fontWeight: "700",
		},
		field: { gap: 8 },
		label: {
			color: theme.colors.textSecondary,
			fontSize: 12,
			fontWeight: "700",
			textTransform: "uppercase",
		},
		amountRow: {
			flexDirection: "row",
			alignItems: "center",
			borderWidth: 1,
			borderColor: theme.colors.borderStrong,
			borderRadius: 12,
			backgroundColor: theme.colors.surface,
			paddingHorizontal: 14,
			paddingVertical: 10,
			gap: 8,
		},
		amountPrefix: {
			color: theme.colors.textSecondary,
			fontSize: 16,
			fontWeight: "700",
		},
		amountInput: {
			flex: 1,
			color: theme.colors.textPrimary,
			fontSize: 20,
			fontWeight: "800",
		},
		chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
		chip: {
			paddingHorizontal: 12,
			paddingVertical: 8,
			borderRadius: 999,
			borderWidth: 1,
			borderColor: theme.colors.borderSoft,
			backgroundColor: theme.colors.surface,
		},
		chipText: {
			color: theme.colors.textSecondary,
			fontSize: 12,
			fontWeight: "700",
		},
		categoryChipContent: { flexDirection: "row", alignItems: "center", gap: 6 },
		textInput: {
			borderWidth: 1,
			borderColor: theme.colors.borderStrong,
			borderRadius: 12,
			backgroundColor: theme.colors.surface,
			color: theme.colors.textPrimary,
			paddingHorizontal: 14,
			paddingVertical: 12,
			fontSize: 14,
		},
		dateConfirmCard: {
			minHeight: 54,
			borderWidth: 1,
			borderColor: theme.colors.borderSoft,
			borderRadius: 12,
			backgroundColor: theme.colors.mutedSurface,
			paddingHorizontal: 10,
			paddingVertical: 8,
			gap: 10,
			flexDirection: "row",
			alignItems: "center",
		},
		dateConfirmCopy: {
			flex: 1,
			gap: 2,
			minWidth: 0,
		},
		dateDraftText: {
			color: theme.colors.textPrimary,
			fontSize: 12,
			fontWeight: "800",
		},
		dateConfirmedText: {
			color: theme.colors.textMuted,
			fontSize: 10,
			fontWeight: "700",
		},
		dateConfirmButton: {
			minHeight: 38,
			borderRadius: 10,
			alignItems: "center",
			justifyContent: "center",
			paddingHorizontal: 14,
			backgroundColor: theme.mode === "light" ? theme.colors.brandPrimaryDeep : theme.colors.brandPrimary,
		},
		dateConfirmButtonText: {
			color: theme.colors.textInverse,
			fontSize: 12,
			fontWeight: "900",
		},
		warningCard: {
			padding: 12,
			borderRadius: 10,
			backgroundColor: `${theme.colors.warning}15`,
			borderWidth: 1,
			borderColor: `${theme.colors.warning}40`,
		},
		warningText: {
			color: theme.colors.warning,
			fontSize: 12,
			fontWeight: "600",
		},
		errorText: {
			color: theme.colors.danger,
			fontSize: 12,
			fontWeight: "600",
			backgroundColor: `${theme.colors.danger}10`,
			padding: 10,
			borderRadius: 10,
		},
		successText: {
			color: theme.colors.success,
			fontSize: 12,
			fontWeight: "700",
			backgroundColor: `${theme.colors.success}12`,
			padding: 10,
			borderRadius: 10,
		},
		actionRow: { flexDirection: "row", gap: 10, alignItems: "center" },
		actionButton: { flex: 1 },
		compactFields: { gap: 14 },
		sheetOption: {
			minHeight: 52,
			borderRadius: 14,
			borderWidth: 1,
			borderColor: fe.line,
			backgroundColor: fe.white,
			paddingHorizontal: 14,
			justifyContent: "center",
		},
		sheetOptionSelected: {
			backgroundColor: fe.blueDeep,
			borderColor: fe.blueDeep,
		},
		sheetOptionChild: {
			// Sub menjorok sedikit supaya hierarki terbaca tanpa garis tambahan.
			marginLeft: 12,
		},
		sheetGroup: {
			gap: 8,
		},
		sheetGroupLabel: {
			fontSize: 11,
			fontWeight: "800",
			letterSpacing: 0.6,
			textTransform: "uppercase",
			color: fe.textMuted,
			marginTop: 6,
			marginLeft: 2,
		},
		sheetOptionText: {
			color: fe.ink,
			fontSize: 15,
			fontWeight: "700",
		},
		sheetOptionTextSelected: {
			color: fe.white,
		},
		cancelButton: {
			flex: 1,
			borderRadius: 999,
			paddingVertical: 16,
			alignItems: "center",
			justifyContent: "center",
			borderWidth: 1,
			borderColor: theme.colors.borderStrong,
			backgroundColor: theme.colors.surface,
		},
		cancelText: {
			color: theme.colors.textPrimary,
			fontSize: 15,
			fontWeight: "800",
		},
		submitButton: {
			backgroundColor: theme.colors.brandPrimary,
			borderRadius: 999,
			paddingVertical: 16,
			alignItems: "center",
			justifyContent: "center",
			marginTop: 4,
		},
		submitText: {
			color: theme.colors.textInverse,
			fontSize: 15,
			fontWeight: "800",
		},
	});
}
