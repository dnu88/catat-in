import React from "react";
import { Alert, Platform } from "react-native";
import * as ImagePicker from "expo-image-picker";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { analyzeReceiptImage, uploadReceiptImage, type ReceiptExtraction } from "../src/services/receipt-intake";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import { classifyTransactionTextBatch } from "../src/services/transaction-classifier";
import { listCategories } from "../src/services/categories";
import { featureFlags } from "../src/config/features";
import * as merchantRules from "../src/services/merchant-rules";
import { EntryPersistenceError, saveEntry, reconcileEntry } from "../src/services/transaction-entry-persistence";

import CaptureScreen from "../app/(tabs)/capture";
import { I18nProvider } from "../src/i18n/i18n-context";
import { ThemeProvider } from "../src/theme/theme-context";

/**
 * Wiring proof for the presentation redesign gate (P2/T10).
 *
 * The redesign must be a pure presentation swap: with the flag OFF every legacy
 * branch still renders (existing suites cover behaviour), and with the flag ON
 * the legacy idle workspace is replaced by the single-CTA composer.
 */

let mockTransactionEntryV2 = true;
let mockSimpleNavigation = true;
let mockVoiceNote = false;
let mockSimplePremiumExperience = false;

jest.mock("../src/config/features", () => ({
	featureFlags: {
		get transactionEntryV2() {
			return mockTransactionEntryV2;
		},
		get simpleNavigation() {
			return mockSimpleNavigation;
		},
		get voiceNote() {
			return mockVoiceNote;
		},
		get importStatement() {
			return false;
		},
		get aiAutosaveText() {
			return false;
		},
		get simplePremiumExperience() {
			return mockSimplePremiumExperience;
		},
		isCategoryAiDisciplineUser: jest.fn(() => false),
		categoryAiDisciplineUsers: [],
	},
}));

jest.mock("expo-av", () => ({
	Audio: {
		requestPermissionsAsync: jest.fn<any, any[]>(),
		setAudioModeAsync: jest.fn<any, any[]>(),
		Recording: { createAsync: jest.fn<any, any[]>() },
		RecordingOptionsPresets: { HIGH_QUALITY: {} },
	},
}));

jest.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
	SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock("expo-image-picker", () => ({
	requestMediaLibraryPermissionsAsync: jest.fn<any, any[]>(async () => ({
		granted: true,
	})),
	launchImageLibraryAsync: jest.fn<any, any[]>(),
}));

jest.mock("../src/services/transactions", () => ({
	createTransaction: jest.fn<any, any[]>(async (input: Record<string, unknown>) => ({
		id: "tx-legacy",
		...input,
	})),
}));

jest.mock("../src/services/transaction-entry-persistence", () => {
	class EntryPersistenceError extends Error {
		kind: string;
		fields?: Record<string, unknown>;
		constructor(
			kind: string,
			message: string,
			options?: { fields?: Record<string, unknown> },
		) {
			super(message);
			this.name = "EntryPersistenceError";
			this.kind = kind;
			this.fields = options?.fields;
		}
	}
	return {
		EntryPersistenceError,
		saveEntry: jest.fn<any, any[]>(),
		reconcileEntry: jest.fn<any, any[]>(),
	};
});

jest.mock("../src/services/receipt-intake", () => ({
	analyzeTransactionText: jest.fn<any, any[]>(async () => ({ transactions: [] })),
	analyzeReceiptImage: jest.fn<any, any[]>(),
	getReceiptAuthSession: jest.fn<any, any[]>(async () => ({
		access_token: "token",
		user: { id: "user-1" },
	})),
	uploadReceiptImage: jest.fn<any, any[]>(),
	receiptExtractionToDraft: jest.fn<any, any[]>(),
	receiptExtractionToDrafts: jest.fn<any, any[]>(() => []),
	normalizeReceiptDate: (value: unknown, fallback?: unknown) =>
		typeof value === "string" && value.trim() ? value : (fallback ?? "2026-10-02"),
	reconcileReceipt: jest.fn<any, any[]>(() => ({ total: 0 })),
}));

jest.mock("../src/services/transaction-classifier", () => ({
	classifyTransactionTextBatch: jest.fn<any, any[]>(() => []),
	CLASSIFIER_HIGH_CONFIDENCE_THRESHOLD: 0.8,
}));

jest.mock("../src/services/categories", () => ({
	listCategories: jest.fn<any, any[]>(async () => []),
}));

jest.mock("../src/services/wallets", () => ({
	listWallets: jest.fn<any, any[]>(async () => mockWallets),
}));

let mockCanCreate = true;
let mockWallets: { id: string; name: string; is_active: boolean }[] = [
	{ id: "w-1", name: "Seabank", is_active: true },
];
let mockActiveContext: { type: "personal" } | { type: "household"; householdId: string; role: "owner" } = { type: "personal" };
const mockHouseholdId = "c6f2cc14-4d55-4397-8392-dcf88e8635f1";
const mockHouseholdName = "Diendi Family Household with a very long display name";
const mockSetPersonalContext = jest.fn<any, any[]>();
const mockSetActiveHousehold = jest.fn<any, any[]>();
jest.mock("../src/state/finance-context", () => ({
	useFinanceContext: () => ({
		activeContext: mockActiveContext,
		canCreate: mockCanCreate,
		memberships: [{ household_id: mockHouseholdId, role: "owner", households: { name: mockHouseholdName } }],
		setPersonalContext: (...args: unknown[]) => mockSetPersonalContext(...args),
		setActiveHousehold: (...args: unknown[]) => mockSetActiveHousehold(...args),
	}),
}));

