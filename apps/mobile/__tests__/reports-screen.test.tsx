import {
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";

import { featureFlags } from "../src/config/features";
import {
	notifyTransactionsChanged,
	subscribeTransactionsChanges,
} from "../src/services/wallet-events";
import ReportsScreen from "../app/(tabs)/reports";
import { ThemeProvider } from "../src/theme/theme-context";
import { SupabaseProvider } from "../src/lib/supabase";
import { I18nProvider } from "../src/i18n/i18n-context";

let mockActiveContext:
	| { type: "personal" }
	| { type: "household"; householdId: string; role: "admin" | "viewer" } = {
	type: "personal",
};

const defaultMockTransactions = [
	{
		amount: 125000,
		transaction_type: "income",
		category: "Pendapatan",
		date: "2026-07-05",
		description: "Bonus modern schema",
		merchant: "Klien",
	},
	{
		nominal: 500000,
		type: "expense",
		kategori: "Makan",
		tanggal: "2026-07-01",
		catatan: "Nasi padang",
		merchant: "RM Sederhana",
	},
	{
		nominal: 350000,
		type: "expense",
		kategori: "Belanja",
		tanggal: "2026-07-02",
		catatan: "Groceries",
		merchant: "Supermarket",
	},
	{
		nominal: 200000,
		type: "expense",
		kategori: "Transport",
		tanggal: "2026-07-03",
		catatan: "Taxi",
		merchant: "Grab",
	},
	{
		nominal: 150000,
		type: "expense",
		kategori: "Kesehatan",
		tanggal: "2026-07-04",
		catatan: "Vitamin",
		merchant: "Apotek",
	},
];

let mockTransactions = defaultMockTransactions;

jest.mock("../src/lib/supabase", () => {
	const gteMock = jest.fn(() => chain);
	const lteMock = jest.fn(async () => ({
		data: mockTransactions,
		error: null,
	}));
	(globalThis as any).__reportsGteMock = gteMock;
	(globalThis as any).__reportsLteMock = lteMock;

	const chain: {
		select: jest.Mock;
		eq: jest.Mock;
		gte: jest.Mock;
		lte: jest.Mock;
		is: jest.Mock;
		then: jest.Mock;
	} = {
		select: jest.fn(() => chain),
		eq: jest.fn(() => chain),
		is: jest.fn(() => chain),
		gte: gteMock,
		lte: lteMock,
		then: jest.fn((resolve, reject) =>
			Promise.resolve({ data: mockTransactions, error: null }).then(resolve, reject),
		),
	};
	(globalThis as any).__reportsQueryChain = chain;

	return {
		useSupabase: () => ({
			supabase: {
				auth: {
					getUser: jest.fn(async () => ({ data: { user: { id: "user-1" } } })),
				},
				from: jest.fn(() => chain),
				// Realtime channel untuk useTransactionsChanged: handler
				// disimpan agar test bisa mensimulasikan event
				// postgres_changes; removeChannel dicatat untuk assert
				// unsubscribe saat unmount.
				channel: jest.fn(() => ({
					on: (
						_event: string,
						_filter: Record<string, unknown>,
						callback: (payload: unknown) => void,
					) => {
						(globalThis as any).__reportsRealtimeHandler = callback;
						return { subscribe: () => ({}) };
					},
					subscribe: () => ({}),
					unsubscribe: () => ({}),
				})),
				removeChannel: jest.fn(async () => {
					(globalThis as any).__reportsRemoveChannelCalled = true;
				}),
				},
			}),
			SupabaseProvider: ({ children }: { children: React.ReactNode }) => children,
			// Ekspor modul-level `supabase` — hook useTransactionsChanged
			// meng-import { supabase } langsung, bukan lewat useSupabase.
			supabase: {
				auth: { getUser: jest.fn(async () => ({ data: { user: { id: "user-1" } } })) },
				from: jest.fn(() => chain),
				channel: jest.fn(() => ({
					on: (
						_event: string,
						_filter: Record<string, unknown>,
						callback: (payload: unknown) => void,
					) => {
						(globalThis as any).__reportsRealtimeHandler = callback;
						return { subscribe: () => ({}) };
					},
					subscribe: () => ({}),
					unsubscribe: () => ({}),
				})),
				removeChannel: jest.fn(async () => {
					(globalThis as any).__reportsRemoveChannelCalled = true;
				}),
			},
	};
});

let mockCategories: Array<Record<string, unknown>> = [
	{
		id: "cat-makan",
		name: "makan",
		icon: "food",
		color: "#4A80F0",
		type: "expense",
		visual_locked_by_user: true,
	},
];

jest.mock("../src/services/categories", () => ({
	listCategories: jest.fn(async () => mockCategories),
}));

jest.mock("../src/components/ui", () => ({
	IconBubble: ({
		name,
		tone,
		size,
		color,
	}: {
		name: string;
		tone: string;
		size: number;
		color?: string;
	}) => {
		const { Text } = require("react-native");
		return <Text>{color ? `${name}-${tone}-${size}-${color}` : `${name}-${tone}-${size}`}</Text>;
	},
}));

jest.mock("../src/state/finance-context", () => ({
	useFinanceContext: () => ({
		activeContext: mockActiveContext,
		canCreate:
			mockActiveContext.type === "personal" ||
			mockActiveContext.role !== "viewer",
	}),
}));

jest.mock("../src/state/report-period", () => {
	const actual = jest.requireActual("../src/state/report-period");
	const activePeriod = actual.buildReportPeriod("month", new Date("2026-07-15T00:00:00.000Z"));
	const savedRule = {
		id: "rule-1",
		name: "Gajian 25",
		startDay: 25,
		endDay: 24,
		createdAt: "2026-06-06T00:00:00.000Z",
		updatedAt: "2026-06-06T00:00:00.000Z",
	};
	return {
		...actual,
		useReportPeriod: () => ({
			activePeriod,
			savedRules: [savedRule],
			setActivePeriod: jest.fn(),
			resetToCurrentMonth: jest.fn(),
			saveMonthlyCycleRule: jest.fn(),
			updateSavedRule: jest.fn(),
			deleteSavedRule: jest.fn(),
			selectSavedRule: jest.fn(),
		}),
	};
});

jest.mock("../src/hooks/useEntitlements", () => ({
	useEntitlements: () => ({
		data: { plan: "premium" },
		loading: false,
		refresh: jest.fn(),
	}),
}));

jest.mock("expo-router", () => ({
	useFocusEffect: (callback: () => void | (() => void)) => {
		const React = require("react");
		React.useEffect(() => callback(), [callback]);
	},
	useRouter: () => ({ push: jest.fn() }),
}));

jest.mock("react-native/Libraries/Share/Share", () => ({
	default: {
		share: jest.fn(() => Promise.resolve({ action: "sharedAction" })),
	},
	share: jest.fn(() => Promise.resolve({ action: "sharedAction" })),
}));

type StyleHostNode = {
	props: {
		style?:
			| StyleProp<ViewStyle>
			| ((state: {
					pressed: boolean;
					hovered: boolean;
					focused: boolean;
			  }) => StyleProp<ViewStyle>);
	};
};

function getFlattenedStyle(node: StyleHostNode): ViewStyle {
	const style =
		typeof node.props.style === "function"
			? node.props.style({ pressed: false, hovered: false, focused: false })
			: node.props.style;

	return StyleSheet.flatten(style) ?? {};
}

function renderReports() {
	return render(
		<SupabaseProvider>
			<I18nProvider>
				<ThemeProvider>
					<ReportsScreen />
				</ThemeProvider>
			</I18nProvider>
		</SupabaseProvider>,
	);
}

describe("ReportsScreen visual parity", () => {
	beforeAll(() => {
		jest.useFakeTimers({
			doNotFake: [
				"nextTick",
				"setImmediate",
				"clearImmediate",
				"setInterval",
				"clearInterval",
				"setTimeout",
				"clearTimeout",
				"queueMicrotask",
				"performance",
			],
		});
		jest.setSystemTime(new Date("2026-07-15T12:00:00.000Z"));
	});

	afterAll(() => {
		jest.useRealTimers();
	});

	beforeEach(() => {
		mockActiveContext = { type: "personal" };
		mockTransactions = defaultMockTransactions;
		mockCategories = [
			{
				id: "cat-makan",
				name: "makan",
				icon: "food",
				color: "#4A80F0",
				type: "expense",
				visual_locked_by_user: true,
			},
		];
		delete (globalThis as { __KASWISE_FEATURE_FLAGS__?: unknown })
			.__KASWISE_FEATURE_FLAGS__;
		jest.clearAllMocks();
	});
	it("premium uses the chosen period in its header without a redundant active-period card and retains saved-rule access", async () => {
		const premium = jest.spyOn(featureFlags, "simplePremiumExperience", "get").mockReturnValue(true);
		try {
			renderReports();
			await waitFor(() => expect(screen.getByTestId("reports-period-toggle")).toBeTruthy());
			expect(screen.queryByTestId("reports-active-period-card")).toBeNull();
			expect(screen.queryByTestId("reports-saved-rules-card")).toBeNull();
			fireEvent.press(screen.getByTestId("reports-period-toggle"));
			expect(screen.getByTestId("reports-manage-saved-rule-rule-1")).toBeTruthy();
			expect(screen.getByTestId("reports-saved-rule-rule-1")).toBeTruthy();
			fireEvent.press(screen.getByLabelText("Pilih periode 6 Bulan"));
			expect(screen.getByTestId("reports-month-badge").props.children.props.children).toBe("6 Bulan");
			expect(screen.queryByTestId("reports-active-period-card")).toBeNull();
			fireEvent.press(screen.getByTestId("reports-period-toggle"));
			expect(screen.queryByTestId("reports-period-options")).toBeNull();
		} finally {
			premium.mockRestore();
		}
	});

	it("exposes budget wallet management entry point in Reports without letting copy collide with the action", async () => {
		renderReports();

		await waitFor(() => expect(screen.getByText(/Dompet/i)).toBeTruthy());
		expect(screen.getByText("Kelola")).toBeTruthy();
		expect(screen.queryByText(/Amplop/i)).toBeNull();
		expect(screen.getByTestId("reports-entrance-summary")).toBeTruthy();
		expect(screen.getByTestId("reports-entrance-ai-insight")).toBeTruthy();
		expect(screen.getByTestId("reports-saved-rules-card")).toBeTruthy();
		expect(screen.getByTestId("reports-entrance-chart")).toBeTruthy();
		expect(screen.getByTestId("reports-entrance-recommendation")).toBeTruthy();
		expect(screen.getByTestId("reports-entrance-history")).toBeTruthy();

		const entryCopy = screen.getByTestId("reports-envelope-copy");
		const manageButton = screen.getByTestId("reports-envelope-manage");
		const copyStyle = getFlattenedStyle(entryCopy);
		const buttonStyle = getFlattenedStyle(manageButton);

		expect(copyStyle.flexShrink).toBe(1);
		expect(copyStyle.paddingRight).toBeGreaterThanOrEqual(8);
		expect(buttonStyle.flexShrink).toBe(0);
	});

	it("uses softened light-theme green accents instead of solid neon for non-primary controls", () => {
		const screen = renderReports();

		const monthBadge = screen.getByTestId("reports-month-badge");
		const monthBadgeStyle = getFlattenedStyle(monthBadge);
		expect(monthBadgeStyle.backgroundColor).not.toBe("#A3FF12");

		fireEvent.press(screen.getByText("1 Bulan"));
		const activePeriodText = screen.getByText("1 Bulan");
		expect(
			(getFlattenedStyle(activePeriodText) as { color?: string }).color,
		).not.toBe("#A3FF12");
	});

	it("polish ON: badge periode pindah ke baris sendiri (tidak terpotong)", () => {
		const flagsGlobal = globalThis as { __KASWISE_FEATURE_FLAGS__?: unknown };
		const original = flagsGlobal.__KASWISE_FEATURE_FLAGS__;
		const { Platform } = require("react-native");
		const originalPlatform = Object.getOwnPropertyDescriptor(Platform, "OS");
		flagsGlobal.__KASWISE_FEATURE_FLAGS__ = { simplePremiumExperience: true };
		Object.defineProperty(Platform, "OS", { configurable: true, value: "web" });
		try {
			const screen = renderReports();
			const badge = screen.getByTestId("reports-month-badge");
			const style = getFlattenedStyle(badge);
			// Baris sendiri: shrinkable + tidak melebar melewati hero.
			expect(style.alignSelf).toBe("flex-start");
			expect(style.maxWidth).toBe("100%");
		} finally {
			if (originalPlatform) Object.defineProperty(Platform, "OS", originalPlatform);
			flagsGlobal.__KASWISE_FEATURE_FLAGS__ = original;
		}
	});

	it("matches home hero light-theme treatment for reports summary accents", () => {
		const screen = renderReports();

		const summaryCard = screen.getByTestId("reports-summary-card");
		const incomeValue = screen.getByTestId("reports-summary-income-value");
		const expenseValue = screen.getByTestId("reports-summary-expense-value");
		const savingsValue = screen.getByTestId("reports-summary-savings-value");

		const summaryCardStyle = getFlattenedStyle(summaryCard);
		const incomeStyle = getFlattenedStyle(incomeValue) as { color?: string };
		const expenseStyle = getFlattenedStyle(expenseValue) as { color?: string };
		const savingsStyle = getFlattenedStyle(savingsValue) as { color?: string };

		expect(summaryCardStyle.backgroundColor).toBe("#FFFFFF");
		expect(summaryCardStyle.borderColor).toBe("rgba(6, 10, 28, 0.08)");
		expect(incomeStyle.color).toBe("#071B4F");
		expect(expenseStyle.color).toBe("#071B4F");
		expect(savingsStyle.color).toBe("#090D18");
	});

	it("uses the reference-led analytics hero and category bubble cluster", async () => {
		const screen = renderReports();

		expect(screen.getByTestId("reports-analytics-hero")).toBeTruthy();
		expect(await screen.findByTestId("reports-hero-bubbles")).toBeTruthy();
		const summaryStyle = getFlattenedStyle(screen.getByTestId("reports-summary-card"));
		expect(summaryStyle.marginTop).toBe(-36);
		expect(summaryStyle.borderRadius).toBe(28);
	});

	it("collapses the analytics hero when the selected period has no data", async () => {
		mockTransactions = [];
		const screen = renderReports();

		await waitFor(() => {
			const heroStyle = getFlattenedStyle(screen.getByTestId("reports-analytics-hero"));
			expect(heroStyle.minHeight).toBe(124);
		});
		const heroStyle = getFlattenedStyle(screen.getByTestId("reports-analytics-hero"));
		expect(heroStyle.paddingBottom).toBe(24);
	});

	it("queries all deployed transaction columns and normalizes legacy plus current fields for category visuals", async () => {
		renderReports();

		fireEvent.press(screen.getByText("Kategori"));
		await screen.findByTestId("reports-category-fill-food_beverage");

		const chain = (globalThis as any).__reportsQueryChain;
		expect(chain.select).toHaveBeenCalledWith("*");
		expect(chain.gte).not.toHaveBeenCalled();
		expect(chain.lte).not.toHaveBeenCalled();
		expect(screen.getByTestId("reports-category-fill-food_beverage")).toBeTruthy();
	});

	it("does not additionally filter household report transactions by current user", async () => {
		mockActiveContext = {
			type: "household",
			householdId: "hh-1",
			role: "admin",
		};
		renderReports();

		await waitFor(() => {
			const eqCalls = (globalThis as any).__reportsQueryChain.eq.mock.calls;
			expect(eqCalls).toContainEqual(["household_id", "hh-1"]);
			expect(eqCalls).not.toContainEqual(["user_id", "user-1"]);
		});
	});

	it("maps recorded category names to donut colors instead of falling back to a static neon palette", async () => {
		const screen = renderReports();

		fireEvent.press(screen.getByText("Kategori"));

		const foodFill = await screen.findByTestId("reports-category-fill-food_beverage");
		const shoppingFill = await screen.findByTestId(
			"reports-category-fill-personal_shopping",
		);
		const transportFill = await screen.findByTestId(
			"reports-category-fill-transport",
		);
		const customFill = await screen.findByTestId(
			"reports-category-fill-health",
		);
		const foodSegment = await screen.findByTestId(
			"reports-donut-segment-food_beverage",
		);
		const shoppingSegment = await screen.findByTestId(
			"reports-donut-segment-personal_shopping",
		);
		const transportSegment = await screen.findByTestId(
			"reports-donut-segment-transport",
		);
		const customSegment = await screen.findByTestId(
			"reports-donut-segment-health",
		);

		expect(getFlattenedStyle(foodFill).backgroundColor).toBe("#4A80F0");
		expect(getFlattenedStyle(shoppingFill).backgroundColor).toBe("#2F7FC1");
		expect(getFlattenedStyle(transportFill).backgroundColor).toBe("#0C4E91");
		expect(getFlattenedStyle(customFill).backgroundColor).toMatch(
			/^#[0-9A-F]{6}$/,
		);
		expect(getFlattenedStyle(customFill).backgroundColor).not.toBe("#A3FF12");
		expect(foodSegment.props.accessibilityLabel).toBeUndefined();
		expect(shoppingSegment.props.accessibilityLabel).toBeUndefined();
		expect(transportSegment.props.accessibilityLabel).toBeUndefined();
		expect(customSegment.props.accessibilityLabel).toBeUndefined();
		expect(getFlattenedStyle(foodFill).backgroundColor).not.toBe("#A3FF12");
	});

	it("renders grouped solid bars on one baseline with an accessible period-aware chart", () => {
		const screen = renderReports();
		const chart = screen.getByTestId("reports-line-chart-svg");
		expect(chart.props.accessibilityLabel).toMatch(/Ritme Kas:/);
		expect(screen.getByTestId("reports-pulse-chart")).toBeTruthy();
		expect(screen.getAllByTestId(/reports-line-guide-/)).toHaveLength(3);
		expect(screen.getAllByTestId(/reports-pulse-column-/).length).toBeGreaterThanOrEqual(4);
		expect(screen.getAllByTestId(/reports-pulse-bar-income-/).length).toBeGreaterThanOrEqual(4);
		expect(screen.getAllByTestId(/reports-pulse-bar-expense-/).length).toBeGreaterThanOrEqual(4);
		expect(screen.queryByTestId("reports-pulse-net-0")).toBeNull();
		expect(screen.queryByTestId("reports-line-path-income")).toBeNull();
		expect(screen.queryByTestId("reports-line-path-expense")).toBeNull();
		expect(screen.getByTestId("reports-pulse-plot-scroll").props.horizontal).toBe(true);
	});

	it("integrates scoped period net and independently selected month detail without relabeling the aggregate", async () => {
		const screen = renderReports();
		await waitFor(() => expect(screen.getByTestId("reports-pulse-net-amount")).toHaveTextContent("Rp -1,1 jt"));
		fireEvent.press(screen.getByText("6 Bulan"));
		await waitFor(() => expect(screen.getAllByTestId(/reports-pulse-column-/)).toHaveLength(6));
		fireEvent.press(screen.getByTestId("reports-pulse-column-5"));
		expect(screen.getByTestId("reports-pulse-detail")).toHaveTextContent(/Jul 2026/);
		expect(screen.getByTestId("reports-pulse-detail-income")).toHaveTextContent("Rp 125 rb");
		expect(screen.getByTestId("reports-pulse-detail-expense")).toHaveTextContent("Rp 1,2 jt");
		expect(screen.getByTestId("reports-pulse-detail-net")).toHaveTextContent("Rp -1,1 jt");
		expect(screen.getByTestId("reports-pulse-net-amount")).toHaveTextContent("Rp -1,1 jt");
		fireEvent.press(screen.getByTestId("reports-pulse-column-5"));
		expect(screen.queryByTestId("reports-pulse-detail")).toBeNull();
		fireEvent.press(screen.getByTestId("reports-pulse-column-5"));
		fireEvent.press(screen.getByText("3 Bulan"));
		expect(screen.queryByTestId("reports-pulse-detail")).toBeNull();
	});

	it("keeps all six empty months truthful and shows zero net with no fake balance insight", async () => {
		mockTransactions = [];
		const screen = renderReports();
		fireEvent.press(screen.getByText("6 Bulan"));
		await waitFor(() => expect(screen.getByTestId("reports-pulse-empty")).toBeTruthy());
		expect(screen.getByTestId("reports-pulse-net-amount")).toHaveTextContent("Rp 0");
		expect(screen.getByText("Belum ada aktivitas")).toBeTruthy();
		expect(screen.getAllByTestId(/reports-pulse-column-/)).toHaveLength(6);
		for (const bar of screen.getAllByTestId(/reports-pulse-bar-(income|expense)-/)) {
			expect(getFlattenedStyle(bar).height).toBe(0);
		}
	});

	it("updates the pulse bucket count immediately when selecting longer periods", () => {
		const screen = renderReports();

		fireEvent.press(screen.getByText("3 Bulan"));
		expect(screen.getAllByTestId(/reports-pulse-column-/)).toHaveLength(3);

		fireEvent.press(screen.getByText("6 Bulan"));
		expect(screen.getAllByTestId(/reports-pulse-column-/)).toHaveLength(6);

		fireEvent.press(screen.getByText("1 Tahun"));
		expect(screen.getAllByTestId(/reports-pulse-column-/)).toHaveLength(12);
	});

	it("opens a category transaction detail panel and closes it with the back button", async () => {
		const screen = renderReports();

		fireEvent.press(screen.getByText("Kategori"));
		fireEvent.press(await screen.findByTestId("reports-category-row-food_beverage"));

		expect(
			await screen.findByTestId("reports-category-detail-modal"),
		).toBeTruthy();
		expect(screen.getAllByText("Makan & Minum").length).toBeGreaterThan(0);
		expect(screen.getByText("Nasi padang")).toBeTruthy();
		expect(screen.getByText("RM Sederhana")).toBeTruthy();
		expect(screen.getAllByText("Rp 500.000").length).toBeGreaterThan(0);

		fireEvent.press(screen.getByTestId("reports-category-detail-back"));
		await waitFor(() =>
			expect(screen.queryByTestId("reports-category-detail-modal")).toBeNull(),
		);
	});

	it("merges household and personal care transactions into one reports category", async () => {
		mockTransactions = [
			...defaultMockTransactions,
			{
				nominal: 120000,
				type: "expense",
				kategori: "Household",
				tanggal: "2026-07-06",
				catatan: "Tisu & sabun",
				merchant: "Minimarket",
			},
			{
				nominal: 80000,
				type: "expense",
				kategori: "Personal Care",
				tanggal: "2026-07-07",
				catatan: "Skincare",
				merchant: "Guardian",
			},
		];

		const screen = renderReports();
		fireEvent.press(screen.getByText("Kategori"));

		await screen.findByTestId("reports-category-row-household_personal_care");
		expect(screen.getAllByText("Kebutuhan Rumah & Pribadi").length).toBeGreaterThan(0);

		fireEvent.press(screen.getByTestId("reports-category-row-household_personal_care"));
		expect(await screen.findByTestId("reports-category-detail-modal")).toBeTruthy();
		expect(screen.getByText("Tisu & sabun")).toBeTruthy();
		expect(screen.getByText("Skincare")).toBeTruthy();
	});

	it("flag categoryHierarchy ON: sub diagregasi ke induk dan modal menampilkan rincian sub + Umum", async () => {
		(globalThis as { __KASWISE_FEATURE_FLAGS__?: unknown }).__KASWISE_FEATURE_FLAGS__ =
			{ categoryHierarchy: true };
		mockCategories = [
			{
				id: "parent-food",
				name: "Makan & Minum",
				parent_id: null,
				icon: "food",
				type: "expense",
				visual_locked_by_user: true,
			},
			{
				id: "sub-kopi",
				name: "Kopi",
				parent_id: "parent-food",
				icon: "food",
				type: "expense",
				visual_locked_by_user: true,
			},
		];
		mockTransactions = [
			{
				amount: 300000,
				transaction_type: "expense",
				category: "Kopi",
				date: "2026-07-10",
				description: "Latte",
				merchant: "Kopi Kenangan",
			},
			{
				amount: 200000,
				transaction_type: "expense",
				category: "Makan & Minum",
				date: "2026-07-11",
				description: "Nasi padang",
				merchant: "RM Sederhana",
			},
		];

		renderReports();
		fireEvent.press(screen.getByText("Kategori"));

		const rootRow = await screen.findByTestId("reports-category-row-food_beverage");
		await waitFor(() => expect(rootRow).toHaveTextContent(/Rp 500\.000/));
		expect(rootRow).toHaveTextContent(/Makan & Minum/);
		expect(screen.queryByTestId("reports-category-row-kopi")).toBeNull();

		fireEvent.press(rootRow);
		await screen.findByTestId("reports-category-detail-modal");
		expect(screen.getByTestId("reports-category-sub-breakdown")).toBeTruthy();
		expect(screen.getByTestId("reports-category-sub-row-sub-kopi")).toHaveTextContent(
			/^KopiRp 300\.00060%$/,
		);
		expect(
			screen.getByTestId("reports-category-sub-amount-sub-kopi"),
		).toHaveTextContent(/Rp 300\.000/);
		expect(
			screen.getByTestId("reports-category-sub-percent-sub-kopi"),
		).toHaveTextContent(/^60%$/);
		expect(screen.getByTestId("reports-category-sub-row-general")).toHaveTextContent(/Umum \(tanpa sub\)/);
		expect(
			screen.getByTestId("reports-category-sub-amount-general"),
		).toHaveTextContent(/Rp 200\.000/);
		expect(
			screen.getByTestId("reports-category-sub-percent-general"),
		).toHaveTextContent(/^40%$/);
		expect(screen.getByTestId("reports-category-sub-general-list")).toHaveTextContent(/Nasi padang/);
	});

	it.each([false, true])("groups name-only history under the active category if present (%s), otherwise under the archived parent", async (active) => {
		(globalThis as { __KASWISE_FEATURE_FLAGS__?: unknown }).__KASWISE_FEATURE_FLAGS__ = { categoryHierarchy: true };
		mockCategories = [
			{ id: "old-parent", name: "Transportasi", type: "expense", is_archived: true },
			{ id: "old-child", name: "Olahraga", type: "expense", parent_id: "old-parent", is_archived: true },
			...(active ? [
				{ id: "active-parent", name: "Kesehatan", type: "expense" },
				{ id: "active-child", name: "Sport", type: "expense", parent_id: "active-parent" },
			] : []),
		];
		mockTransactions = [
			{ amount: 125000, transaction_type: "expense", category: "Olahraga", date: "2026-07-10", description: "Test item", merchant: "Test shop" },
		];
		renderReports();
		fireEvent.press(screen.getByText("Kategori"));
		const root = await screen.findByTestId(`reports-category-row-${active ? "health" : "transport"}`);
		expect(root).toHaveTextContent(/Rp 125\.000/);
		fireEvent.press(root);
		await screen.findByTestId("reports-category-detail-modal");
		expect(screen.getByTestId(`reports-category-sub-row-${active ? "active-child" : "old-child"}`))
			.toHaveTextContent(/Rp 125\.000/);
	});

	it("flag categoryHierarchy OFF: sub tetap kategori terpisah dan modal tanpa rincian sub", async () => {
		(globalThis as { __KASWISE_FEATURE_FLAGS__?: unknown }).__KASWISE_FEATURE_FLAGS__ = {};
		mockCategories = [
			{
				id: "parent-food",
				name: "Makan & Minum",
				parent_id: null,
				icon: "food",
				type: "expense",
				visual_locked_by_user: true,
			},
			{
				id: "sub-kopi",
				name: "Kopi",
				parent_id: "parent-food",
				icon: "food",
				type: "expense",
				visual_locked_by_user: true,
			},
		];
		mockTransactions = [
			{
				amount: 300000,
				transaction_type: "expense",
				category: "Kopi",
				date: "2026-07-10",
				description: "Latte",
				merchant: "Kopi Kenangan",
			},
			{
				amount: 200000,
				transaction_type: "expense",
				category: "Makan & Minum",
				date: "2026-07-11",
				description: "Nasi padang",
				merchant: "RM Sederhana",
			},
		];

		renderReports();
		fireEvent.press(screen.getByText("Kategori"));

		const parentRow = await screen.findByTestId("reports-category-row-food_beverage");
		expect(parentRow).toHaveTextContent(/Rp 200\.000/);
		const subRow = await screen.findByTestId("reports-category-row-sub-kopi");
		expect(subRow).toHaveTextContent(/Rp 300\.000/);

		fireEvent.press(subRow);
		const detail = await screen.findByTestId("reports-category-detail-modal");
		expect(detail).toHaveTextContent(/Latte/);
		expect(detail).not.toHaveTextContent(/Nasi padang/);
		expect(screen.queryByTestId("reports-category-sub-breakdown")).toBeNull();
		expect(screen.queryByTestId("reports-category-sub-general-list")).toBeNull();
	});


	it("renders solid editorial pie segments in the reference blue family", async () => {
		const screen = renderReports();

		fireEvent.press(screen.getByText("Kategori"));

		const foodSegment = await screen.findByTestId(
			"reports-donut-segment-food_beverage",
		);

		expect(foodSegment.props.fill).toBeTruthy();
		expect(foodSegment.props.stroke).toBeTruthy();
		expect(foodSegment.props.strokeWidth).toBe(3);
		expect(typeof foodSegment.props.d).toBe("string");
		expect(foodSegment.props.d).toMatch(/^M /);
		expect(foodSegment.props.accessibilityLabel).toBeUndefined();
	});

	it("uses precise amount-based pie proportions instead of rounded display percentages", async () => {
		const screen = renderReports();

		fireEvent.press(screen.getByText("Kategori"));

		const foodSegment = await screen.findByTestId(
			"reports-donut-segment-food_beverage",
		);
		const shoppingSegment = await screen.findByTestId(
			"reports-donut-segment-personal_shopping",
		);
		const transportSegment = await screen.findByTestId(
			"reports-donut-segment-transport",
		);
		const healthSegment = await screen.findByTestId(
			"reports-donut-segment-health",
		);

		const paths = [foodSegment, shoppingSegment, transportSegment, healthSegment].map(
			(segment: { props: { d: string } }) => segment.props.d,
		);
		expect(new Set(paths).size).toBe(4);
		expect(paths.every((p) => /^M \d+\.?\d* \d+\.?\d* L /.test(p))).toBe(true);
	});

	it("uses a different pie color for every rendered expense category", async () => {
		const screen = renderReports();

		fireEvent.press(screen.getByText("Kategori"));

		const segments = await Promise.all([
			screen.findByTestId("reports-donut-segment-food_beverage"),
			screen.findByTestId("reports-donut-segment-personal_shopping"),
			screen.findByTestId("reports-donut-segment-transport"),
			screen.findByTestId("reports-donut-segment-health"),
		]);
		const colors = segments.map(
			(segment: { props: { fill: string } }) => segment.props.fill,
		);

		expect(new Set(colors).size).toBe(colors.length);
	});

	it("renders bubble analytics for each expense category", async () => {
		const screen = renderReports();

		fireEvent.press(screen.getByText("Kategori"));

		const bubbles = await Promise.all([
			screen.findByTestId("reports-bubble-food_beverage"),
			screen.findByTestId("reports-bubble-personal_shopping"),
			screen.findByTestId("reports-bubble-transport"),
			screen.findByTestId("reports-bubble-health"),
		]);

		expect(screen.getByTestId("reports-bubble-row")).toBeTruthy();
		for (const bubble of bubbles) {
			const style = getFlattenedStyle(bubble);
			expect(Number(style.width)).toBeGreaterThanOrEqual(52);
			expect(style.borderRadius).toBe(Number(style.width) / 2);
		}
		expect(screen.getAllByText("42%").length).toBeGreaterThan(0);
	});

	it("keeps the pie chart perfectly centered and square for a precise circle", async () => {
		const screen = renderReports();

		fireEvent.press(screen.getByText("Kategori"));

		const donutSvg = await screen.findByTestId("reports-donut-svg");
		const foodSegment = await screen.findByTestId("reports-donut-segment-food_beverage");

		expect(Number(donutSvg.props.width)).toBe(Number(donutSvg.props.height));
		expect(donutSvg.props.accessibilityRole).toBe("image");
		expect(donutSvg.props.accessibilityLabel).toBe(
			"Komposisi pengeluaran berdasarkan kategori",
		);
		expect(typeof foodSegment.props.d).toBe("string");
		expect(foodSegment.props.d).toMatch(/^M 100 100 /);
	});

	it("gives every reported sub-44 control a real 44x44 touch box", async () => {
		const screen = renderReports();

		await waitFor(() => expect(screen.getByText(/Dompet/i)).toBeTruthy());

		const labels = [
			"Bagikan laporan",
			"Tampilkan ringkasan laporan",
			"Tampilkan kategori laporan",
			"Tampilkan perbandingan laporan",
			"Pilih periode 1 Bulan",
			"Pilih periode 3 Bulan",
			"Pilih periode 6 Bulan",
			"Pilih periode 1 Tahun",
			"Pilih periode Kustom",
		];

		for (const label of labels) {
			const control = getFlattenedStyle(screen.getByLabelText(label));
			expect(Number(control.minHeight)).toBeGreaterThanOrEqual(44);
			expect(Number(control.minWidth)).toBeGreaterThanOrEqual(44);
		}
	});

	it("lets custom period choose exact start and end dates for client-side report filtering", async () => {
		const screen = renderReports();

		fireEvent.press(screen.getByText("Kustom"));
		expect(screen.getByTestId("reports-start-date-wheel-picker")).toBeTruthy();
		expect(screen.getByTestId("reports-end-date-wheel-picker")).toBeTruthy();
		fireEvent.press(screen.UNSAFE_getByProps({ testID: "reports-start-date-wheel-picker-date-item-15" }));
		fireEvent.press(screen.UNSAFE_getByProps({ testID: "reports-end-date-wheel-picker-date-item-20" }));

		await waitFor(() => {
			expect((globalThis as any).__reportsQueryChain.then).toHaveBeenCalled();
			expect((globalThis as any).__reportsGteMock).not.toHaveBeenCalled();
			expect((globalThis as any).__reportsLteMock).not.toHaveBeenCalled();
		});
	});

	it("refetch saat transaksi tersimpan (event bus lokal) tanpa pindah tab", async () => {
		const screen = renderReports();
		await waitFor(() => expect(screen.getByTestId("reports-analytics-hero")).toBeTruthy());

		const callsBefore = jest.fn.length; // placeholder agar lint senang
		void callsBefore;
		const fromCallsBefore = (globalThis as any).__reportsQueryChain.then.mock.calls.length;

		// Simpan transaksi (mode AI/teks/struk/manual/edit/hapus) → bus memicu.
		notifyTransactionsChanged();

		// Debounce hook 400 ms; loader berjalan via refreshTick yang sudah ada.
		await waitFor(
			() => {
				expect(
					(globalThis as any).__reportsQueryChain.then.mock.calls.length,
				).toBeGreaterThan(fromCallsBefore);
			},
			{ timeout: 2000 },
		);
	});

	it("refetch saat event realtime postgres_changes dari device lain masuk", async () => {
		const screen = renderReports();
		await waitFor(() => expect(screen.getByTestId("reports-analytics-hero")).toBeTruthy());

		const fromCallsBefore = (globalThis as any).__reportsQueryChain.then.mock.calls.length;
		const handler = (globalThis as any).__reportsRealtimeHandler;
		expect(handler).toBeTruthy();

		handler({ new: { id: "tx-realtime", household_id: null }, old: {} });

		await waitFor(
			() => {
				expect(
					(globalThis as any).__reportsQueryChain.then.mock.calls.length,
				).toBeGreaterThan(fromCallsBefore);
			},
			{ timeout: 2000 },
		);
	});

	it("unmount: unsubscribe realtime channel + bus (tidak ada listener bocor)", async () => {
		const busUnsubscribe = jest.fn();
		const spy = jest
			.spyOn(require("../src/services/wallet-events"), "subscribeTransactionsChanges")
			.mockImplementation(() => busUnsubscribe);

		const screen = renderReports();
		await waitFor(() => expect(screen.getByTestId("reports-analytics-hero")).toBeTruthy());

	screen.unmount();
		// removeChannel realtime dipanggil saat unmount (tidak ada listener bocor).
		expect((globalThis as any).__reportsRemoveChannelCalled).toBe(true);
		spy.mockRestore();

		// Emit setelah unmount tidak boleh crash.
		expect(() => notifyTransactionsChanged()).not.toThrow();
		subscribeTransactionsChanges(() => {})();
	});
});
