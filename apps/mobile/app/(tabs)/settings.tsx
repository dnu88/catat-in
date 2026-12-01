import { router } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Animated, Image, Linking, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { PageEntrance, StaggeredStack } from "../../src/components/motion";
import { AccountDeletionSection } from "../../src/components/settings/AccountDeletionSection";
import { FinanceContextSwitcher } from "../../src/components/FinanceContextSwitcher";
import { SettingsNavigationRow } from "../../src/components/settings/SettingsNavigationRow";
import { SettingsSection } from "../../src/components/settings/SettingsSection";
import { SettingsLanguageRow } from "../../src/components/settings/SettingsLanguageRow";
import { LegalSupportSection } from "../../src/components/settings/LegalSupportSection";
import * as ImagePicker from "expo-image-picker";
import { LinearGradient } from "expo-linear-gradient";
import Svg, { Circle, Path, Rect } from "react-native-svg";

import { useSupabase } from "../../src/lib/supabase";
import type { KaswiseIconName } from "../../src/components/icons/kaswise-icons";
import { KaswiseIcon } from "../../src/components/icons/kaswise-icons";


import { useTheme } from "../../src/theme/theme-context";
import { financeEditorial as fe } from "../../src/theme/finance-editorial";
import { isPwaPolish, pwaHeroCaption } from "../../src/theme/pwa-polish";
import { CLAY_AVATARS, ClayAvatarImage, type ClayAvatarPreset } from "../../src/components/profile/ProfileAvatar";
import { ProfileMonogram } from "../../src/components/profile/ProfileMonogram";
import { useI18n } from "../../src/i18n/i18n-context";
import { useEntitlements } from "../../src/hooks/useEntitlements";
import { featureFlags } from "../../src/config/features";
import { resolveExperienceTextStyle } from "../../src/theme/experience-tokens";
import { planStatusLabel } from "../../src/utils/plan-labels";
import { getStoreReleaseConfig } from "../../src/config/store-release";
import { getLatestAccountDeletionRequest, submitAccountDeletionRequest, type AccountDeletionRequestItem } from "../../src/services/account-deletion";
import { useNotificationSettings } from "../../src/components/settings/useNotificationSettings";

/**
 * T25 (simple premium) — reusable settings rows.
 *
 * These rows used to be inlined inside the "Finance" group, which made the
 * planned "Pencatatan" / "Data" groups impossible to build without duplicating
 * JSX. Extracted once here so the simple layout and the premium grouping render
 * exactly the same rows (same testIDs, same behaviour, one source of truth).
 */
/**
 * Baris "Kelola kategori" hanya muncul kalau hierarki dua tingkat aktif untuk
 * akun ini (flag global atau allowlist per user).
 */
function SettingsCategoriesRow({ language }: { language: string }) {
	const [enabled, setEnabled] = useState(featureFlags.categoryHierarchy);
	useEffect(() => {
		if (!featureFlags.hasCategoryHierarchyUsers()) return;
		let alive = true;
		void (async () => {
			const { getCurrentUserId } = await import("../../src/services/currentUser");
			const userId = await getCurrentUserId();
			if (alive) setEnabled(featureFlags.isCategoryHierarchyUser(userId));
		})();
		return () => {
			alive = false;
		};
	}, []);
	if (!enabled) return null;
	return (
		<SettingsNavigationRow testID="settings-categories-manage" icon="tag"
			title={language === "id" ? "Kelola kategori" : "Manage categories"}
			description={language === "id" ? "Buat sub-kategori, ganti nama, arsipkan, atau gabungkan." : "Add sub-categories, rename, archive, or merge."}
			onPress={() => router.push("/categories-manage")}
			premium={featureFlags.simplePremiumExperience} />
	);
}

function SettingsRecordingRows({ language }: { language: string }) {
	return (
		<>
			<SettingsNavigationRow testID="settings-wallets" icon="wallets"
				title={language === "id" ? "Dompet & akun" : "Wallets & accounts"}
				onPress={() => router.push("/(tabs)/wallets")}
							premium={featureFlags.simplePremiumExperience} />
			<SettingsNavigationRow testID="settings-budgets" icon="budgets"
				title={language === "id" ? "Anggaran kategori" : "Category budgets"}
				description={language === "id" ? "Atur batas pengeluaran per kategori." : "Set expense budgets by category."}
				onPress={() => router.push("/(tabs)/budgets")}
							premium={featureFlags.simplePremiumExperience} />
			<SettingsCategoriesRow language={language} />
			<SettingsNavigationRow testID="settings-bills" icon="bills"
				title={language === "id" ? "Tagihan & pengingat" : "Bills & reminders"}
				onPress={() => router.push("/(tabs)/bills")}
							premium={featureFlags.simplePremiumExperience} />
		</>
	);
}

function SettingsDataRows({ language }: { language: string }) {
	// A feature that is OFF must never be promoted as active.
	if (!featureFlags.importStatement) return null;
	return (
		<View testID="settings-import-statement">
			<SettingsNavigationRow testID="settings-import-statement-link" icon="upload"
				title={language === "id" ? "Import rekening koran" : "Bank statement import"}
				onPress={() => router.push("/(tabs)/imports")}
							premium={featureFlags.simplePremiumExperience} />
		</View>
	);
}

/**
 * T27 follow-up (reviewer finding #2): the premium grouping initially dropped
 * the notification-inbox row that the simpleNavigation layout renders, silently
 * removing a way into `/notifications`. Extracted once so both layouts render
 * exactly the same row (same testID, same target, same ID/EN copy).
 */