const mockSupabaseClient = {
	auth: {
		getUser: jest.fn<any, any[]>(async () => ({
			data: { user: { id: "user-1" } },
		})),
	},
	from: jest.fn<any, any[]>(() => ({
		insert: jest.fn<any, any[]>(),
		select: jest.fn<any, any[]>(),
	})),
	functions: { invoke: jest.fn<any, any[]>() },
	rpc: jest.fn<any, any[]>(),
};
jest.mock("../src/lib/supabase", () => ({
	get supabase() { return mockSupabaseClient; },
	useSupabase: () => ({ supabase: mockSupabaseClient }),
}));

jest.mock("../src/hooks/useTransactionRealtime", () => ({
	useTransactionRealtime: () => ({ loading: false, transaction: null }),
}));

let mockEntitlementData: { photo_limit: number } | null = null;
let mockEntitlementLoading = false;
jest.mock("../src/hooks/useEntitlements", () => ({
	useEntitlements: () => ({
		data: mockEntitlementData,
		loading: mockEntitlementLoading,
		refresh: jest.fn<any, any[]>(async () => undefined),
	}),
}));

jest.mock("../src/services/budget-envelopes", () => ({
	createEnvelopeAllocation: jest.fn<any, any[]>(),
	syncEnvelopeAllocationForTransaction: jest.fn<any, any[]>(async () => undefined),
	deleteEnvelopeAllocationsForTransaction: jest.fn<any, any[]>(async () => undefined),
}));

jest.mock("../src/services/voice-intake", () => ({
	getVoiceAuthSession: jest.fn<any, any[]>(),
	processVoiceTransaction: jest.fn<any, any[]>(),
	uploadVoiceAudio: jest.fn<any, any[]>(),
}));

const mockPush = jest.fn<any, any[]>();
let mockBeforeRemove: (event: any) => void;
const mockNavigation = {
	addListener: jest.fn<any, any[]>((_name, listener) => {
		mockBeforeRemove = listener;
		return () => {};
	}),
	dispatch: jest.fn<any, any[]>(),
};
jest.mock("expo-router", () => ({
	useRouter: () => ({ push: mockPush }),
	useNavigation: () => mockNavigation,
	useLocalSearchParams: () => ({}),
	useFocusEffect: (callback: () => void | (() => void)) => {
		const ReactModule = require("react");
		ReactModule.useEffect(() => callback(), [callback]);
	},
}));

function renderCapture() {
	return render(
		<I18nProvider>
			<ThemeProvider>
				<CaptureScreen />
			</ThemeProvider>
		</I18nProvider>,
	);
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: Error) => void;
	const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
	return { promise, resolve, reject };
}

