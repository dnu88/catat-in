import { useCallback, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import { SafeAreaView } from "react-native-safe-area-context";

import { KaswiseIcon } from "../src/components/icons/kaswise-icons";
import { featureFlags } from "../src/config/features";
import { useI18n } from "../src/i18n/i18n-context";
import { useTheme } from "../src/theme/theme-context";
import { financeEditorial as fe } from "../src/theme/finance-editorial";
import { getCurrentUserId } from "../src/services/currentUser";
import type { Category } from "../src/services/categories";
import {
  archiveCategory,
  countCategoryUsage,
  createSubCategory,
  loadHierarchy,
  mergeCategory,
  renameCategory,
} from "../src/services/category-management";
import { getLocalizedCategoryName } from "../src/services/category-taxonomy";

type ActionKind = "rename" | "archive" | "merge" | "create" | null;

const REASON_COPY: Record<string, { id: string; en: string }> = {
  empty_name: { id: "Nama tidak boleh kosong.", en: "Name cannot be empty." },
  duplicate_name: {
    id: "Nama terlalu mirip dengan yang sudah ada.",
    en: "This name is too similar to an existing one.",
  },
  missing_parent: { id: "Pilih induk dulu.", en: "Pick a parent first." },
  parent_is_sub: {
    id: "Kategori hanya boleh dua tingkat (induk → sub).",
    en: "Categories are limited to two levels (parent → sub).",
  },
  type_mismatch: {
    id: "Tipe sub harus sama dengan induknya.",
    en: "A sub must have the same type as its parent.",
  },
  limit_reached: {
    id: "Batas 50 sub per akun sudah tercapai.",
    en: "You reached the 50-sub limit.",
  },
  not_found: { id: "Kategori tidak ditemukan.", en: "Category not found." },
  same_target: { id: "Pilih kategori lain.", en: "Pick a different category." },
  blocked: { id: "Kategori ini belum bisa diarsipkan.", en: "This category cannot be archived yet." },
};

export default function CategoriesManageScreen() {
  const router = useRouter();
  const { theme } = useTheme();
  const { language } = useI18n();
  const isEn = language === "en";

  const [loading, setLoading] = useState(true);
  const [enabled, setEnabled] = useState(false);
  const [categories, setCategories] = useState<Category[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [action, setAction] = useState<ActionKind>(null);
  const [target, setTarget] = useState<Category | null>(null);
  const [parentForNew, setParentForNew] = useState<Category | null>(null);
  const [nameInput, setNameInput] = useState("");
  const [mergeTargetId, setMergeTargetId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const userId = await getCurrentUserId();
      const allowed = featureFlags.isCategoryHierarchyUser(userId);
      setEnabled(allowed);
      if (allowed) setCategories(await loadHierarchy(userId));
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const parents = useMemo(
    () => categories.filter((category) => !category.parent_id && !category.is_archived),
    [categories],
  );

  const childrenOf = useCallback(
    (parentId: string) =>
      categories.filter((category) => category.parent_id === parentId && !category.is_archived),
    [categories],
  );

  const label = (category: Category) =>
    category.is_default === false
      ? category.name
      : getLocalizedCategoryName(category.name, isEn ? "en" : "id");

  const closeModal = () => {
    setAction(null);
    setTarget(null);
    setParentForNew(null);
    setNameInput("");
    setMergeTargetId(null);
  };

  const reasonText = (reason: string, duplicateName?: string) => {
    if (reason === "duplicate_name" && duplicateName) {
      return isEn
        ? `Already exists: “${duplicateName}”. Use that one instead?`
        : `Sudah ada “${duplicateName}”. Pakai yang itu saja?`;
    }
    const copy = REASON_COPY[reason];
    return copy ? (isEn ? copy.en : copy.id) : reason;
  };

  const handleCreate = async () => {
    if (!parentForNew) return;
    setSaving(true);
    try {
      const result = await createSubCategory({
        name: nameInput,
        parentId: parentForNew.id,
        type: (parentForNew.type as "income" | "expense") ?? "expense",
      });
      if (!result.ok) {
        setMessage(reasonText(result.reason, result.duplicateName));
        return;
      }
      closeModal();
      setMessage(isEn ? "Sub category created." : "Sub kategori dibuat.");
      await load();
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleRename = async () => {
    if (!target) return;
    setSaving(true);
    try {
      const result = await renameCategory(target.id, nameInput, categories);
      if (!result.ok) {
        setMessage(reasonText(result.reason, result.duplicateName));
        return;
      }
      closeModal();
      await load();
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleArchive = async () => {
    if (!target) return;
    setSaving(true);
    try {
      const used = await countCategoryUsage(target.id);
      if (used > 0) {
        setMessage(
          isEn
            ? `Used by ${used} transactions. Archive hides it from the picker but keeps the data — or merge it into another category.`
            : `Dipakai ${used} transaksi. Arsip menyembunyikannya dari daftar pilihan tapi data tetap — atau gabungkan ke kategori lain.`,
        );
      }
      const result = await archiveCategory(target.id, categories);
      if (!result.ok) {
        setMessage(reasonText(result.reason));
        return;
      }
      closeModal();
      await load();
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleMerge = async () => {
    if (!target || !mergeTargetId) return;
    setSaving(true);
    try {
      const result = await mergeCategory({
        sourceId: target.id,
        targetId: mergeTargetId,
        categories,
      });
      if (!result.ok) {
        setMessage(reasonText(result.reason));
        return;
      }
      closeModal();
      await load();
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: fe.paper }} edges={["top"]}>
      <ScrollView contentContainerStyle={{ paddingBottom: 32 }} showsVerticalScrollIndicator={false}>
        <LinearGradient
          colors={[fe.navySurface, fe.blueDeep, fe.blueBright]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 24, borderBottomLeftRadius: 34, borderBottomRightRadius: 34 }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Pressable
              testID="categories-manage-back"
              accessibilityRole="button"
              accessibilityLabel={isEn ? "Back" : "Kembali"}
              onPress={() => router.back()}
              style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: "rgba(255,255,255,.14)", alignItems: "center", justifyContent: "center" }}
            >
              <KaswiseIcon name="back" color={fe.white} size={16} />
            </Pressable>
            <Text style={{ color: fe.white, fontSize: 24, fontWeight: "800", letterSpacing: -0.5 }}>
              {isEn ? "Manage categories" : "Kelola kategori"}
            </Text>
          </View>
          <Text style={{ color: "rgba(255,255,255,.74)", fontSize: 13, marginTop: 6 }}>
            {isEn
              ? "Kaswise parents stay fixed. Add your own sub-categories underneath."
              : "Induk Kaswise tetap. Tambahkan sub-kategori milikmu di bawahnya."}
          </Text>
        </LinearGradient>

        <View style={{ padding: 16, gap: 10 }}>
          {loading ? (
            <View style={{ paddingVertical: 40, alignItems: "center" }}>
              <ActivityIndicator color={fe.blueDeep} />
            </View>
          ) : !enabled ? (
            <View testID="categories-manage-disabled" style={{ backgroundColor: fe.white, borderRadius: 22, padding: 18 }}>
              <Text style={{ fontWeight: "800", fontSize: 15, color: fe.ink }}>
                {isEn ? "Not enabled for this account" : "Belum aktif untuk akun ini"}
              </Text>
              <Text style={{ marginTop: 6, fontSize: 12.5, color: fe.textSecondary, lineHeight: 1.5 }}>
                {isEn
                  ? "Two-level categories are rolling out gradually. Your categories keep working as before."
                  : "Kategori dua tingkat dirilis bertahap. Kategori kamu tetap berjalan seperti biasa."}
              </Text>
            </View>
          ) : (
            <>
              {message ? (
                <Pressable
                  testID="categories-manage-message"
                  onPress={() => setMessage(null)}
                  style={{ backgroundColor: "#FFF7ED", borderWidth: 1, borderColor: "rgba(138,75,8,.2)", borderRadius: 16, padding: 12 }}
                >
                  <Text style={{ color: "#6B4A16", fontSize: 12.5, lineHeight: 1.45 }}>{message}</Text>
                </Pressable>
              ) : null}

              {parents.map((parent) => {
                const children = childrenOf(parent.id);
                return (
                  <View
                    key={parent.id}
                    testID={`categories-manage-parent-${parent.id}`}
                    style={{ backgroundColor: fe.white, borderRadius: 22, padding: 14 }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingBottom: 8 }}>
                      <View style={{ width: 36, height: 36, borderRadius: 14, backgroundColor: "rgba(40,93,153,.12)", alignItems: "center", justifyContent: "center" }}>
                        <KaswiseIcon name={(parent.icon as never) ?? "tag"} color="#285D99" size={18} />
                      </View>
                      <Text style={{ flex: 1, fontSize: 14, fontWeight: "700", color: fe.ink }}>{label(parent)}</Text>
                      <Text style={{ fontSize: 10, fontWeight: "800", color: fe.textMuted, textTransform: "uppercase" }}>
                        {isEn ? "Parent" : "Induk"}
                      </Text>
                    </View>

                    {children.map((child) => (
                      <View
                        key={child.id}
                        testID={`categories-manage-sub-${child.id}`}
                        style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10, borderTopWidth: 1, borderTopColor: fe.line }}
                      >
                        <View style={{ width: 30, height: 30, borderRadius: 12, backgroundColor: "rgba(40,93,153,.10)", alignItems: "center", justifyContent: "center" }}>
                          <KaswiseIcon name={(child.icon as never) ?? "tag"} color="#285D99" size={15} />
                        </View>
                        <Text style={{ flex: 1, fontSize: 13.5, fontWeight: "600", color: fe.ink }}>{child.name}</Text>
                        <Pressable
                          testID={`categories-manage-actions-${child.id}`}
                          accessibilityRole="button"
                          accessibilityLabel={isEn ? `Actions for ${child.name}` : `Aksi untuk ${child.name}`}
                          onPress={() => {
                            setTarget(child);
                            setAction("rename");
                            setNameInput(child.name);
                          }}
                          style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: fe.line }}
                        >
                          <Text style={{ fontSize: 11, fontWeight: "800", color: fe.ink }}>···</Text>
                        </Pressable>
                      </View>
                    ))}

                    <Pressable
                      testID={`categories-manage-add-sub-${parent.id}`}
                      accessibilityRole="button"
                      accessibilityLabel={isEn ? `Add sub under ${label(parent)}` : `Tambah sub di ${label(parent)}`}
                      onPress={() => {
                        setParentForNew(parent);
                        setAction("create");
                        setNameInput("");
                      }}
                      style={{ marginTop: 8, borderRadius: 999, borderWidth: 1, borderColor: fe.line, paddingVertical: 9, alignItems: "center" }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: "800", color: fe.blueDeep }}>
                        {isEn ? "+ Add sub-category" : "+ Tambah sub-kategori"}
                      </Text>
                    </Pressable>
                  </View>
                );
              })}

              <Text style={{ fontSize: 11.5, color: fe.textMuted, lineHeight: 1.5, paddingHorizontal: 4 }}>
                {isEn
                  ? "No permanent delete: categories used by transactions can only be archived or merged (transactions move to the parent/target)."
                  : "Tidak ada hapus permanen: kategori yang dipakai transaksi hanya bisa diarsipkan atau digabung (transaksinya pindah ke induk/target)."}
              </Text>
            </>
          )}
        </View>
      </ScrollView>

      <Modal visible={action !== null} transparent animationType="slide" onRequestClose={closeModal}>
        <View style={{ flex: 1, backgroundColor: "rgba(6,10,28,.34)", justifyContent: "flex-end" }}>
          <View
            testID="categories-manage-sheet"
            style={{ backgroundColor: fe.paper, borderTopLeftRadius: 26, borderTopRightRadius: 26, padding: 16, gap: 10, maxHeight: "80%" }}
          >
            <Text style={{ fontSize: 18, fontWeight: "800", color: fe.ink }}>
              {action === "create"
                ? isEn
                  ? `New sub under ${parentForNew ? label(parentForNew) : ""}`
                  : `Sub baru di ${parentForNew ? label(parentForNew) : ""}`
                : target?.name ?? ""}
            </Text>

            {action === "create" || action === "rename" ? (
              <>
                <TextInput
                  testID="categories-manage-name-input"
                  value={nameInput}
                  onChangeText={setNameInput}
                  placeholder={isEn ? "Sub-category name" : "Nama sub-kategori"}
                  placeholderTextColor={fe.textMuted}
                  style={{ backgroundColor: fe.white, borderRadius: 14, borderWidth: 1, borderColor: fe.line, paddingHorizontal: 14, height: 50, fontSize: 15, color: fe.ink }}
                />
                <Pressable
                  testID="categories-manage-save"
                  disabled={saving}
                  onPress={() => void (action === "create" ? handleCreate() : handleRename())}
                  style={{ backgroundColor: fe.navy, borderRadius: 999, height: 50, alignItems: "center", justifyContent: "center", opacity: saving ? 0.6 : 1 }}
                >
                  <Text style={{ color: fe.white, fontWeight: "800", fontSize: 14 }}>
                    {saving ? (isEn ? "Saving…" : "Menyimpan…") : isEn ? "Save" : "Simpan"}
                  </Text>
                </Pressable>
                {action === "rename" && target ? (
                  <View style={{ gap: 8, marginTop: 4 }}>
                    <Pressable
                      testID="categories-manage-archive"
                      onPress={() => void handleArchive()}
                      style={{ borderWidth: 1, borderColor: fe.line, borderRadius: 999, height: 46, alignItems: "center", justifyContent: "center" }}
                    >
                      <Text style={{ fontWeight: "700", color: fe.ink, fontSize: 13 }}>
                        {isEn ? "Archive (keep data)" : "Arsipkan (data tetap)"}
                      </Text>
                    </Pressable>
                    <Text style={{ fontSize: 11, fontWeight: "800", color: fe.textMuted, textTransform: "uppercase" }}>
                      {isEn ? "Merge into…" : "Gabungkan ke…"}
                    </Text>
                    {categories
                      .filter(
                        (candidate) =>
                          candidate.id !== target.id &&
                          !candidate.is_archived &&
                          (candidate.parent_id === target.parent_id ||
                            candidate.id === target.parent_id),
                      )
                      .map((candidate) => (
                        <Pressable
                          key={candidate.id}
                          testID={`categories-manage-merge-${candidate.id}`}
                          onPress={() => setMergeTargetId(candidate.id)}
                          style={{
                            borderRadius: 12,
                            paddingVertical: 10,
                            paddingHorizontal: 12,
                            borderWidth: 1,
                            borderColor: mergeTargetId === candidate.id ? fe.blueBright : fe.line,
                            backgroundColor: mergeTargetId === candidate.id ? "rgba(23,139,208,.08)" : fe.white,
                          }}
                        >
                          <Text style={{ fontSize: 13, fontWeight: "600", color: fe.ink }}>{candidate.name}</Text>
                        </Pressable>
                      ))}
                    <Pressable
                      testID="categories-manage-merge-confirm"
                      disabled={!mergeTargetId || saving}
                      onPress={() => void handleMerge()}
                      style={{ backgroundColor: fe.navySurface, borderRadius: 999, height: 46, alignItems: "center", justifyContent: "center", opacity: mergeTargetId ? 1 : 0.4 }}
                    >
                      <Text style={{ color: fe.white, fontWeight: "800", fontSize: 13 }}>
                        {isEn ? "Merge" : "Gabungkan"}
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
              </>
            ) : null}

            <Pressable onPress={closeModal} style={{ height: 44, alignItems: "center", justifyContent: "center" }}>
              <Text style={{ color: fe.textSecondary, fontWeight: "700" }}>{isEn ? "Cancel" : "Batal"}</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}