function SettingsNotificationInboxRow({ language }: { language: string }) {
	return (
		<SettingsNavigationRow testID="settings-notification-inbox" icon="notification"
			title={language === "id" ? "Kotak masuk notifikasi" : "Notification inbox"}
			description={language === "id" ? "Lihat notifikasi yang sudah diterima." : "View notifications you have received."}
			onPress={() => router.push("/notifications")}
							premium={featureFlags.simplePremiumExperience} />
	);
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

const EXPENSE_CATEGORY_CONFIG = {
	Makanan: {
		min: 20_000,
		max: 150_000,
		merchants: [
			"RM Sederhana",
			"Warteg Bu Tini",
			"KFC",
			"McDonald's",
			"GoFood",
			"GrabFood",
		],
	},
	Transportasi: {
		min: 10_000,
		max: 100_000,
		merchants: ["Grab", "Gojek", "Pertamina", "TransJakarta"],
	},
	Belanja: {
		min: 50_000,
		max: 500_000,
		merchants: ["Tokopedia", "Shopee", "Indomaret", "Alfamart", "ACE Hardware"],
	},
	Tagihan: {
		min: 100_000,
		max: 2_000_000,
		merchants: ["PLN", "PDAM", "IndiHome", "Telkomsel", "XL Axiata"],
	},
	Hiburan: {
		min: 30_000,
		max: 300_000,
		merchants: ["Cinema XXI", "Netflix", "Spotify", "Timezone", "Steam"],
	},
	Kesehatan: {
		min: 50_000,
		max: 500_000,
		merchants: ["Kimia Farma", "Halodoc", "Guardian", "RS Hermina"],
	},
	Pendidikan: {
		min: 100_000,
		max: 1_000_000,
		merchants: ["Gramedia", "Ruangguru", "Coursera", "Udemy"],
	},
} as const;

const INCOME_SOURCES = ["Gaji", "Freelance", "Bonus"] as const;
const BUDGET_LIMITS = {
	Makanan: 3_000_000,
	Transportasi: 1_500_000,
	Belanja: 2_000_000,
	Tagihan: 2_500_000,
	Hiburan: 1_000_000,
} as const;

type SeedResultState = {
	type: "success" | "error";
	message: string;
};

type WalletRow = {
	id: string;
	name: string;
	type: string;
};

type HouseholdRow = {
	id: string;
	name?: string | null;
};

type HouseholdMembershipRow = {
	household_id: string;
	households: HouseholdRow | HouseholdRow[] | null;
};

type TransactionInsert = {
	user_id: string;
	wallet_id: string;
	type: "income" | "expense";
	nominal: number;
	kategori: string;
	tanggal: string;
	catatan: string;
	merchant: string | null;
	input_type: "manual";
	status: "done";
	created_by: string;
	household_id: string | null;
};

type BudgetInsert = {
	user_id: string;
	category: string;
	limit_amount: number;
	period: "monthly";
	period_start: string;
	notify_at_percent: number;
	is_active: boolean;
	created_by: string;
	household_id: string | null;
};


type AvatarGroup = "all" | "men" | "women" | "other";
type ProfileVisualMode = "photo" | "avatar" | "none";

type ProfileAvatarPreset = {
	id: string;
	group: Exclude<AvatarGroup, "all">;
	label: string;
	background: "primary" | "navy" | "success" | "warning" | "danger" | "info";
	hair: "short" | "wave" | "hijab" | "bun" | "cap";
	accessory?: "glasses" | "tie" | "earring";
};

const PROFILE_AVATARS: ProfileAvatarPreset[] = [
	{ id: "rafi-casual", group: "men", label: "Rafi casual", background: "primary", hair: "short" },
	{ id: "arya-glasses", group: "men", label: "Arya berkacamata", background: "navy", hair: "wave", accessory: "glasses" },
	{ id: "dimas-pro", group: "men", label: "Dimas profesional", background: "info", hair: "short", accessory: "tie" },
	{ id: "dania-casual", group: "women", label: "Dania casual", background: "success", hair: "wave", accessory: "earring" },
	{ id: "sari-hijab", group: "women", label: "Sari berhijab", background: "warning", hair: "hijab" },
	{ id: "maya-pro", group: "women", label: "Maya profesional", background: "danger", hair: "bun", accessory: "glasses" },
	{ id: "nara-clean", group: "other", label: "Nara clean", background: "primary", hair: "cap" },
	{ id: "bima-playful", group: "other", label: "Bima playful", background: "info", hair: "wave" },
	{ id: "raya-modern", group: "other", label: "Raya modern", background: "navy", hair: "short", accessory: "glasses" },
];

const AVATAR_FILTERS: Array<{ key: AvatarGroup; labelId: string; labelEn: string }> = [
	{ key: "all", labelId: "Semua", labelEn: "All" },
	{ key: "men", labelId: "Pria", labelEn: "Men" },
	{ key: "women", labelId: "Wanita", labelEn: "Women" },
	{ key: "other", labelId: "Lainnya", labelEn: "Other" },
];

const PROFILE_MESSAGE_AUTO_HIDE_MS = 3000;

function colorWithAlpha(color: string, alpha: string) {
	return /^#[0-9a-f]{6}$/i.test(color) ? `${color}${alpha}` : color;
}

function readProfileVisualMetadata(metadata: Record<string, unknown>) {
	const avatarUrl = typeof metadata.avatar_url === "string" ? metadata.avatar_url : "";
	const providerPicture = typeof metadata.picture === "string" ? metadata.picture : "";
	const avatarKey = typeof metadata.avatar_key === "string" ? metadata.avatar_key : "";
	const avatarPath = typeof metadata.avatar_path === "string" ? metadata.avatar_path : "";
	const visualMode =
		metadata.profile_visual_mode === "photo" ||
		metadata.profile_visual_mode === "avatar" ||
		metadata.profile_visual_mode === "none"
			? metadata.profile_visual_mode
			: "";

	if (visualMode === "avatar" || (!visualMode && avatarKey)) {
		return { photoUrl: "", avatarKey, avatarPath };
	}

	if (visualMode === "none") {
		return { photoUrl: "", avatarKey: "", avatarPath: "" };
	}

	return {
		photoUrl: avatarUrl || (!visualMode ? providerPicture : ""),
		avatarKey,
		avatarPath,
	};
}

function getFileExtension(uri: string, mimeType?: string | null) {
	if (mimeType?.includes("png")) return "png";
	if (mimeType?.includes("webp")) return "webp";
	const match = uri.match(/\.([a-z0-9]+)(?:\?|#|$)/i);
	return match?.[1]?.toLowerCase() || "jpg";
}

function seededRandom(seed: number) {
	const raw = Math.sin(seed) * 10000;
	return raw - Math.floor(raw);
}

function randomInt(seed: number, min: number, max: number) {
	return Math.floor(seededRandom(seed) * (max - min + 1)) + min;
}

function chooseOne<T>(items: readonly T[], seed: number) {
	return items[Math.floor(seededRandom(seed) * items.length)];
}

function clampDay(year: number, monthIndex: number, day: number) {
	return Math.min(day, new Date(year, monthIndex + 1, 0).getDate());
}

function formatDate(date: Date) {
	return date.toISOString().slice(0, 10);
}

function createSampleTransactions({
	userId,
	walletId,
	householdId,
	seedOffset,
}: {
	userId: string;
	walletId: string;
	householdId: string | null;
	seedOffset: number;
}): TransactionInsert[] {
	const now = new Date();
	const transactions: TransactionInsert[] = [];
	const expenseCategories = Object.keys(EXPENSE_CATEGORY_CONFIG) as Array<
		keyof typeof EXPENSE_CATEGORY_CONFIG
	>;

	for (let monthOffset = 0; monthOffset < 12; monthOffset += 1) {
		const baseDate = new Date(
			now.getFullYear(),
			now.getMonth() - monthOffset,
			1,
		);
		const year = baseDate.getFullYear();
		const monthIndex = baseDate.getMonth();
		const baseSeed = seedOffset + monthOffset * 97;

		const salaryDate = new Date(
			year,
			monthIndex,
			clampDay(year, monthIndex, randomInt(baseSeed + 1, 1, 3)),
		);
		transactions.push({
			user_id: userId,
			wallet_id: walletId,
			type: "income",
			nominal: randomInt(baseSeed + 2, 8_000_000, 15_000_000),
			kategori: "Gaji",
			tanggal: formatDate(salaryDate),
			catatan: "Penerimaan gaji bulanan",
			merchant: "Perusahaan",
			input_type: "manual",
			status: "done",
			created_by: userId,
			household_id: householdId,
		});

		const freelanceCount = seededRandom(baseSeed + 3) > 0.45 ? 1 : 0;
		for (let incomeIndex = 0; incomeIndex < freelanceCount; incomeIndex += 1) {
			const incomeDate = new Date(
				year,
				monthIndex,
				clampDay(
					year,
					monthIndex,
					randomInt(baseSeed + 10 + incomeIndex, 8, 24),
				),
			);
			transactions.push({
				user_id: userId,
				wallet_id: walletId,
				type: "income",
				nominal: randomInt(baseSeed + 11 + incomeIndex, 1_000_000, 5_000_000),
				kategori: "Freelance",
				tanggal: formatDate(incomeDate),
				catatan: "Pembayaran proyek freelance",
				merchant: "Klien Freelance",
				input_type: "manual",
				status: "done",
				created_by: userId,
				household_id: householdId,
			});
		}

		if (monthOffset % 3 === 0) {
			const bonusDate = new Date(
				year,
				monthIndex,
				clampDay(year, monthIndex, randomInt(baseSeed + 20, 20, 28)),
			);
			transactions.push({
				user_id: userId,
				wallet_id: walletId,
				type: "income",
				nominal: randomInt(baseSeed + 21, 2_000_000, 10_000_000),
				kategori: "Bonus",
				tanggal: formatDate(bonusDate),
				catatan: "Bonus kinerja kuartalan",
				merchant: "Perusahaan",
				input_type: "manual",
				status: "done",
				created_by: userId,
				household_id: householdId,
			});
		}

		for (let expenseIndex = 0; expenseIndex < 20; expenseIndex += 1) {
			const category = chooseOne(
				expenseCategories,
				baseSeed + 30 + expenseIndex,
			);
			const config = EXPENSE_CATEGORY_CONFIG[category];
			const merchant = chooseOne(
				config.merchants,
				baseSeed + 60 + expenseIndex,
			);
			const day = randomInt(baseSeed + 90 + expenseIndex, 1, 28);
			const transactionDate = new Date(
				year,
				monthIndex,
				clampDay(year, monthIndex, day),
			);
			transactions.push({
				user_id: userId,
				wallet_id: walletId,
				type: "expense",
				nominal: randomInt(
					baseSeed + 120 + expenseIndex,
					config.min,
					config.max,
				),
				kategori: category,
				tanggal: formatDate(transactionDate),
				catatan: `Pengeluaran ${category.toLowerCase()} rutin`,
				merchant,
				input_type: "manual",
				status: "done",
				created_by: userId,
				household_id: householdId,
			});
		}
	}

	return transactions.sort((left, right) =>
		left.tanggal.localeCompare(right.tanggal),
	);
}

function createBudgets({
	userId,
	householdId,
	periodStart,
}: {
	userId: string;
	householdId: string | null;
	periodStart: string;
}): BudgetInsert[] {
	return Object.entries(BUDGET_LIMITS).map(([category, limitAmount]) => ({
		user_id: userId,
		category,
		limit_amount: limitAmount,
		period: "monthly",
		period_start: periodStart,
		notify_at_percent: 80,
		is_active: true,
		created_by: userId,
		household_id: householdId,
	}));
}


export default function SettingsScreen() {
	const { supabase } = useSupabase();
	const { theme } = useTheme();
	const { language, setLanguage } = useI18n();
	// B1 (visual foundation): resolve the presentation flag first so flag OFF
	// keeps every value identical to the pre-B1 baseline.
	const premium = featureFlags.simplePremiumExperience;
	const polish = isPwaPolish();
	const styles = useMemo(() => createStyles(theme, premium, polish), [theme, premium, polish]);
	const storeReleaseConfig = useMemo(() => getStoreReleaseConfig(), []);
	const allowNativePremiumPurchase = storeReleaseConfig.allowNativePremiumPurchase;
	const { data: entitlements, loading: entitlementsLoading } = useEntitlements();
	const notifications = useNotificationSettings(supabase);
	const notifPrefs = notifications.prefs;
	const notifPrefsLoading = notifications.loading;
	const dailyReminder = notifPrefs?.daily_reminder_enabled ?? false;
	const billReminder = notifPrefs?.bill_reminder_enabled ?? false;
	const budgetAlert = notifPrefs?.budget_alert_enabled ?? false;
	const [profileLoading, setProfileLoading] = useState(true);
	const [profileName, setProfileName] = useState("");
	const [profileEmail, setProfileEmail] = useState("");
	const [profilePhotoUrl, setProfilePhotoUrl] = useState("");
	const [profileAvatarKey, setProfileAvatarKey] = useState("");
	const [profileAvatarPath, setProfileAvatarPath] = useState("");
	const [profileSheetVisible, setProfileSheetVisible] = useState(false);
	const [avatarFilter, setAvatarFilter] = useState<AvatarGroup>("all");
	const [draftPhotoUri, setDraftPhotoUri] = useState<string | null>(null);
	const [draftAvatarKey, setDraftAvatarKey] = useState<string | null>(null);
	// Tombol Acak (Opsi stok tak terbatas, disetujui Danu): seed acak ditaruh
	// langsung ke draftAvatarKey — pratinjau dirender dari seed itu dan nilai
	// yang tersimpan tetap string seed deterministik (format metadata sama).
	const handleRandomAvatar = () => {
		const seed = `acak-${Math.random().toString(36).slice(2, 8)}`;
		setDraftAvatarKey(seed);
		setDraftVisualMode("avatar");
		setDraftPhotoUri(null);
	};
	const [draftVisualMode, setDraftVisualMode] = useState<ProfileVisualMode>("none");
	const [profileSaving, setProfileSaving] = useState(false);
	const [profileMessage, setProfileMessage] = useState<SeedResultState | null>(null);
	const [passwordExpanded, setPasswordExpanded] = useState(false);
	const [newPassword, setNewPassword] = useState("");
	const [confirmPassword, setConfirmPassword] = useState("");
	const [passwordSaving, setPasswordSaving] = useState(false);
	const [passwordMessage, setPasswordMessage] = useState<SeedResultState | null>(null);
	const [accountDeletionExpanded, setAccountDeletionExpanded] = useState(false);
	const [accountDeletionReason, setAccountDeletionReason] = useState("");
	const [accountDeletionDetails, setAccountDeletionDetails] = useState("");
	const [accountDeletionLoading, setAccountDeletionLoading] = useState(false);
	const [accountDeletionStatusLoading, setAccountDeletionStatusLoading] = useState(false);
	const [accountDeletionRequest, setAccountDeletionRequest] = useState<AccountDeletionRequestItem | null>(null);
	const [accountDeletionMessage, setAccountDeletionMessage] = useState<SeedResultState | null>(null);
	const [seedLoading, setSeedLoading] = useState(false);
	const [seedResult, setSeedResult] = useState<SeedResultState | null>(null);
	const [refreshing, setRefreshing] = useState(false);
	const [logoutLoading, setLogoutLoading] = useState(false);
	const logoutScale = useRef(new Animated.Value(1)).current;
	const profileMessageTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const clearProfileMessageTimer = () => {
		if (profileMessageTimerRef.current) {
			clearTimeout(profileMessageTimerRef.current);
			profileMessageTimerRef.current = null;
		}
	};

	const showTemporaryProfileSuccess = (message: string) => {
		clearProfileMessageTimer();
		setProfileMessage({ type: "success", message });
		profileMessageTimerRef.current = setTimeout(() => {
			setProfileMessage((current) =>
				current?.type === "success" && current.message === message ? null : current,
			);
			profileMessageTimerRef.current = null;
		}, PROFILE_MESSAGE_AUTO_HIDE_MS);
	};

	useEffect(() => () => {
		clearProfileMessageTimer();
	}, []);

	useEffect(() => {
		let active = true;
		const loadProfile = async () => {
			const {
				data: { user },
			} = await supabase.auth.getUser();
			if (!active) return;
			const email = user?.email ?? "";
			const metadata = (user?.user_metadata ?? {}) as Record<string, unknown>;
			const name =
				(typeof metadata.full_name === "string" && metadata.full_name) ||
				(typeof metadata.name === "string" && metadata.name) ||
				"";
			const visual = readProfileVisualMetadata(metadata);
			setProfileEmail(email);
			setProfileName(name);
			setProfilePhotoUrl(visual.photoUrl);
			setProfileAvatarKey(visual.avatarKey);
			setProfileAvatarPath(visual.avatarPath);
			setProfileLoading(false);
		};
		loadProfile();
		return () => {
			active = false;
		};
	}, [supabase]);


	useEffect(() => {
		let active = true;
		const loadAccountDeletionStatus = async () => {
			try {
				setAccountDeletionStatusLoading(true);
				const response = await getLatestAccountDeletionRequest(supabase);
				if (active) {
					setAccountDeletionRequest(response.request);
				}
			} catch {
				if (active) {
					setAccountDeletionRequest(null);
				}
			} finally {
				if (active) {
					setAccountDeletionStatusLoading(false);
				}
			}
		};

		loadAccountDeletionStatus();
		return () => {
			active = false;
		};
	}, [supabase]);

	const placeholderName = language === "id" ? "Memuat..." : "Loading...";
	const fallbackName = profileEmail
		? profileEmail.split("@")[0]
		: language === "id"
			? "Pengguna"
			: "User";
	const displayName = profileLoading
		? placeholderName
		: profileName || fallbackName;
	const displayEmail = profileLoading ? "" : profileEmail;
	const avatarInitials = profileLoading
		? ""
		: (profileName || fallbackName)
				.trim()
				.split(/\s+/)
				.filter(Boolean)
				.slice(0, 2)
				.map((part) => part.charAt(0).toUpperCase())
				.join("") || "?";
	const selectedClayAvatar = polish
		? CLAY_AVATARS.find((avatar) => avatar.id === profileAvatarKey)
		: undefined;
	const draftSelectedClayAvatar = polish
		? CLAY_AVATARS.find((avatar) => avatar.id === draftAvatarKey)
		: undefined;
	const selectedAvatar = polish
		? undefined
		: PROFILE_AVATARS.find((avatar) => avatar.id === profileAvatarKey);
	const draftSelectedAvatar = polish
		? undefined
		: PROFILE_AVATARS.find((avatar) => avatar.id === draftAvatarKey);
	const filteredAvatars = polish
		? CLAY_AVATARS
		: PROFILE_AVATARS.filter(
				(avatar) => avatarFilter === "all" || avatar.group === avatarFilter,
		  );

	const toggleDailyReminder = () => { void notifications.toggle("daily_reminder_enabled"); };
	const toggleBillReminder = () => { void notifications.toggle("bill_reminder_enabled"); };
	const toggleBudgetAlert = () => { void notifications.toggle("budget_alert_enabled"); };
	const toggleNotifEnabled = () => { void notifications.toggle("enabled"); };

	const openProfileSheet = () => {
		setDraftPhotoUri(profilePhotoUrl || null);
		setDraftAvatarKey(profileAvatarKey || null);
		setDraftVisualMode(profilePhotoUrl ? "photo" : profileAvatarKey ? "avatar" : "none");
		clearProfileMessageTimer();
		setProfileMessage(null);
		setProfileSheetVisible(true);
	};

	const pickProfilePhoto = async (source: "camera" | "library") => {
		clearProfileMessageTimer();
		setProfileMessage(null);
		const permission =
			source === "camera"
				? await ImagePicker.requestCameraPermissionsAsync()
				: await ImagePicker.requestMediaLibraryPermissionsAsync();

		if (!permission.granted) {
			setProfileMessage({
				type: "error",
				message:
					language === "id"
						? "Izin akses foto belum diberikan."
						: "Photo permission was not granted.",
			});
			return;
		}

		const result =
			source === "camera"
				? await ImagePicker.launchCameraAsync({
					allowsEditing: true,
					aspect: [1, 1],
					quality: 0.72,
				})
				: await ImagePicker.launchImageLibraryAsync({
					mediaTypes: ImagePicker.MediaTypeOptions.Images,
					allowsEditing: true,
					aspect: [1, 1],
					quality: 0.72,
				});

		if (result.canceled || !result.assets[0]?.uri) return;
		setDraftPhotoUri(result.assets[0].uri);
		setDraftAvatarKey(null);
		setDraftVisualMode("photo");
	};

	const saveProfileVisual = async () => {
		if (profileSaving) return;
		setProfileSaving(true);
		clearProfileMessageTimer();
		setProfileMessage(null);

		try {
			const {
				data: { user },
				error: userError,
			} = await supabase.auth.getUser();
			if (userError) throw userError;
			if (!user) throw new Error(language === "id" ? "Pengguna tidak ditemukan." : "User not found.");

			const currentMetadata = (user.user_metadata ?? {}) as Record<string, unknown>;
			let nextPhotoUrl = "";
			let nextAvatarKey = "";
			let nextAvatarPath = "";
			let nextVisualMode: ProfileVisualMode = "none";

			if (draftVisualMode === "photo" && draftPhotoUri) {
				nextVisualMode = "photo";
				if (/^https?:\/\//i.test(draftPhotoUri)) {
					nextPhotoUrl = draftPhotoUri;
					nextAvatarPath = profileAvatarPath;
				} else {
					const response = await fetch(draftPhotoUri);
					const blob = await response.blob();
					const mimeType = blob.type || "image/jpeg";
					const extension = getFileExtension(draftPhotoUri, mimeType);
					const path = `${user.id}/avatar-${Date.now()}.${extension}`;
					const { error: uploadError } = await supabase.storage
						.from("avatars")
						.upload(path, blob, { contentType: mimeType, upsert: true });
					if (uploadError) throw uploadError;
					const { data } = supabase.storage.from("avatars").getPublicUrl(path);
					nextPhotoUrl = data.publicUrl;
					nextAvatarPath = path;
				}
			} else if (draftVisualMode === "avatar" && draftAvatarKey) {
				nextAvatarKey = draftAvatarKey;
				nextVisualMode = "avatar";
			} else {
				nextPhotoUrl = "";
				nextAvatarKey = "";
			}

			const { error: updateError } = await supabase.auth.updateUser({
				data: {
					...currentMetadata,
					avatar_url: nextPhotoUrl || null,
					avatar_path: nextAvatarPath || null,
					avatar_key: nextAvatarKey || null,
					profile_visual_mode: nextVisualMode,
					profile_visual_updated_at: new Date().toISOString(),
				},
			});
			if (updateError) throw updateError;

			if (profileAvatarPath && profileAvatarPath !== nextAvatarPath) {
				void supabase.storage.from("avatars").remove([profileAvatarPath]);
			}

			setProfilePhotoUrl(nextPhotoUrl);
			setProfileAvatarKey(nextAvatarKey);
			setProfileAvatarPath(nextAvatarPath);
			setProfileSheetVisible(false);
			showTemporaryProfileSuccess(
				language === "id" ? "Foto profil tersimpan." : "Profile photo saved.",
			);
		} catch (error) {
			setProfileMessage({
				type: "error",
				message:
					language === "id"
						? "Gagal menyimpan foto profil. Coba lagi."
						: "Failed to save profile photo. Try again.",
			});
		} finally {
			setProfileSaving(false);
		}
	};

	const onChangePassword = async () => {
		setPasswordMessage(null);
		if (newPassword.length < 8) {
			setPasswordMessage({
				type: "error",
				message: language === "id" ? "Password minimal 8 karakter." : "Password must be at least 8 characters.",
			});
			return;
		}
		if (newPassword !== confirmPassword) {
			setPasswordMessage({
				type: "error",
				message: language === "id" ? "Konfirmasi password belum sama." : "Password confirmation does not match.",
			});
			return;
		}

		setPasswordSaving(true);
		try {
			const { error } = await supabase.auth.updateUser({ password: newPassword });
			if (error) throw error;
			setNewPassword("");
			setConfirmPassword("");
			setPasswordExpanded(false);
			setPasswordMessage({
				type: "success",
				message: language === "id" ? "Password berhasil diganti." : "Password updated.",
			});
		} catch (error) {
			setPasswordMessage({
				type: "error",
				message:
					language === "id"
						? "Gagal mengganti password. Login ulang jika diminta."
						: "Failed to update password. Sign in again if prompted.",
			});
		} finally {
			setPasswordSaving(false);
		}
	};

	const onSubmitAccountDeletionRequest = async () => {
		if (accountDeletionLoading) return;
		setAccountDeletionMessage(null);

		if (!profileEmail) {
			setAccountDeletionMessage({
				type: "error",
				message:
					language === "id"
						? "Email akun belum tersedia. Tarik layar ke bawah atau login ulang lalu coba lagi."
						: "Account email is not available yet. Pull to refresh or sign in again and try later.",
			});
			return;
		}

		setAccountDeletionLoading(true);
		try {
			const response = await submitAccountDeletionRequest(supabase, {
				confirm_email: profileEmail,
				reason: accountDeletionReason,
				details: accountDeletionDetails,
			});
			setAccountDeletionRequest(response.request);
			setAccountDeletionExpanded(true);
			if (response.created) {
				setAccountDeletionReason("");
				setAccountDeletionDetails("");
				setAccountDeletionMessage({
					type: "success",
					message:
						language === "id"
							? "Request penghapusan akun tercatat. Tim support akan meninjau maksimal 30 hari."
							: "Your account deletion request has been logged. Support will review it within 30 days.",
				});
			} else {
				setAccountDeletionMessage({
					type: "success",
					message:
						language === "id"
							? "Request penghapusan akun Anda sudah aktif dan sedang diproses."
							: "Your account deletion request is already active and being processed.",
				});
			}
		} catch (error) {
			setAccountDeletionMessage({
				type: "error",
				message:
					error instanceof Error && error.message
						? error.message
						: language === "id"
							? "Gagal mengirim request penghapusan akun."
							: "Failed to submit the account deletion request.",
			});
		} finally {
			setAccountDeletionLoading(false);
		}
	};

	const onSeedSampleData = async () => {
		setSeedLoading(true);
		setSeedResult(null);

		try {
			const {
				data: { user },
				error: userError,
			} = await supabase.auth.getUser();

			if (userError) throw userError;
			if (!user)
				throw new Error(
					language === "id" ? "Pengguna tidak ditemukan." : "User not found.",
				);

			const { data: existingWallets, error: walletQueryError } = await supabase
				.from("wallets")
				.select("id, name, type")
				.eq("user_id", user.id)
				.eq("is_active", true);

			if (walletQueryError) throw walletQueryError;

			let personalWallet = (existingWallets as WalletRow[] | null)?.find(
				(wallet) => wallet.type === "bank",
			);

			if (!personalWallet) {
				const { data: createdWallet, error: walletInsertError } = await supabase
					.from("wallets")
					.insert({
						user_id: user.id,
						name: "Dompet Utama",
						type: "bank",
						balance: 0,
						currency: "IDR",
						is_active: true,
						created_by: user.id,
					})
					.select("id, name, type")
					.single();

				if (walletInsertError) throw walletInsertError;
				personalWallet = createdWallet as WalletRow;
			}

			if (!personalWallet) {
				throw new Error(
					language === "id"
						? "Gagal membuat dompet pribadi."
						: "Failed to create a personal wallet.",
				);
			}

			const { data: membershipRows, error: membershipError } = await supabase
				.from("household_members")
				.select("household_id, households(*)")
				.eq("user_id", user.id)
				.eq("status", "active");

			if (membershipError) throw membershipError;

			const contexts: Array<{
				householdId: string | null;
				seedOffset: number;
			}> = [{ householdId: null, seedOffset: 101 }];

			(membershipRows as HouseholdMembershipRow[] | null)?.forEach(
				(row, index) => {
					if (row.household_id) {
						contexts.push({
							householdId: row.household_id,
							seedOffset: 1001 + index * 211,
						});
					}
				},
			);

			const totalMemberships = contexts.length - 1;
			const householdContextCount = contexts.filter(
				(context) => context.householdId !== null,
			).length;
			const periodStart = formatDate(
				new Date(new Date().getFullYear(), new Date().getMonth(), 1),
			);

			let createdTransactions = 0;
			let createdBudgets = 0;

			for (const [contextIndex, context] of contexts.entries()) {
				const transactions = createSampleTransactions({
					userId: user.id,
					walletId: personalWallet.id,
					householdId: context.householdId,
					seedOffset:
						context.seedOffset +
						totalMemberships * 19 +
						householdContextCount * 23 +
						contextIndex,
				});

				if (transactions.length > 0) {
					const { error: transactionInsertError } = await supabase
						.from("transactions")
						.insert(transactions);
					if (transactionInsertError) throw transactionInsertError;
					createdTransactions += transactions.length;
				}

				const budgets = createBudgets({
					userId: user.id,
					householdId: context.householdId,
					periodStart,
				});

				if (budgets.length > 0) {
					const { error: budgetInsertError } = await supabase
						.from("budgets")
						.insert(budgets);
					if (budgetInsertError) throw budgetInsertError;
					createdBudgets += budgets.length;
				}
			}

			const successMessage =
				language === "id"
					? `Selesai! ${createdTransactions} transaksi dibuat, ${createdBudgets} anggaran ditambahkan.`
					: `Done! ${createdTransactions} transactions created, ${createdBudgets} budgets added.`;

			setSeedResult({ type: "success", message: successMessage });
			setTimeout(() => {
				setSeedResult((current) =>
					current?.message === successMessage ? null : current,
				);
			}, 4000);
		} catch (error) {
			const message =
				error instanceof Error
					? error.message
					: language === "id"
						? "Terjadi kesalahan."
						: "Something went wrong.";
			setSeedResult({
				type: "error",
				message:
					language === "id"
						? `Gagal mengisi data contoh: ${message}`
						: `Failed to seed sample data: ${message}`,
			});
		} finally {
			setSeedLoading(false);
		}
	};

	const onRefresh = async () => {
		setRefreshing(true);
		try {
			const {
				data: { user },
			} = await supabase.auth.getUser();
			const email = user?.email ?? "";
			const metadata = (user?.user_metadata ?? {}) as Record<string, unknown>;
			const visual = readProfileVisualMetadata(metadata);
			setProfileEmail(email);
			setProfileName(
				(typeof metadata.full_name === "string" && metadata.full_name) ||
					(typeof metadata.name === "string" && metadata.name) ||
					"",
			);
			setProfilePhotoUrl(visual.photoUrl);
			setProfileAvatarKey(visual.avatarKey);
			setProfileAvatarPath(visual.avatarPath);
			const deletionResponse = await getLatestAccountDeletionRequest(supabase);
			setAccountDeletionRequest(deletionResponse.request);
		} finally {
			setRefreshing(false);
		}
	};

	const animateLogoutButton = (toValue: number) => {
		Animated.spring(logoutScale, {
			toValue,
			useNativeDriver: true,
			speed: 24,
			bounciness: 6,
		}).start();
	};

	const onLogout = async () => {
		if (logoutLoading) return;

		setLogoutLoading(true);
		animateLogoutButton(0.96);

		// Navigasi dulu, signOut di background — jangan block UI
		router.replace("/(auth)/login");

		try {
			await supabase.auth.signOut();
		} catch {
			// signOut gagal — session akan expire sendiri
		} finally {
			setLogoutLoading(false);
			animateLogoutButton(1);
		}
	};

	const openLegalUrl = async (url: string) => {
		await Linking.openURL(url);
	};

	const profileSection = (
		<LinearGradient
			key="settings-profile"
			testID="settings-profile"
			colors={[fe.navySurface, fe.blueDeep, fe.blueBright]}
			start={{ x: 0, y: 0 }}
			end={{ x: 1, y: 1 }}
			style={styles.profileCard}
		>
			<View style={styles.profileAvatar}>
				{profilePhotoUrl ? (
					<Image source={{ uri: profilePhotoUrl }} style={styles.profileAvatarImage} />
				) : selectedClayAvatar ? (
					<ClayAvatarImage preset={selectedClayAvatar} size={64} />
				) : selectedAvatar ? (
					<ProfileAvatarIllustration preset={selectedAvatar} theme={theme} size={68} />
				) : polish ? (
					<ProfileMonogram name={displayName} size={68} fallbackEmail={displayEmail} />
				) : (
					<Text style={styles.profileAvatarText}>{avatarInitials}</Text>
				)}
			</View>
			<View style={styles.profileInfo}>
				<Text style={styles.profileName}>{displayName}</Text>
				{displayEmail ? (
					<Text style={styles.profileEmail}>{displayEmail}</Text>
				) : null}
				<Pressable
					testID="settings-change-profile-photo"
					accessibilityRole="button"
					accessibilityLabel={language === "id" ? "Ubah foto profil" : "Change profile photo"}
					onPress={openProfileSheet}
					style={styles.profilePhotoButton}
				>
					<Text style={styles.profilePhotoButtonText}>
						{language === "id" ? "Ubah Foto Profil" : "Change Profile Photo"}
					</Text>
				</Pressable>
				{profileMessage ? (
					<Text style={[styles.inlineMessage, profileMessage.type === "error" && styles.inlineMessageError]}>
						{profileMessage.message}
					</Text>
				) : null}
			</View>
		</LinearGradient>
	);

	const appearanceSection = (
		<View key="settings-appearance" testID="settings-appearance" style={styles.sectionCard}>
			<View testID="settings-appearance-row" accessible accessibilityLabel={language === "id" ? "Tampilan, Terang" : "Appearance, Light"} style={{ flexDirection: "row", justifyContent: "space-between", minHeight: 44, alignItems: "center" }}>
				<Text style={styles.sectionTitle}>{language === "id" ? "Tampilan" : "Appearance"}</Text>
				<Text style={styles.navigationTitle}>{language === "id" ? "Terang" : "Light"}</Text>
			</View>
			<Text style={[styles.sectionSub, { display: "flex", marginBottom: 0 }]}>{language === "id" ? "Kaswise memakai tampilan terang agar catatan keuangan tetap jelas dan mudah dibaca." : "Kaswise uses a light-first appearance to keep financial records clear and readable."}</Text>
		</View>
	);

	const securitySection = (
		<View key="settings-account-security" testID="settings-account-security" style={styles.sectionCard}>
			<Text style={styles.sectionTitle}>
				{language === "id" ? "Akun & Keamanan" : "Account & Security"}
			</Text>
			<Text style={styles.sectionSub}>
				{language === "id"
					? "Kelola akses akun dan password login."
					: "Manage account access and login password."}
			</Text>
			<Pressable
				testID="settings-password-toggle"
				accessibilityRole="button"
				accessibilityLabel={language === "id" ? "Ubah password" : "Change password"}
				style={styles.navigationRow}
				onPress={() => setPasswordExpanded((value) => !value)}
			>
				<View style={styles.navigationCopy}>
					<KaswiseIcon name="lock" size={20} color={theme.colors.textMuted} />
					<View style={styles.navigationTextBlock}>
						<Text style={styles.navigationTitle}>{language === "id" ? "Ubah Password" : "Change Password"}</Text>
						<Text style={styles.navigationHelper}>
							{language === "id" ? "Gunakan minimal 8 karakter." : "Use at least 8 characters."}
						</Text>
					</View>
				</View>
				<Text style={styles.navigationChevron}>{passwordExpanded ? "⌃" : "›"}</Text>
			</Pressable>
			{passwordExpanded ? (
				<View style={styles.passwordForm}>
					<TextInput
						testID="settings-new-password"
						value={newPassword}
						onChangeText={setNewPassword}
						placeholder={language === "id" ? "Password baru" : "New password"}
						placeholderTextColor={theme.colors.textDim}
						secureTextEntry
						style={styles.textInput}
					/>
					<TextInput
						testID="settings-confirm-password"
						value={confirmPassword}
						onChangeText={setConfirmPassword}
						placeholder={language === "id" ? "Konfirmasi password" : "Confirm password"}
						placeholderTextColor={theme.colors.textDim}
						secureTextEntry
						style={styles.textInput}
					/>
					{passwordMessage ? (
						<Text style={[styles.inlineMessage, passwordMessage.type === "error" && styles.inlineMessageError]}>
							{passwordMessage.message}
						</Text>
					) : null}
					<Pressable
						testID="settings-save-password"
						accessibilityRole="button"
						accessibilityState={{ busy: passwordSaving, disabled: passwordSaving }}
						disabled={passwordSaving}
						style={[styles.primaryButton, passwordSaving && styles.buttonDisabled]}
						onPress={onChangePassword}
					>
						{passwordSaving ? (
							<ActivityIndicator color={theme.colors.buttonPrimaryText} />
						) : (
							<Text style={styles.primaryButtonText}>{language === "id" ? "Simpan Password" : "Save Password"}</Text>
						)}
					</Pressable>
				</View>
			) : passwordMessage ? (
				<Text style={[styles.inlineMessage, passwordMessage.type === "error" && styles.inlineMessageError]}>
					{passwordMessage.message}
				</Text>
			) : null}
		</View>
	);

	const planSection = (
		<View key="settings-plan" testID="settings-plan" style={styles.sectionCard}>
			<Text style={styles.sectionTitle}>
				{language === "id" ? "Paket" : "Plan"}
			</Text>
			<Text style={styles.sectionSub}>
				{!allowNativePremiumPurchase
					? (language === "id"
						? "Status paket aktif. Upgrade Premium sementara tersedia lewat Kaswise web/PWA."
						: "Current plan status. Premium upgrade is temporarily available on Kaswise web/PWA.")
					: (language === "id"
						? "Status langganan dan upgrade ke Premium."
						: "Subscription status and premium upgrade.")}
			</Text>
			{entitlementsLoading ? (
				<ActivityIndicator style={{ marginTop: 6 }} />
			) : (
				<>
					<View style={styles.navigationRow}>
						<View style={styles.navigationCopy}>
							<KaswiseIcon name="card" size={20} color={theme.colors.textMuted} />
							<View style={styles.navigationTextBlock}>
								<Text style={styles.navigationTitle}>
									{planStatusLabel(entitlements)}
								</Text>
								{entitlements?.plan === "premium" && entitlements.plan_expires_at ? (
									<Text style={styles.navigationHelper}>
										{language === "id" ? "Berlaku sampai " : "Valid until "}
										{new Date(entitlements.plan_expires_at).toLocaleDateString(
											language === "id" ? "id-ID" : "en-US",
											{ year: "numeric", month: "long", day: "numeric" }
										)}
									</Text>
								) : (
									<Text style={styles.navigationHelper}>
										{language === "id" ? "Akses dasar dengan batasan." : "Basic access with limits."}
									</Text>
								)}
							</View>
						</View>
					</View>
					{entitlements?.plan !== "premium" ? (
						allowNativePremiumPurchase ? (
							<Pressable
								testID="settings-upgrade-button"
								accessibilityRole="button"
								style={styles.planAction}
								onPress={() => router.push("/upgrade")}
							>
								<Text style={styles.planActionText}>
									{language === "id" ? "Upgrade ke Premium" : "Upgrade to Premium"}
								</Text>
							</Pressable>
						) : (
							<Text testID="settings-upgrade-unavailable" style={styles.navigationHelper}>
								{language === "id"
									? "Upgrade Premium sementara hanya tersedia lewat Kaswise web/PWA."
									: "Premium upgrade is temporarily available only on Kaswise web/PWA."}
							</Text>
						)
					) : allowNativePremiumPurchase ? (
						<Pressable
							testID="settings-extend-button"
							accessibilityRole="button"
							style={styles.planAction}
							onPress={() => router.push("/upgrade")}
						>
							<Text style={styles.planActionText}>
								{language === "id" ? "Perpanjang" : "Extend"}
							</Text>
						</Pressable>
					) : (
						<Text testID="settings-extend-unavailable" style={styles.navigationHelper}>
							{language === "id"
								? "Perpanjangan paket sementara dikelola lewat Kaswise web/PWA."
								: "Plan renewal is temporarily handled on Kaswise web/PWA."}
						</Text>
					)}
				</>
			)}
		</View>
	);

	const familySection = (
		<View key="settings-family" testID="settings-family" style={styles.sectionCard}>
			<Text style={styles.sectionTitle}>
				{language === "id" ? "Keluarga" : "Family"}
			</Text>
			<Text style={styles.sectionSub}>
				{language === "id"
					? "Kelola akses keluarga, undangan, dan mode keuangan bersama."
					: "Manage household access, invites, and shared finance mode."}
			</Text>
			<Pressable
				testID="settings-family-center"
				accessibilityRole="button"
				accessibilityLabel={
					language === "id" ? "Buka pusat keluarga" : "Open family center"
				}
				style={styles.navigationRow}
				onPress={() => router.push("/(tabs)/groups")}
			>
				<View style={styles.navigationCopy}>
					<KaswiseIcon name="groups" size={20} color={theme.colors.textMuted} />
					<View style={styles.navigationTextBlock}>
						<Text style={styles.navigationTitle}>
							{language === "id" ? "Pusat Keluarga" : "Family Center"}
						</Text>
						<Text style={styles.navigationHelper}>
							{language === "id"
								? "Buat keluarga atau gabung dengan kode undangan."
								: "Create a family or join with an invite code."}
						</Text>
					</View>
				</View>
				<Text style={styles.navigationChevron}>›</Text>
			</Pressable>
		</View>
	);

	const importSection = (
		featureFlags.importStatement ? (
			<View key="settings-import-statement" testID="settings-import-statement" style={styles.sectionCard}>
				<Text style={styles.sectionTitle}>
					{language === "id" ? "Import Rekening Koran" : "Bank Statement Import"}
				</Text>
				<Text style={styles.sectionSub}>
					{language === "id"
						? "Upload CSV/XLSX/PDF bank atau e-wallet dan review transaksi sebelum disimpan."
						: "Upload bank or e-wallet CSV/XLSX/PDF files and review transactions before saving."}
				</Text>
				<Pressable
					testID="settings-import-statement-link"
					accessibilityRole="button"
					accessibilityLabel={language === "id" ? "Buka import rekening koran" : "Open bank statement import"}
					style={styles.navigationRow}
					onPress={() => router.push("/(tabs)/imports")}
				>
					<View style={styles.navigationCopy}>
						<KaswiseIcon name="upload" size={20} color={theme.colors.textMuted} />
						<View style={styles.navigationTextBlock}>
							<Text style={styles.navigationTitle}>
								{language === "id" ? "Import CSV/XLSX/PDF" : "Import CSV/XLSX/PDF"}
							</Text>
							<Text style={styles.navigationHelper}>
								{language === "id"
									? "Preview duplikat dan error sebelum konfirmasi."
									: "Preview duplicates and errors before confirming."}
							</Text>
						</View>
					</View>
					<Text style={styles.navigationChevron}>›</Text>
				</Pressable>
			</View>
		) : null
	);

	const languageSection = <SettingsLanguageRow key="settings-language" language={language} onSelect={setLanguage} />;

	const notificationsSection = (
		<View key="settings-notifications" testID="settings-notifications" style={styles.sectionCard}>
			<Text style={styles.sectionTitle}>
				{featureFlags.simpleNavigation
					? (language === "id" ? "Preferensi notifikasi" : "Notification preferences")
					: (language === "id" ? "Notifikasi" : "Notifications")}
			</Text>
			<Text style={styles.sectionSub}>
				{language === "id"
					? "Kelola pengingat penting."
					: "Manage important reminders."}
			</Text>

			{notifications.error ? (
				<View>
					<Text testID="settings-notification-error" accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.colors.danger }}>
						{notifications.error === "load"
							? (language === "id" ? "Preferensi belum dapat dimuat. Coba lagi." : "Preferences could not be loaded. Try again.")
							: (language === "id" ? "Perubahan belum tersimpan. Pilihan dikembalikan; ketuk lagi untuk mencoba." : "Change not saved. Your choice was restored; toggle again to retry.")}
					</Text>
					{notifications.error === "load" ? <Pressable testID="settings-notification-retry" accessibilityRole="button" onPress={notifications.reload} style={{ minHeight: 44, justifyContent: "center" }}><Text style={{ color: fe.blue }}>{language === "id" ? "Coba lagi" : "Retry"}</Text></Pressable> : null}
				</View>
			) : null}
			{notifPrefs != null ? (
				<ToggleRow
					icon="notification"
					tone="primary"
					title={language === "id" ? "Notifikasi Aktif" : "Notifications On"}
					helper={
						language === "id"
							? "Matikan semua notifikasi sekaligus"
							: "Turn off all notifications at once"
					}
					value={notifPrefs.enabled}
					onToggle={toggleNotifEnabled}
				testID="settings-notification-enabled"
				disabled={notifPrefsLoading || notifications.saving !== null || !notifPrefs}
				busy={notifications.saving === "enabled"}
					theme={theme}
				/>
			) : notifPrefsLoading ? (
				<ActivityIndicator style={{ marginTop: 6 }} />
			) : null}

			<ToggleRow
				icon="chart"
				tone="info"
				title={language === "id" ? "Pengingat Harian" : "Daily Summary"}
				helper={
					language === "id"
						? "Notifikasi kondisi keuangan setiap malam"
						: "Nightly financial condition notification"
				}
				value={dailyReminder}
				onToggle={toggleDailyReminder}
				testID="settings-notification-daily"
				disabled={notifPrefsLoading || notifications.saving !== null || !notifPrefs}
				busy={notifications.saving === "daily_reminder_enabled"}
				theme={theme}
			/>
			<ToggleRow
				icon="bills"
				tone="warning"
				title={language === "id" ? "Pengingat Tagihan" : "Bill Reminder"}
				helper={
					language === "id"
						? "Notifikasi sebelum jatuh tempo"
						: "Notification before due date"
				}
				value={billReminder}
				onToggle={toggleBillReminder}
				testID="settings-notification-bills"
				disabled={notifPrefsLoading || notifications.saving !== null || !notifPrefs}
				busy={notifications.saving === "bill_reminder_enabled"}
				theme={theme}
			/>
			<ToggleRow
				icon="budgets"
				tone="primary"
				title={language === "id" ? "Alert Anggaran" : "Budget Alert"}
				helper={
					language === "id"
						? "Notifikasi saat budget hampir habis"
						: "Notification when budget is nearly depleted"
				}
				value={budgetAlert}
				onToggle={toggleBudgetAlert}
				testID="settings-notification-budget"
				disabled={notifPrefsLoading || notifications.saving !== null || !notifPrefs}
				busy={notifications.saving === "budget_alert_enabled"}
				theme={theme}
			/>
		</View>
	);

	const legalSection = (
		<View key="settings-legal-support" style={{ gap: 12 }}>
			<SettingsNavigationRow testID="settings-help-guide" icon="file"
				title={language === "id" ? "Panduan Kaswise" : "Kaswise guide"}
				description={language === "id" ? "Cara mencatat transaksi, memilih dompet, dan membaca laporan." : "How to record transactions, choose wallets, and read reports."}
				onPress={() => router.push("/help")}
							premium={featureFlags.simplePremiumExperience} />
			<LegalSupportSection key="settings-legal-support" language={language} styles={styles} onOpenUrl={openLegalUrl} />
		</View>
	);

	const deletionSection = (
		<AccountDeletionSection key="settings-account-deletion"
			language={language}
			styles={styles}
			profileEmail={profileEmail}
			expanded={accountDeletionExpanded}
			onToggleExpanded={() => {
				setAccountDeletionExpanded((current) => !current);
				setAccountDeletionMessage(null);
			}}
			request={accountDeletionRequest}
			reason={accountDeletionReason}
			details={accountDeletionDetails}
			onChangeReason={setAccountDeletionReason}
			onChangeDetails={setAccountDeletionDetails}
			onSubmit={onSubmitAccountDeletionRequest}
			loading={accountDeletionLoading}
			loadingStatus={accountDeletionStatusLoading}
			message={accountDeletionMessage}
		/>
	);

	const appInfoSection = (
		<View key="settings-app-info" testID="settings-app-info" style={styles.appInfo}>
			<Text style={styles.appName}>Kaswise v1.0.0</Text>
			<Text style={styles.appTagline}>
				{language === "id"
					? "Catat Keuangan, Bijak Setiap Hari"
					: "Track Finances, Wise Every Day"}
			</Text>
		</View>
	);

	const logoutSection = (
		<AnimatedPressable
			key="settings-logout"
			testID="settings-logout"
			accessibilityRole="button"
			accessibilityLabel={
				language === "id" ? "Keluar dari akun" : "Sign out"
			}
			accessibilityState={{ busy: logoutLoading, disabled: logoutLoading }}
			disabled={logoutLoading}
			hitSlop={12}
			onPressIn={() => animateLogoutButton(0.97)}
			onPressOut={() => animateLogoutButton(1)}
			style={[
				styles.logoutBtn,
				{ transform: [{ scale: logoutScale }], opacity: logoutLoading ? 0.72 : 1 },
			]}
			onPress={onLogout}
		>
			{logoutLoading ? (
				<ActivityIndicator color={theme.colors.danger} />
			) : (
				<Text style={styles.logoutText}>
					{language === "id" ? "Keluar dari Akun" : "Sign Out"}
				</Text>
			)}
		</AnimatedPressable>
	);

	return (
		<PageEntrance testID="settings-page-entrance" style={styles.screen}>
			<ScrollView
				contentContainerStyle={styles.content}
				showsVerticalScrollIndicator={false}
				refreshControl={
					<RefreshControl
						refreshing={refreshing}
						onRefresh={onRefresh}
						tintColor={fe.blue}
					/>
				}
			>
				<StaggeredStack testIDPrefix="settings-entrance">
				{featureFlags.simplePremiumExperience ? [
					<View key="settings-group-account" testID="settings-group-account">
						<SettingsSection title={language === "id" ? "Akun" : "Account"}>
							{profileSection}
							{securitySection}
							{planSection}
							{familySection}
						</SettingsSection>
					</View>,
					<View key="settings-group-recording" testID="settings-group-recording">
						<SettingsSection title={language === "id" ? "Pencatatan" : "Recording"}>
							<FinanceContextSwitcher variant="compact" />
							<SettingsRecordingRows language={language} />
						</SettingsSection>
					</View>,
					<View key="settings-group-data" testID="settings-group-data">
						<SettingsSection title={language === "id" ? "Data" : "Data"}>
							<SettingsDataRows language={language} />
							{deletionSection}
						</SettingsSection>
					</View>,
					<View key="settings-group-preferences" testID="settings-group-preferences">
						<SettingsSection title={language === "id" ? "Preferensi" : "Preferences"}>
							<SettingsNotificationInboxRow language={language} />
							{appearanceSection}
							{languageSection}
							{notificationsSection}
						</SettingsSection>
					</View>,
					<View key="settings-group-help" testID="settings-group-help">
						<SettingsSection title={language === "id" ? "Bantuan" : "Help"}>
							{legalSection}
							{appInfoSection}
						</SettingsSection>
					</View>,
					logoutSection,
				] : featureFlags.simpleNavigation ? [
					<SettingsSection key="settings-finance" title={language === "id" ? "Keuangan" : "Finance"}>
						<FinanceContextSwitcher variant="compact" />
						<SettingsRecordingRows language={language} />
						<SettingsDataRows language={language} />
					</SettingsSection>,
					<SettingsSection key="settings-family" title={language === "id" ? "Keluarga" : "Family"}>
						<View testID="settings-family">
							<SettingsNavigationRow testID="settings-family-center" icon="groups"
								title={language === "id" ? "Pusat Keluarga" : "Family Center"}
								description={language === "id" ? "Kelola akses dan undangan keluarga." : "Manage household access and invites."}
								onPress={() => router.push("/(tabs)/groups")}
							premium={featureFlags.simplePremiumExperience} />
						</View>
					</SettingsSection>,
					<SettingsSection key="settings-app" title={language === "id" ? "Aplikasi" : "App"}>
						<SettingsNotificationInboxRow language={language} />
						{notificationsSection}
						{languageSection}
						{appearanceSection}
						{planSection}
					</SettingsSection>,
					<SettingsSection key="settings-account-support" title={language === "id" ? "Akun & bantuan" : "Account & support"}>
						{profileSection}
						{securitySection}
						{legalSection}
						{deletionSection}
						{appInfoSection}
					</SettingsSection>,
					logoutSection,
				] : [
					profileSection,
					appearanceSection,
					securitySection,
					planSection,
					familySection,
					importSection,
					languageSection,
					notificationsSection,
					legalSection,
					deletionSection,
					appInfoSection,
					logoutSection,
				]}
				</StaggeredStack>


				<View style={{ height: 100 }} />
			</ScrollView>
			<Modal
				visible={profileSheetVisible}
				transparent
				animationType="slide"
				onRequestClose={() => setProfileSheetVisible(false)}
			>
				<View style={styles.sheetOverlay}>
					<Pressable style={styles.sheetBackdrop} onPress={() => setProfileSheetVisible(false)} />
					<View style={styles.bottomSheet}>
						<View style={styles.sheetHeader}>
							<Text style={styles.sheetTitle}>{language === "id" ? "Ubah Foto Profil" : "Change Profile Photo"}</Text>
							<Pressable
								testID="settings-profile-sheet-close"
								accessibilityRole="button"
								accessibilityLabel={language === "id" ? "Tutup" : "Close"}
								style={styles.closeButton}
								onPress={() => setProfileSheetVisible(false)}
							>
								<KaswiseIcon name="close" size={18} color={theme.colors.textPrimary} />
							</Pressable>
						</View>

						<ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.sheetContent}>
							<View style={styles.profileActionRow}>
								<ProfilePhotoAction icon="camera" label={language === "id" ? "Ambil Foto" : "Camera"} onPress={() => pickProfilePhoto("camera")} theme={theme} />
								<ProfilePhotoAction icon="image" label={language === "id" ? "Galeri" : "Gallery"} onPress={() => pickProfilePhoto("library")} theme={theme} />
								<ProfilePhotoAction
									icon="trash"
									label={language === "id" ? "Hapus Foto" : "Remove"}
									onPress={() => {
										setDraftPhotoUri(null);
										setDraftAvatarKey(null);
										setDraftVisualMode("none");
									}}
									theme={theme}
								/>
							</View>

							<View style={styles.sheetPreviewRow}>
								<View style={styles.sheetPreviewAvatar}>
									{draftVisualMode === "photo" && draftPhotoUri ? (
										<Image source={{ uri: draftPhotoUri }} style={styles.sheetPreviewImage} />
									) : draftVisualMode === "avatar" && polish && draftAvatarKey ? (
										<ClayAvatarImage
											preset={
												draftSelectedClayAvatar ?? {
													id: draftAvatarKey,
													label: language === "id" ? "Acak" : "Random",
													seed: draftAvatarKey,
												}
											}
											size={76}
										/>
									) : draftVisualMode === "avatar" && draftSelectedAvatar ? (
										<ProfileAvatarIllustration preset={draftSelectedAvatar} theme={theme} size={72} />
									) : polish ? (
										<ProfileMonogram name={displayName} size={72} fallbackEmail={displayEmail} />
									) : (
										<Text style={styles.profileAvatarText}>{avatarInitials}</Text>
									)}
								</View>
								<Text style={styles.sheetPreviewText}>
									{language === "id" ? "Preview profil" : "Profile preview"}
								</Text>
							</View>

							<View style={styles.avatarSectionRow}>
								<Text style={styles.avatarSectionTitle}>{language === "id" ? "Pilih Avatar" : "Choose Avatar"}</Text>
								{polish ? (
									<Pressable
										testID="settings-avatar-random"
										accessibilityRole="button"
										accessibilityLabel={language === "id" ? "Acak avatar" : "Randomize avatar"}
										style={styles.avatarRandomButton}
										onPress={handleRandomAvatar}
									>
										<Text style={styles.avatarRandomText}>
											{language === "id" ? "🎲 Acak" : "🎲 Random"}
										</Text>
									</Pressable>
								) : null}
							</View>
							{!polish ? (
							<View style={styles.avatarTabs}>
								{AVATAR_FILTERS.map((filter) => {
									const active = avatarFilter === filter.key;
									return (
										<Pressable
											key={filter.key}
											testID={`settings-avatar-filter-${filter.key}`}
											accessibilityRole="button"
											accessibilityState={{ selected: active }}
											style={styles.avatarTab}
											onPress={() => setAvatarFilter(filter.key)}
										>
											<Text style={[styles.avatarTabText, active && styles.avatarTabTextActive]}>
												{language === "id" ? filter.labelId : filter.labelEn}
											</Text>
											<View style={[styles.avatarTabUnderline, active && styles.avatarTabUnderlineActive]} />
										</Pressable>
									);
								})}
							</View>
							) : null}

							<View style={styles.avatarGrid}>
								{filteredAvatars.map((avatar) => {
									const selected = draftVisualMode === "avatar" && draftAvatarKey === avatar.id;
									return (
										<Pressable
											key={avatar.id}
											testID={`settings-avatar-option-${avatar.id}`}
											accessibilityRole="button"
											accessibilityLabel={avatar.label}
											accessibilityState={{ selected }}
											style={[styles.avatarOption, selected && styles.avatarOptionSelected]}
											onPress={() => {
											setDraftPhotoUri(null);
											setDraftAvatarKey(avatar.id);
											setDraftVisualMode("avatar");
										}}
										>
											{polish ? (
												<ClayAvatarImage preset={avatar as ClayAvatarPreset} size={88} />
											) : (
												<ProfileAvatarIllustration preset={avatar as ProfileAvatarPreset} theme={theme} size={88} />
											)}
											{selected ? (
												<View style={styles.avatarCheck}>
													<KaswiseIcon name="check" size={14} weight="fill" color={theme.colors.buttonPrimaryText} />
												</View>
											) : null}
										</Pressable>
									);
								})}
							</View>
						</ScrollView>

						<View style={styles.sheetFooter}>
							{profileMessage && profileSheetVisible ? (
								<Text style={[styles.inlineMessage, profileMessage.type === "error" && styles.inlineMessageError]}>
									{profileMessage.message}
								</Text>
							) : null}
							<Pressable
								testID="settings-save-profile-photo"
								accessibilityRole="button"
								accessibilityState={{ busy: profileSaving, disabled: profileSaving }}
								disabled={profileSaving}
								style={[styles.primaryButton, profileSaving && styles.buttonDisabled]}
								onPress={saveProfileVisual}
							>
								{profileSaving ? (
									<ActivityIndicator color={theme.colors.buttonPrimaryText} />
								) : (
									<Text style={styles.primaryButtonText}>{language === "id" ? "Simpan" : "Save"}</Text>
								)}
							</Pressable>
						</View>
					</View>
				</View>
			</Modal>
		</PageEntrance>
	);
}