describe("Capture receipt scan progress on web", () => {
	const originalOS = Object.getOwnPropertyDescriptor(Platform, "OS")!;
	const picker = jest.mocked(ImagePicker.launchImageLibraryAsync);
	const analyze = jest.mocked(analyzeReceiptImage);
	const upload = jest.mocked(uploadReceiptImage);
	const photo = { uri: "file:///receipt.jpg", width: 100, height: 200 };
	const extraction: ReceiptExtraction = { total_amount: 25000, merchant: "Kedai", date: "2026-10-02", confidence: 0.96 };

	beforeEach(() => {
		Object.defineProperty(Platform, "OS", { configurable: true, value: "web" });
		mockSimplePremiumExperience = true;
		mockSimpleNavigation = true;
		mockTransactionEntryV2 = true;
		picker.mockReset();
		analyze.mockReset();
		upload.mockReset().mockResolvedValue("user-1/receipt.jpg");
	});

	afterEach(() => {
		Object.defineProperty(Platform, "OS", originalOS);
		mockSimplePremiumExperience = false;
		mockCanCreate = true;
		mockActiveContext = { type: "personal" };
		mockEntitlementData = null;
	});

	async function selectPhoto() {
		picker.mockResolvedValueOnce({ canceled: false, assets: [photo] });
		fireEvent.press(await screen.findByTestId(mockSimplePremiumExperience ? "capture-composer-receipt" : "capture-mode-Foto"));
		fireEvent.press(await screen.findByTestId("capture-receipt-pick"));
		await waitFor(() => expect(analyze).toHaveBeenCalledTimes(1));
	}

	const invalidations = ["finance context changes", "edit permission is lost", "Back leaves Foto", "photo entitlement locks"] as const;
	function invalidate(view: ReturnType<typeof renderCapture>, cause: typeof invalidations[number]) {
		if (cause === "Back leaves Foto") {
			const back = screen.getByTestId("capture-receipt-back");
			expect(back).not.toBeDisabled();
			fireEvent.press(back);
			return;
		}
		if (cause === "finance context changes") {
			mockActiveContext = { type: "household", householdId: mockHouseholdId, role: "owner" };
		} else if (cause === "edit permission is lost") {
			mockCanCreate = false;
		} else {
			mockEntitlementData = { photo_limit: 0 };
		}
		view.rerender(<I18nProvider><ThemeProvider><CaptureScreen /></ThemeProvider></I18nProvider>);
	}

	it.each(invalidations)("discards a late picker result when %s", async (cause) => {
		const result = deferred<ImagePicker.ImagePickerResult>();
		picker.mockReturnValueOnce(result.promise);
		const view = renderCapture();
		fireEvent.press(await screen.findByTestId("capture-composer-receipt"));
		fireEvent.press(screen.getByTestId("capture-receipt-pick"));
		expect(picker).toHaveBeenCalledTimes(1);
		invalidate(view, cause);
		await act(async () => result.resolve({ canceled: false, assets: [photo] }));
		expect(analyze).not.toHaveBeenCalled();
		expect(upload).not.toHaveBeenCalled();
		expect(screen.queryByTestId("transaction-review")).toBeNull();
		if (cause === "finance context changes" || cause === "edit permission is lost") {
			expect(screen.getByTestId("capture-receipt-pick")).toHaveTextContent("Pilih Foto Struk");
		} else {
			expect(screen.queryByTestId("capture-receipt-pick")).toBeNull();
		}
	});

	it.each(invalidations)("does not upload late OCR when %s", async (cause) => {
		const receipt = deferred<ReceiptExtraction>();
		analyze.mockReturnValueOnce(receipt.promise);
		const view = renderCapture();
		await selectPhoto();
		invalidate(view, cause);
		await act(async () => receipt.resolve(extraction));
		expect(upload).not.toHaveBeenCalled();
		expect(screen.queryByTestId("transaction-review")).toBeNull();
		expect(screen.queryByTestId("capture-receipt-scan-card")).toBeNull();
		if (cause === "finance context changes" || cause === "edit permission is lost") {
			expect(screen.getByTestId("capture-receipt-pick")).toHaveTextContent("Pilih Foto Struk");
		} else {
			expect(screen.getByTestId("capture-composer")).toBeTruthy();
		}
	});

	it("allows another chooser gesture even if the earlier chooser never settles", async () => {
		const original = deferred<ImagePicker.ImagePickerResult>();
		picker.mockReturnValueOnce(original.promise).mockResolvedValueOnce({ canceled: false, assets: [photo] });
		analyze.mockReturnValue(new Promise(() => {}));
		renderCapture();
		fireEvent.press(await screen.findByTestId("capture-composer-receipt"));
		const pick = screen.getByTestId("capture-receipt-pick");
		fireEvent.press(pick);
		expect(picker).toHaveBeenCalledTimes(1); // Must not await permission before opening on web.
		fireEvent.press(pick);
		expect(picker).toHaveBeenCalledTimes(2);
		await waitFor(() => expect(analyze).toHaveBeenCalledTimes(1));
		await act(async () => original.resolve({ canceled: false, assets: [{ ...photo, uri: "file:///stale.jpg" }] }));
		expect(analyze).toHaveBeenCalledTimes(1);
		expect(analyze.mock.calls[0][1].uri).toBe(photo.uri);
	});

	it("shows receipt progress and changes phase after 2.5 seconds", async () => {
		jest.useFakeTimers();
		try {
			analyze.mockReturnValue(new Promise(() => {}));
			const view = renderCapture();
			try {
				await act(async () => fireEvent.press(screen.getByTestId("capture-composer-receipt")));
				picker.mockResolvedValueOnce({ canceled: false, assets: [photo] });
				await act(async () => fireEvent.press(screen.getByTestId("capture-receipt-pick")));
				expect(screen.getByTestId("capture-receipt-scan-card")).toBeTruthy();
				const status = screen.getByTestId("capture-receipt-scan-status");
				expect(status).toHaveTextContent("Memindai struk…");
				expect(screen.getByText(/Membaca struk/)).toBeTruthy();
				expect(screen.getByText(/Mengenali nominal & tanggal/)).toBeTruthy();
				expect(screen.getByTestId("capture-receipt-pick")).toBeDisabled();
				expect(screen.getByTestId("capture-receipt-scan-cancel")).toHaveTextContent("Batalkan");
				expect(screen.getByTestId("capture-receipt-scan-change")).toHaveTextContent("Ganti Foto");
				act(() => jest.advanceTimersByTime(2499));
				expect(status).toHaveTextContent("Memindai struk…");
				act(() => jest.advanceTimersByTime(1));
				expect(status).toHaveTextContent("Menyusun transaksi");
			} finally {
				view.unmount();
			}
		} finally {
			jest.useRealTimers();
		}
	});

	it("cancels the scan, drops the photo and does not upload or open review on late success", async () => {
		const receipt = deferred<ReceiptExtraction>();
		analyze.mockReturnValueOnce(receipt.promise);
		renderCapture();
		await selectPhoto();
		fireEvent.press(screen.getByTestId("capture-receipt-scan-cancel"));
		expect(screen.queryByTestId("capture-receipt-scan-card")).toBeNull();
		expect(screen.getByTestId("capture-receipt-pick")).not.toBeDisabled();
		expect(screen.getByTestId("capture-receipt-pick")).toHaveTextContent("Pilih Foto Struk");
		await act(async () => receipt.resolve(extraction));
		expect(analyze).toHaveBeenCalledTimes(1);
		expect(upload).not.toHaveBeenCalled();
		expect(screen.queryByTestId("transaction-review")).toBeNull();
	});

	it.each(["success", "error"])("keeps the replacement running after the original finishes with %s", async (outcome) => {
		const original = deferred<ReceiptExtraction>();
		const replacement = deferred<ReceiptExtraction>();
		analyze.mockReturnValueOnce(original.promise).mockReturnValueOnce(replacement.promise);
		renderCapture();
		await selectPhoto();

		// Reselect the exact URI explicitly; this is a fresh scan, not auto-retry.
		picker.mockResolvedValueOnce({ canceled: false, assets: [photo] });
		fireEvent.press(screen.getByTestId("capture-receipt-scan-change"));
		await waitFor(() => expect(analyze).toHaveBeenCalledTimes(2));
		expect(analyze.mock.calls[1][1].uri).toBe(photo.uri);

		await act(async () => {
			if (outcome === "success") original.resolve(extraction);
			else original.reject(new Error("Original receipt failed"));
		});
		expect(screen.getByTestId("capture-receipt-scan-card")).toBeTruthy();
		expect(screen.getByTestId("capture-receipt-pick")).toBeDisabled();
		expect(screen.queryByText("Original receipt failed")).toBeNull();
		expect(screen.queryByTestId("transaction-review")).toBeNull();
		expect(upload).not.toHaveBeenCalled();

		await act(async () => replacement.resolve({ ...extraction, merchant: "Replacement receipt" }));
		expect(await screen.findByTestId("transaction-review")).toBeTruthy();
		expect(screen.queryByTestId("capture-receipt-scan-card")).toBeNull();
		expect(analyze).toHaveBeenCalledTimes(2);
		expect(upload).toHaveBeenCalledTimes(1);
	});

	it("stays idle if the replacement picker is dismissed", async () => {
		const original = deferred<ReceiptExtraction>();
		analyze.mockReturnValueOnce(original.promise);
		renderCapture();
		await selectPhoto();
		picker.mockResolvedValueOnce({ canceled: true, assets: null });
		fireEvent.press(screen.getByTestId("capture-receipt-scan-change"));
		await waitFor(() => expect(picker).toHaveBeenCalledTimes(2));
		await act(async () => original.reject(new Error("Original receipt failed")));
		expect(screen.queryByTestId("capture-receipt-scan-card")).toBeNull();
		expect(screen.getByTestId("capture-receipt-pick")).toHaveTextContent("Pilih Foto Struk");
		expect(screen.queryByText("Original receipt failed")).toBeNull();
		expect(analyze).toHaveBeenCalledTimes(1);
	});

	it("does not open a stale review when cancellation happens during upload", async () => {
		const pendingUpload = deferred<string>();
		analyze.mockResolvedValueOnce(extraction);
		upload.mockReturnValueOnce(pendingUpload.promise);
		renderCapture();
		await selectPhoto();
		await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
		fireEvent.press(screen.getByTestId("capture-receipt-scan-cancel"));
		await act(async () => pendingUpload.resolve("user-1/canceled.jpg"));
		expect(screen.queryByTestId("transaction-review")).toBeNull();
		expect(screen.queryByTestId("capture-receipt-scan-card")).toBeNull();
	});

	it("keeps the legacy picker and Process button when polish is off", async () => {
		mockSimplePremiumExperience = false;
		mockSimpleNavigation = false;
		analyze.mockReturnValue(new Promise(() => {}));
		renderCapture();
		await selectPhoto();
		expect(screen.queryByTestId("capture-receipt-scan-card")).toBeNull();
		expect(screen.getByTestId("capture-receipt-pick")).not.toBeDisabled();
		expect(screen.getByTestId("capture-receipt-pick")).toHaveTextContent("Ganti Foto Struk");
		expect(screen.getByTestId("capture-receipt-process")).toBeDisabled();
	});

	it("shows English progress without restructuring the non-simple Process button", async () => {
		mockSimpleNavigation = false;
		const getItem = jest.mocked(AsyncStorage.getItem);
		const previous = getItem.getMockImplementation()!;
		getItem.mockImplementation(async (key) => key === "kaswise:language-preference" ? "en" : null);
		try {
			analyze.mockReturnValue(new Promise(() => {}));
			renderCapture();
			await selectPhoto();
			expect(screen.getByText("Scanning receipt…")).toBeTruthy();
			expect(screen.getByText(/Reading receipt/)).toBeTruthy();
			expect(screen.getByText(/Detecting amount & date/)).toBeTruthy();
			expect(screen.getByText(/Building transaction/)).toBeTruthy();
			expect(screen.getByTestId("capture-receipt-scan-cancel")).toHaveTextContent("Cancel");
			expect(screen.getByTestId("capture-receipt-scan-change")).toHaveTextContent("Change photo");
			expect(screen.getByTestId("capture-receipt-process")).toBeDisabled();
		} finally {
			getItem.mockImplementation(previous);
		}
	});

	it.each([
		["en", "Kebutuhan Rumah & Pribadi", "Household & Personal Care"],
		["id", "Household & Personal Care", "Kebutuhan Rumah & Pribadi"],
	])("renders receipt categories in %s when OCR returns %s", async (language, category, expected) => {
		const getItem = jest.mocked(AsyncStorage.getItem);
		const previous = getItem.getMockImplementation()!;
		getItem.mockImplementation(async (key) => key === "kaswise:language-preference" ? language : null);
		try {
			analyze.mockResolvedValueOnce({ ...extraction, category });
			renderCapture();
			await selectPhoto();
			const preview = await screen.findByTestId("capture-receipt-preview");
			expect(within(preview).getByText(new RegExp(` · ${expected} · `))).toBeTruthy();
			const field = within(screen.getByTestId("transaction-review")).getByTestId(/^draft-.*-category$/);
			expect(within(field).getByText(expected)).toBeTruthy();
		} finally {
			getItem.mockImplementation(previous);
		}
	});

	it("keeps a custom alias in the receipt picker, preview and review", async () => {
		const getItem = jest.mocked(AsyncStorage.getItem);
		const previous = getItem.getMockImplementation()!;
		const categories = jest.mocked(listCategories);
		const previousCategories = categories.getMockImplementation()!;
		getItem.mockImplementation(async (key) => key === "kaswise:language-preference" ? "en" : null);
		const actual = jest.requireActual<typeof import("../src/services/categories")>("../src/services/categories");
		categories.mockResolvedValue(actual.dedupeCategoriesByCanonicalId([
			{ id: "builtin", name: "Personal Shopping", is_default: true },
			{ id: "custom", name: "Tokopedia", is_default: false },
		] as Awaited<ReturnType<typeof listCategories>>));
		try {
			analyze.mockResolvedValueOnce(extraction);
			renderCapture();
			await selectPhoto();
			const field = await screen.findByTestId(/^draft-.*-category$/);
			fireEvent.press(field);
			const option = await screen.findByTestId("entry-category-custom");
			expect(within(option).getByText("Tokopedia")).toBeTruthy();
			expect(within(screen.getByTestId("entry-category-builtin")).getByText("Personal Shopping")).toBeTruthy();
			fireEvent.press(option);
			expect(within(screen.getByTestId("capture-receipt-preview")).getByText(/ · Tokopedia · /)).toBeTruthy();
			expect(within(screen.getByTestId(/^draft-.*-category$/)).getByText("Tokopedia")).toBeTruthy();
		} finally {
			getItem.mockImplementation(previous);
			categories.mockImplementation(previousCategories);
		}
	});

	it.each(["en", "id"])("keeps and learns the exact selected receipt identity across a retry in %s", async (language) => {
		const categories = jest.mocked(listCategories);
		const previousCategories = categories.getMockImplementation()!;
		const discipline = jest.mocked(featureFlags.isCategoryAiDisciplineUser);
		const learn = jest.spyOn(merchantRules, "upsertMerchantRule").mockResolvedValue();
		const save = jest.mocked(saveEntry);
		const getItem = jest.mocked(AsyncStorage.getItem);
		const previous = getItem.getMockImplementation()!;
		const actual = jest.requireActual<typeof import("../src/services/categories")>("../src/services/categories");
		const rows = [
			{ id: "custom", name: "Belanja Pribadi", type: "expense", is_default: false },
			{ id: "builtin", name: "Personal Shopping", type: "expense", is_default: true, parent_id: "parent" },
			{ id: "parent", name: "Household & Personal Care", type: "expense", is_default: true },
			{ id: "archived", name: "Belanja Pribadi", type: "expense", is_archived: true },
			{ id: "income", name: "Belanja Pribadi", type: "income" },
		] as Awaited<ReturnType<typeof listCategories>>;
		categories.mockResolvedValue(actual.dedupeCategoriesByCanonicalId(rows));
		discipline.mockReturnValue(true);
		getItem.mockImplementation(async (key) => key === "kaswise:language-preference" ? language : null);
		save.mockRejectedValueOnce(new EntryPersistenceError("validation", "Please retry"))
			.mockResolvedValueOnce({ transactions: [], budgetSyncWarning: false });
		try {
			analyze.mockResolvedValueOnce({ ...extraction, category: "Personal Shopping" });
			renderCapture();
			await selectPhoto();
			const field = await screen.findByTestId(/^draft-.*-category$/);
			expect(within(field).getByText(language === "en" ? "Personal Shopping" : "Belanja Pribadi")).toBeTruthy();
			fireEvent.press(field);
			expect(screen.queryByTestId("entry-category-archived")).toBeNull();
			expect(screen.queryByTestId("entry-category-income")).toBeNull();
			if (language === "id") {
				expect(screen.getByText("Belanja Pribadi · Kustom")).toBeTruthy();
				expect(screen.getByText("Belanja Pribadi · Kebutuhan Rumah & Pribadi")).toBeTruthy();
			}
			fireEvent.press(await screen.findByTestId("entry-category-custom"));
			expect(within(screen.getByTestId(/^draft-.*-category$/)).getByText("Belanja Pribadi")).toBeTruthy();
			const saveButton = screen.getByTestId("review-save");
			await act(async () => fireEvent.press(saveButton));
			fireEvent.press(await screen.findByTestId("capture-entry-retry"));
			const retryButton = await screen.findByTestId("review-save");
			expect(retryButton).not.toBeDisabled();
			await act(async () => fireEvent.press(retryButton));
			await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
			await waitFor(() => expect(learn).toHaveBeenCalledWith(expect.anything(), "user-1", null, "Kedai", "Belanja Pribadi", "custom"));
			const [first, retry] = save.mock.calls.map(([input]) => input);
			expect(first.drafts[0]).toMatchObject({ category: "Belanja Pribadi", categoryId: "custom" });
			expect(retry.drafts[0]).toMatchObject({ category: "Belanja Pribadi", categoryId: "custom" });
			expect(first.categories).toEqual(expect.arrayContaining([
				expect.objectContaining({ id: "builtin", parent_id: "parent", is_default: true }),
				expect.objectContaining({ id: "custom", is_default: false }),
			]));
			expect(retry.requestId).toBe(first.requestId);
			expect(retry.fingerprint).toBe(first.fingerprint);
			expect(within(await screen.findByTestId("capture-entry-success")).getByText(/: Belanja Pribadi$/)).toBeTruthy();
		} finally {
			categories.mockImplementation(previousCategories);
			discipline.mockReturnValue(false);
			getItem.mockImplementation(previous);
			learn.mockRestore();
			save.mockReset();
		}
	});

	it("retries the same failed photo in simple mode without reopening the picker", async () => {
		mockTransactionEntryV2 = false;
		analyze.mockRejectedValueOnce(new Error("Retry scan")).mockReturnValue(new Promise(() => {}));
		renderCapture();
		await selectPhoto();
		const retry = await screen.findByTestId("capture-error-retry");
		act(() => {
			fireEvent.press(retry);
			fireEvent.press(retry);
		});
		await waitFor(() => expect(analyze).toHaveBeenCalledTimes(2));
		expect(picker).toHaveBeenCalledTimes(1);
		expect(screen.getByTestId("capture-receipt-scan-card")).toBeTruthy();
	});

	it("only starts one retry when Process is tapped twice before the busy render", async () => {
		mockSimpleNavigation = false;
		analyze.mockRejectedValueOnce(new Error("Retry scan")).mockReturnValue(new Promise(() => {}));
		renderCapture();
		await selectPhoto();
		await waitFor(() => expect(screen.getByTestId("capture-receipt-process")).not.toBeDisabled());
		const processButton = screen.getByTestId("capture-receipt-process");
		act(() => {
			fireEvent.press(processButton);
			fireEvent.press(processButton);
		});
		await act(async () => {});
		expect(analyze).toHaveBeenCalledTimes(2);
		expect(screen.getByTestId("capture-receipt-scan-card")).toBeTruthy();
	});
});