function getAvatarToneColor(preset: ProfileAvatarPreset, theme: ReturnType<typeof useTheme>["theme"]) {
	if (preset.background === "primary") return theme.colors.brandPrimary;
	if (preset.background === "navy") return theme.colors.brandSecondary;
	return theme.colors[preset.background];
}

function ProfileAvatarIllustration({
	preset,
	theme,
	size,
}: {
	preset: ProfileAvatarPreset;
	theme: ReturnType<typeof useTheme>["theme"];
	size: number;
}) {
	const accent = getAvatarToneColor(preset, theme);
	const softAccent = colorWithAlpha(accent, theme.mode === "dark" ? "30" : "24");
	const face = theme.mode === "dark" ? theme.colors.warning : theme.iconBubbles.warning.background;
	const hair = preset.hair === "hijab" ? theme.colors.brandSecondary : theme.colors.textSecondary;
	const body = preset.accessory === "tie" ? theme.colors.brandSecondary : theme.colors.brandPrimary;
	const cheek = colorWithAlpha(theme.colors.danger, "30");

	return (
		<Svg width={size} height={size} viewBox="0 0 96 96" accessibilityLabel={preset.label}>
			<Circle cx="48" cy="48" r="46" fill={softAccent} />
			<Circle cx="34" cy="26" r="8" fill={colorWithAlpha(theme.colors.surfaceElevated, "88")} />
			<Circle cx="68" cy="28" r="5" fill={colorWithAlpha(accent, "55")} />
			<Path d="M22 82c4-18 16-28 26-28s22 10 26 28" fill={body} />
			<Path d="M30 82c4-10 12-15 18-15s14 5 18 15" fill={colorWithAlpha(theme.colors.surface, "72")} />
			{preset.accessory === "tie" ? <Path d="M45 65h6l4 17-7 8-7-8 4-17z" fill={theme.colors.danger} /> : null}
			<Circle cx="48" cy="43" r="22" fill={face} />
			{preset.hair === "hijab" ? (
				<Path d="M24 48c0-22 11-34 25-34 15 0 25 12 25 34 0 15-8 27-26 31-17-4-24-16-24-31z" fill={hair} />
			) : preset.hair === "bun" ? (
				<>
					<Circle cx="69" cy="28" r="10" fill={hair} />
					<Path d="M25 38c4-17 16-25 30-21 10 3 16 11 17 23-15-6-30-6-47-2z" fill={hair} />
				</>
			) : preset.hair === "cap" ? (
				<>
					<Path d="M25 34c7-14 33-17 47 2-13 5-30 4-47-2z" fill={accent} />
					<Rect x="56" y="32" width="20" height="7" rx="4" fill={colorWithAlpha(accent, "99")} />
				</>
			) : preset.hair === "wave" ? (
				<Path d="M24 39c4-18 18-28 33-21 10 5 15 13 14 25-8-8-17-11-26-8-8 2-14 2-21 4z" fill={hair} />
			) : (
				<Path d="M25 37c5-17 18-24 33-18 8 3 13 10 14 21-16-6-31-7-47-3z" fill={hair} />
			)}
			{preset.hair === "hijab" ? <Circle cx="48" cy="45" r="18" fill={face} /> : null}
			<Circle cx="39" cy="45" r="2.5" fill={theme.colors.textPrimary} />
			<Circle cx="57" cy="45" r="2.5" fill={theme.colors.textPrimary} />
			<Path d="M41 57c5 5 10 5 15 0" stroke={theme.colors.textPrimary} strokeWidth="3" strokeLinecap="round" fill="none" />
			<Circle cx="33" cy="53" r="4" fill={cheek} />
			<Circle cx="63" cy="53" r="4" fill={cheek} />
			{preset.accessory === "glasses" ? (
				<>
					<Circle cx="39" cy="45" r="7" stroke={theme.colors.textPrimary} strokeWidth="2" fill="none" />
					<Circle cx="57" cy="45" r="7" stroke={theme.colors.textPrimary} strokeWidth="2" fill="none" />
					<Path d="M46 45h4" stroke={theme.colors.textPrimary} strokeWidth="2" />
				</>
			) : null}
			{preset.accessory === "earring" ? <Circle cx="70" cy="51" r="3" fill={accent} /> : null}
			<Circle cx="34" cy="30" r="3" fill={colorWithAlpha(theme.colors.textInverse, "70")} />
		</Svg>
	);
}

function ProfilePhotoAction({
	icon,
	label,
	onPress,
	theme,
}: {
	icon: KaswiseIconName;
	label: string;
	onPress: () => void;
	theme: ReturnType<typeof useTheme>["theme"];
}) {
	return (
		<Pressable accessibilityRole="button" onPress={onPress} style={{ flex: 1, alignItems: "center", gap: 8 }}>
			<View
				style={{
					width: 48,
					height: 48,
					borderRadius: 24,
					alignItems: "center",
					justifyContent: "center",
					backgroundColor: "rgba(12,78,145,0.12)",
					borderWidth: 1,
					borderColor: "rgba(12,78,145,0.28)",
				}}
			>
				<KaswiseIcon name={icon} color={fe.blue} size={22} />
			</View>
			<Text style={{ color: theme.colors.textSecondary, fontSize: 11, fontWeight: isPwaPolish() ? "600" : "800", textAlign: "center" }}>{label}</Text>
		</Pressable>
	);
}

function ToggleRow({
	testID, disabled, busy,
	icon,
	tone: _tone,
	title,
	helper,
	value,
	onToggle,
	theme,
}: {
	icon: KaswiseIconName;
	testID: string;
	disabled: boolean;
	busy: boolean;
	tone: "primary" | "success" | "warning" | "danger" | "accent" | "info";
	title: string;
	helper: string;
	value: boolean;
	onToggle: () => void;
	theme: ReturnType<typeof useTheme>["theme"];
}) {
	return (
		<Pressable
			testID={testID}
			disabled={disabled}
			onPress={onToggle}
			accessibilityRole="switch"
			aria-checked={value}
			aria-disabled={disabled}
			aria-busy={busy}
			accessibilityState={{ checked: value, disabled, busy }}
			accessibilityLabel={title}
			style={{
				flexDirection: "row",
				justifyContent: "space-between",
				alignItems: "center",
				minHeight: 60,
				paddingHorizontal: 14,
				paddingVertical: 12,
				borderRadius: 16,
				backgroundColor: fe.white,
				gap: 12,
			}}
		>
			<View
				style={{ flexDirection: "row", alignItems: "center", gap: 12, flex: 1 }}
			>
				<KaswiseIcon name={icon} size={20} color={theme.colors.textMuted} />
				<View style={{ flex: 1 }}>
					<Text
						style={{
							color: theme.colors.textPrimary,
							fontSize: 15,
							fontWeight: "600",
						}}
					>
						{title}
					</Text>
					<Text style={{ display: "none" }}>{helper}</Text>
				</View>
			</View>
			{busy ? <ActivityIndicator color={fe.blue} /> : null}
			<View
				style={{
					width: 44,
					height: 24,
					borderRadius: 999,
					backgroundColor: value
						? theme.mode === "light"
							? fe.blueDeep
							: fe.blueBright
						: theme.colors.borderStrong,
					padding: 2,
					justifyContent: "center",
				}}
			>
				<View
					style={{
						width: 20,
						height: 20,
						borderRadius: 10,
						backgroundColor: theme.colors.textInverse,
						alignSelf: value ? "flex-end" : "flex-start",
					}}
				/>
			</View>
		</Pressable>
	);
}