describe("Capture premium presentation gate", () => {
	it("shows the membership display name, never the household UUID", async () => {
		mockSimplePremiumExperience = true;
		mockActiveContext = { type: "household", householdId: mockHouseholdId, role: "owner" };
		try {
			renderCapture();
			await screen.findByTestId("capture-composer");
			expect(screen.queryByText(mockHouseholdId)).toBeNull();
			expect(screen.getAllByText(mockHouseholdName).length).toBeGreaterThan(0);
		} finally {
			mockActiveContext = { type: "personal" };
		}
	});
	beforeEach(() => {
		mockTransactionEntryV2 = true;
		mockSimpleNavigation = true;
		mockVoiceNote = false;
		mockSimplePremiumExperience = false;
		mockCanCreate = true;
		mockWallets = [{ id: "w-1", name: "Seabank", is_active: true }];
		mockSetPersonalContext.mockReset();
		mockSetActiveHousehold.mockReset();
		mockPush.mockReset();
	});

	it("keeps the legacy workspace when the redesign flag is OFF", async () => {
		renderCapture();

		expect(await screen.findByTestId("capture-input")).toBeTruthy();
		expect(screen.queryByTestId("capture-composer")).toBeNull();
	});

	it("requires explicit discard before opening Manual with typed Capture text", async () => {
		mockSimplePremiumExperience = true;
		renderCapture();
		await screen.findByTestId("capture-composer");
		fireEvent.changeText(screen.getByTestId("capture-composer-input"), "Unsaved QA draft: do not process");
		const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
		fireEvent.press(screen.getByTestId("capture-composer-manual"));
		expect(mockPush).not.toHaveBeenCalled();
		expect(alert).toHaveBeenCalled();
		const buttons = alert.mock.calls[0][2]!;
		act(() => buttons.find((button) => button.style === "cancel")?.onPress?.());
		expect(screen.getByTestId("capture-composer-input").props.value).toBe("Unsaved QA draft: do not process");
		expect(mockPush).not.toHaveBeenCalled();
		act(() => buttons.find((button) => button.style === "destructive")?.onPress?.());
		expect(mockPush).toHaveBeenCalledWith("/(tabs)/transaction-new");
		alert.mockRestore();
	});

	it("blocks unresolved reconciliation but releases exit after COMPLETE confirmation", async () => {
		mockSimplePremiumExperience = true;
		jest.mocked(classifyTransactionTextBatch).mockReturnValue([
			{ transactionType: "expense", amount: 35000, categoryId: null,
				categoryName: "Makan & Minum", merchant: "Kopi", note: "Beli kopi",
				date: "2026-10-02", confidence: 0.96, matchedKeywords: [], matchedConcept: "food" },
			{ transactionType: "expense", amount: 25000, categoryId: null,
				categoryName: "Makan & Minum", merchant: "Roti", note: "Beli roti",
				date: "2026-10-02", confidence: 0.96, matchedKeywords: [], matchedConcept: "food" },
		]);
		jest.mocked(saveEntry).mockRejectedValue(new EntryPersistenceError("network", "Timeout"));
		let complete!: (rows: any[]) => void;
		jest.mocked(reconcileEntry).mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
		const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
		const preventDefault = jest.fn();
		const attemptExit = () => {
			preventDefault.mockClear();
			act(() => mockBeforeRemove({ preventDefault, data: { action: { type: "GO_BACK" } } }));
		};
		try {
			renderCapture();
			await screen.findByTestId("capture-composer");
			fireEvent.changeText(screen.getByTestId("capture-composer-input"), "Beli kopi 35rb");
			fireEvent.press(screen.getByTestId("capture-composer-submit"));
			fireEvent.press(await screen.findByTestId("batch-review-save"));
			await waitFor(() => expect(reconcileEntry).toHaveBeenCalledTimes(1));
			attemptExit();
			expect(preventDefault).toHaveBeenCalledTimes(1);
			expect(alert.mock.calls.at(-1)?.[2]).toBeUndefined();
			await act(async () => complete([{ id: "tx-1", wallet_id: "w-1", amount: 35000, description: "Beli kopi" }]));
			await screen.findByTestId("capture-composer-check-status");
			attemptExit();
			expect(preventDefault).toHaveBeenCalledTimes(1);
			expect(alert.mock.calls.at(-1)?.[2]).toBeUndefined();
			jest.mocked(reconcileEntry).mockRejectedValueOnce(new Error("Offline"));
			fireEvent.press(screen.getByTestId("capture-composer-check-status"));
			await screen.findByText("Hasil simpan belum bisa dipastikan. Periksa lagi sebelum mencoba ulang.");
			attemptExit();
			expect(preventDefault).toHaveBeenCalledTimes(1);
			expect(alert.mock.calls.at(-1)?.[2]).toBeUndefined();
			jest.mocked(reconcileEntry).mockResolvedValueOnce([
				{ id: "tx-1", wallet_id: "w-1", amount: 35000, description: "Beli kopi" } as any,
				{ id: "tx-2", wallet_id: "w-1", amount: 25000, description: "Beli roti" } as any,
			]);
			fireEvent.press(screen.getByTestId("capture-composer-check-status"));
			await screen.findByTestId("capture-entry-success");
			alert.mockClear();
			attemptExit();
			expect(preventDefault).not.toHaveBeenCalled();
			expect(alert).not.toHaveBeenCalled();
			expect(saveEntry).toHaveBeenCalledTimes(1);
		} finally {
			alert.mockRestore();
			jest.mocked(classifyTransactionTextBatch).mockReset();
			jest.mocked(classifyTransactionTextBatch).mockReturnValue([]);
			jest.mocked(saveEntry).mockReset();
			jest.mocked(reconcileEntry).mockReset();
		}
	});

	it("swaps only the idle workspace when the redesign flag is ON", async () => {
		mockSimplePremiumExperience = true;
		renderCapture();

		expect(await screen.findByTestId("capture-composer")).toBeTruthy();
		// The legacy idle workspace and its secondary actions are gone.
		expect(screen.queryByTestId("capture-input")).toBeNull();
		expect(screen.queryByTestId("capture-secondary-actions")).toBeNull();
		// Exactly one dominant CTA on the surface.
		expect(screen.getAllByTestId("capture-composer-submit")).toHaveLength(1);
	});

	it.each([0, 10])("honors the first Struk tap after photo entitlement resolves to %s", async (photoLimit) => {
		mockSimplePremiumExperience = true;
		mockEntitlementData = null;
		mockEntitlementLoading = true;
		const view = renderCapture();
		try {
			await screen.findByTestId("capture-composer");
			fireEvent.press(screen.getByTestId("capture-composer-receipt"));
			expect(screen.queryByTestId("capture-receipt-pick")).toBeNull();
			expect(mockPush).not.toHaveBeenCalled();
			// Repeated taps during lookup coalesce into the same pending intent.
			fireEvent.press(screen.getByTestId("capture-composer-receipt"));
			mockEntitlementData = { photo_limit: photoLimit };
			mockEntitlementLoading = false;
			view.rerender(<I18nProvider><ThemeProvider><CaptureScreen /></ThemeProvider></I18nProvider>);
			if (photoLimit === 0) {
				await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/upgrade"));
				expect(screen.queryByTestId("capture-receipt-pick")).toBeNull();
			} else {
				expect(await screen.findByTestId("capture-receipt-pick")).toBeTruthy();
				expect(mockPush).not.toHaveBeenCalled();
			}
		} finally {
			mockEntitlementData = null;
			mockEntitlementLoading = false;
		}
	});

	it("Struk opens the receipt picker instead of keeping the text composer", async () => {
		mockSimplePremiumExperience = true;
		renderCapture();
		await screen.findByTestId("capture-composer");
		fireEvent.press(screen.getByTestId("capture-composer-receipt"));
		expect(screen.getByTestId("capture-receipt-pick")).toBeTruthy();
		expect(screen.queryByTestId("capture-composer")).toBeNull();
	});

	it("keeps voice hidden in the composer when the voice flag is OFF", async () => {
		mockSimplePremiumExperience = true;
		mockVoiceNote = false;
		renderCapture();

		await screen.findByTestId("capture-composer");
		expect(screen.queryByTestId("capture-composer-voice")).toBeNull();
	});

	it("shows voice only when the voice flag is ON", async () => {
		mockSimplePremiumExperience = true;
		mockVoiceNote = true;
		renderCapture();

		await screen.findByTestId("capture-composer");
		expect(screen.getByTestId("capture-composer-voice")).toBeTruthy();
	});

	it("keeps the viewer blocked inside the composer", async () => {
		mockSimplePremiumExperience = true;
		mockCanCreate = false;
		renderCapture();

		await screen.findByTestId("capture-composer");
		expect(screen.getByTestId("capture-composer-submit").props.accessibilityState)
			.toMatchObject({ disabled: true });
	});

	it("owns the context and wallet row instead of the legacy destination row", async () => {
		mockSimplePremiumExperience = true;
		renderCapture();

		await screen.findByTestId("capture-composer");
		// Legacy destination row is gone; the composer row + host switcher remain.
		expect(screen.queryByTestId("capture-destination")).toBeNull();
		expect(screen.getByTestId("capture-composer-context")).toBeTruthy();
		expect(screen.getByTestId("finance-context-switcher")).toBeTruthy();
		// Wallets are loaded in this fixture, so the control is ready-state.
		expect(await screen.findByTestId("capture-composer-wallet")).toBeTruthy();
	});

	it("offers wallet creation when the active context has no wallet", async () => {
		mockSimplePremiumExperience = true;
		mockWallets = [];
		renderCapture();

		await screen.findByTestId("capture-composer");
		expect(await screen.findByTestId("capture-composer-create-wallet")).toBeTruthy();
		expect(screen.queryByTestId("capture-composer-wallet")).toBeNull();
	});

	it("does not switch money space from the composer row without a draft", async () => {
		mockSimplePremiumExperience = true;
		renderCapture();

		await screen.findByTestId("capture-composer");
		// No Alert should be needed when there is no unsaved work: the guard
		// allows the switch immediately.
		const alertSpy = jest.spyOn(Alert, "alert");
		fireEvent.press(screen.getByTestId("finance-context-switcher"));
		fireEvent.press(screen.getByTestId("finance-context-option-personal"));

		expect(alertSpy).not.toHaveBeenCalled();
		alertSpy.mockRestore();
	});
});