function createStyles(
	theme: ReturnType<typeof useTheme>["theme"],
	premium: boolean,
	polish = false,
) {
	return StyleSheet.create({
		screen: { flex: 1, backgroundColor: fe.paper },
		content: { padding: 20, gap: 22, paddingBottom: 130 },
		headerRow: {
			marginBottom: 4,
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "space-between",
			gap: 14,
		},
		headerCopy: { flex: 1 },
		title: {
			color: fe.ink,
			...(premium
				? resolveExperienceTextStyle("screenTitle")
				: {
						fontSize: 28,
						fontWeight: theme.typography.fontWeight.semibold,
						letterSpacing: -0.6,
					}),
		},
		subtitle: {
			color: fe.slate,
			...(premium ? resolveExperienceTextStyle("body") : { fontSize: 13 }),
			marginTop: 2,
		},
		profileCard: {
			minHeight: 148, borderRadius: 28, borderWidth: 1,
			borderColor: "rgba(255,255,255,0.16)", padding: 20,
			flexDirection: "row", alignItems: "center", gap: 14,
			overflow: "hidden", shadowColor: fe.navy, shadowOpacity: 0.18,
			shadowRadius: 24, shadowOffset: { width: 0, height: 12 }, elevation: 8,
		},
		profileAvatar: {
			width: 64, height: 64, borderRadius: 32, backgroundColor: fe.paper,
			alignItems: "center", justifyContent: "center", overflow: "hidden",
		},
		profileAvatarImage: { width: 64, height: 64, borderRadius: 32 },
		profileAvatarText: { color: fe.ink, fontSize: 16, fontWeight: "700" },
		profileInfo: { flex: 1 },
		profileName: { color: fe.white, fontSize: 17, fontWeight: theme.typography.fontWeight.semibold },
		profileEmail: { color: polish ? pwaHeroCaption : "rgba(255,255,255,0.68)", fontSize: 12, marginTop: 2 },
		// Bare text link: give it a real 44x44 interaction box without moving the
		// label or growing the row. The 15px ring is cancelled by negative margins.
		profilePhotoButton: {
			alignSelf: "flex-start",
			marginTop: -7,
			marginBottom: -15,
			minHeight: 44,
			minWidth: 44,
			justifyContent: "center",
		},
		profilePhotoButtonText: { color: fe.white, fontSize: 12, fontWeight: "600" },
		inlineMessage: {
			color: theme.colors.success,
			fontSize: 11,
			fontWeight: "700",
			marginTop: 6,
		},
		inlineMessageError: { color: theme.colors.danger },
		sectionCard: { backgroundColor: "transparent", borderRadius: 0, borderWidth: 0, padding: 0, gap: 8 },
		sectionTitle: {
			color: fe.muted, fontSize: 12, fontWeight: polish ? "600" : "700",
			textTransform: polish ? "none" : "uppercase",
			letterSpacing: polish ? 0 : 0.8, paddingHorizontal: 4,
		},
		sectionSub: { display: "none" },
		themeGrid: { flexDirection: "row", gap: 8 },
		themeChip: {
			flex: 1, minHeight: 46, justifyContent: "center", alignItems: "center",
			borderRadius: 14, borderWidth: 0, backgroundColor: fe.white,
		},
		themeChipText: { color: fe.slate, fontSize: 13, fontWeight: "600" },
		themeChipActive: { backgroundColor: fe.blueDeep },
		themeChipTextActive: { color: theme.colors.textInverse },
		navigationRow: {
			minHeight: 60, borderRadius: 16, borderWidth: 0, backgroundColor: fe.white,
			paddingHorizontal: 14, paddingVertical: 12, flexDirection: "row",
			alignItems: "center", justifyContent: "space-between", gap: 12,
		},
		navigationCopy: {
			flex: 1,
			flexDirection: "row",
			alignItems: "center",
			gap: 12,
		},
		navigationTextBlock: { flex: 1 },
		navigationTitle: { color: fe.ink, fontSize: 15, fontWeight: "600" },
		navigationHelper: {
			display: "none",
		},
		navigationChevron: { color: fe.muted, fontSize: 22, fontWeight: "600" },
		passwordForm: { gap: 10, paddingTop: 2 },
		textInput: {
			minHeight: 48, borderRadius: 14, borderWidth: 0, backgroundColor: fe.white,
			color: fe.ink, paddingHorizontal: 14, fontSize: 14, fontWeight: "500",
		},
		readOnlyInput: {
			opacity: 0.78,
		},
		multilineInput: {
			minHeight: 110,
			paddingTop: 14,
		},
		primaryButton: {
			minHeight: 48, borderRadius: 14, backgroundColor: fe.blueDeep, alignItems: "center",
			justifyContent: "center", paddingHorizontal: 16, paddingVertical: 12,
		},
		buttonDisabled: { opacity: 0.68 },
		primaryButtonText: { color: theme.colors.textInverse, fontSize: 14, fontWeight: "700" },
		planAction: {
			alignSelf: "flex-start", minHeight: 44, minWidth: 44, justifyContent: "center",
			paddingHorizontal: 16, borderRadius: 12, backgroundColor: fe.paper,
		},
		planActionText: { color: fe.blue, fontSize: 13, fontWeight: "700" },
		appInfo: { alignItems: "center", paddingVertical: 10, gap: 4 },
		appName: { color: fe.slate, fontSize: 13, fontWeight: "600" },
		appTagline: { color: theme.colors.textMuted, fontSize: 11 },
		seedButton: {
			backgroundColor:
				theme.mode === "light"
					? fe.blueDeep
					: fe.blueBright,
			borderRadius: 14,
			minHeight: 46,
			alignItems: "center",
			justifyContent: "center",
			paddingVertical: 12,
			paddingHorizontal: 14,
		},
		seedButtonDisabled: { opacity: 0.65 },
		seedButtonText: {
			color: theme.colors.textInverse,
			fontSize: 14,
			fontWeight: polish ? "600" : "800",
		},
		seedResult: {
			color: theme.colors.success,
			fontSize: 12,
			fontWeight: "700",
		},
		seedResultError: { color: theme.colors.danger },
		logoutBtn: {
			backgroundColor: fe.white, borderRadius: 16, paddingVertical: 15, alignItems: "center",
		},
		logoutText: { color: theme.colors.danger, fontSize: 14, fontWeight: "600" },
		sheetOverlay: {
			flex: 1,
			justifyContent: "flex-end",
			backgroundColor: colorWithAlpha(theme.colors.background, theme.mode === "dark" ? "CC" : "AA"),
		},
		sheetBackdrop: { ...StyleSheet.absoluteFillObject },
		bottomSheet: {
			maxHeight: "90%", backgroundColor: fe.paper,
			borderTopLeftRadius: 30, borderTopRightRadius: 30, overflow: "hidden",
		},
		sheetHeader: {
			paddingHorizontal: 20,
			paddingTop: 18,
			paddingBottom: 12,
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "space-between",
		},
		sheetTitle: {
			color: theme.colors.textPrimary,
			fontSize: 18,
			fontWeight: polish ? "600" : "800",
		},
		closeButton: {
			width: 36,
			height: 36,
			borderRadius: 18,
			alignItems: "center",
			justifyContent: "center",
			backgroundColor: theme.colors.mutedSurface,
		},
		sheetContent: { paddingHorizontal: 20, paddingBottom: 16, gap: 16 },
		profileActionRow: { flexDirection: "row", gap: 10 },
		sheetPreviewRow: {
			alignItems: "center",
			gap: 8,
			paddingVertical: 6,
		},
		sheetPreviewAvatar: {
			width: 76,
			height: 76,
			borderRadius: 38,
			backgroundColor: theme.colors.mutedSurface,
			alignItems: "center",
			justifyContent: "center",
			overflow: "hidden",
		},
		sheetPreviewImage: { width: 76, height: 76, borderRadius: 38 },
		sheetPreviewText: { color: theme.colors.textMuted, fontSize: 11, fontWeight: polish ? "500" : "700" },
		avatarSectionRow: {
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "space-between",
		},
		avatarRandomButton: {
			minHeight: 32,
			paddingHorizontal: 12,
			paddingVertical: 6,
			borderRadius: 999,
			borderWidth: 1,
			borderColor: fe.line,
			backgroundColor: fe.paper,
		},
		avatarRandomText: { color: fe.ink, fontSize: 12, fontWeight: "600" },
		avatarSectionTitle: {
			color: theme.colors.textPrimary,
			fontSize: 15,
			fontWeight: polish ? "600" : "800",
		},
		avatarTabs: { flexDirection: "row", alignItems: "flex-end", gap: 12 },
		avatarTab: { paddingBottom: 6, gap: 6 },
		avatarTabText: { color: theme.colors.textMuted, fontSize: 12, fontWeight: polish ? "600" : "800" },
		avatarTabTextActive: { color: theme.colors.textPrimary },
		avatarTabUnderline: { height: 2, borderRadius: 999, backgroundColor: "transparent" },
		avatarTabUnderlineActive: { backgroundColor: fe.blue },
		avatarGrid: {
			flexDirection: "row",
			flexWrap: "wrap",
			justifyContent: "space-between",
			rowGap: 14,
		},
		avatarOption: {
			width: polish ? "23%" : "31%",
			aspectRatio: 1,
			borderRadius: 999,
			alignItems: "center",
			justifyContent: "center",
			borderWidth: 2,
			borderColor: "transparent",
			backgroundColor: theme.colors.mutedSurface,
		},
		avatarOptionSelected: {
			borderColor: fe.blue,
			shadowColor: fe.blue,
			shadowOpacity: theme.mode === "dark" ? 0.34 : 0.20,
			shadowRadius: 12,
			elevation: 7,
		},
		avatarCheck: {
			position: "absolute",
			right: 4,
			bottom: 6,
			width: 24,
			height: 24,
			borderRadius: 12,
			alignItems: "center",
			justifyContent: "center",
			backgroundColor: theme.colors.buttonPrimaryBg,
			borderWidth: 2,
			borderColor: theme.colors.surface,
		},
		sheetFooter: {
			padding: 20,
			paddingTop: 12,
			borderTopWidth: 1,
			borderTopColor: theme.colors.borderSoft,
			backgroundColor: theme.colors.surface,
			gap: 8,
		},
	});
}