/**
 * T12 measurement — recorded in the deterministic surface, not estimated.
 *
 * Baseline (flag OFF) idle surface exposes 2 mode chips + 1 submit + 2 secondary
 * actions = 5 interactive decisions. The premium surface is 1 submit + 2
 * secondary = 3, and the wallet is pre-selected, so the happy path after typing
 * is a single tap.
 */
describe("Capture happy-path decision/tap count", () => {
	beforeEach(() => {
		mockTransactionEntryV2 = true;
		mockSimpleNavigation = true;
		mockVoiceNote = false;
		mockSimplePremiumExperience = false;
		mockCanCreate = true;
		mockWallets = [{ id: "w-1", name: "Seabank", is_active: true }];
	});

	it("baseline idle surface exposes the mode chips (more decisions)", async () => {
		renderCapture();

		await screen.findByTestId("capture-input");
		expect(screen.getByTestId("capture-mode-Teks")).toBeTruthy();
		expect(screen.getByTestId("capture-mode-Foto")).toBeTruthy();
		expect(screen.getByTestId("capture-text-submit")).toBeTruthy();
		expect(screen.getByTestId("capture-secondary-actions")).toBeTruthy();
	});

	it("premium idle surface removes the mode decision", async () => {
		mockSimplePremiumExperience = true;
		renderCapture();

		await screen.findByTestId("capture-composer");
		// No pre-submit mode choice, and manual/receipt stay secondary.
		expect(screen.queryByTestId("capture-mode-Teks")).toBeNull();
		expect(screen.queryByTestId("capture-mode-Foto")).toBeNull();
		expect(screen.getByTestId("capture-composer-submit")).toBeTruthy();
	});

	it("requires no extra tap before submit: the wallet is pre-selected", async () => {
		mockSimplePremiumExperience = true;
		renderCapture();

		await screen.findByTestId("capture-composer");
		expect(
			screen.getByTestId("capture-composer-submit").props.accessibilityState,
		).toMatchObject({ disabled: false });
		expect(screen.getByTestId("capture-composer-wallet")).toBeTruthy();
		// The picker stays collapsed: choosing a wallet is opt-in, not required.
		expect(screen.queryByTestId("capture-composer-wallet-options")).toBeNull();
	});
});
