import {
  buildCategoryTree,
  canDeleteCategory,
  findSimilarCategory,
  MAX_SUB_CATEGORIES_PER_USER,
  nameDistance,
  resolveCategoryRootId,
  validateSubCategory,
  type CategoryNode,
} from "./category-hierarchy";

const base = { user_id: "user-1", type: "expense" as const };

const categories: CategoryNode[] = [
  { ...base, id: "parent-food", name: "Food & Beverage", is_default: true },
  { ...base, id: "parent-groceries", name: "Groceries", is_default: true },
  { ...base, id: "parent-salary", name: "Salary", type: "income", is_default: true },
  { ...base, id: "sub-coffee", name: "Kopi", parent_id: "parent-food" },
  { ...base, id: "sub-eat-out", name: "Makan di luar", parent_id: "parent-food" },
  { ...base, id: "sub-cat-food", name: "Pakan kucing", parent_id: "parent-groceries" },
  { ...base, id: "sub-archived", name: "Coffe lama", parent_id: "parent-food", is_archived: true },
];

describe("pohon kategori", () => {
  test("buildCategoryTree hanya menampilkan induk aktif + anaknya", () => {
    const tree = buildCategoryTree(categories);
    expect(tree.map((node) => node.id).sort()).toEqual([
      "parent-food",
      "parent-groceries",
      "parent-salary",
    ]);
    const food = tree.find((node) => node.id === "parent-food")!;
    expect(food.children.map((child) => child.id)).toEqual(["sub-coffee", "sub-eat-out"]);
    // sub terarsip tidak muncul
    expect(food.children.some((child) => child.id === "sub-archived")).toBe(false);
  });

  test("resolveCategoryRootId menurunkan induk dari sub, dan induk dari dirinya sendiri", () => {
    expect(resolveCategoryRootId("sub-coffee", categories)).toBe("parent-food");
    expect(resolveCategoryRootId("parent-food", categories)).toBe("parent-food");
    expect(resolveCategoryRootId(null, categories)).toBeNull();
    // id tidak dikenal → null (tidak menebak)
    expect(resolveCategoryRootId("unknown", categories)).toBeNull();
  });
});

describe("validasi sub baru", () => {
  const baseInput = {
    parentId: "parent-food",
    type: "expense" as const,
    categories,
    userId: "user-1",
  };

  test("sub baru yang sah diterima", () => {
    const result = validateSubCategory({ ...baseInput, name: "Pesan antar" });
    expect(result.ok).toBe(true);
  });

  test("induk wajib dipilih", () => {
    const result = validateSubCategory({ ...baseInput, name: "Kopi susu", parentId: null });
    expect(result).toEqual({ ok: false, reason: "missing_parent" });
  });

  test("tidak boleh menyelipkan sub di bawah sub (maks 2 tingkat)", () => {
    const result = validateSubCategory({
      ...baseInput,
      name: "Latte",
      parentId: "sub-coffee",
    });
    expect(result).toEqual({ ok: false, reason: "parent_is_sub" });
  });

  test("nama pendek yang berbeda makna tidak dianggap mirip", () => {
    // Regresi smoke: membuat "Roti" ditolak karena dianggap mirip "Kopi"
    // (jarak Levenshtein 2 pada nama 4 huruf).
    const result = validateSubCategory({ ...baseInput, name: "Roti" });
    expect(result.ok).toBe(true);
  });

  test("kemiripan id/en dan typo kecil ditolak dengan saran yang ada", () => {
    const equivalent = validateSubCategory({ ...baseInput, name: "Coffee" });
    expect(equivalent.ok).toBe(false);
    if (!equivalent.ok) {
      expect(equivalent.reason).toBe("duplicate_name");
      expect(equivalent.duplicate?.id).toBe("sub-coffee");
    }
    const typo = validateSubCategory({ ...baseInput, name: "Kopii" });
    expect(typo.ok).toBe(false);
  });

  test("guard tipe: sub pemasukan tidak boleh di bawah induk pengeluaran", () => {
    const result = validateSubCategory({
      ...baseInput,
      name: "Gaji sampingan",
      type: "income",
      parentId: "parent-food",
    });
    expect(result).toEqual({ ok: false, reason: "type_mismatch" });
  });

  test("batas 50 sub aktif per user dan peringatan di 40", () => {
    const many: CategoryNode[] = [
      { ...base, id: "parent-food", name: "Food & Beverage", is_default: true },
      ...Array.from({ length: 40 }, (_, index) => ({
        ...base,
        id: `sub-${index}`,
        name: `Sub ${index}`,
        parent_id: "parent-food",
      })),
    ];
    const warning = validateSubCategory({ ...baseInput, categories: many, name: "Sub baru" });
    expect(warning.ok).toBe(true);
    if (warning.ok) expect(warning.warning).toContain("41");

    const full: CategoryNode[] = [
      ...many,
      ...Array.from({ length: MAX_SUB_CATEGORIES_PER_USER - 40 }, (_, index) => ({
        ...base,
        id: `extra-${index}`,
        name: `Extra ${index}`,
        parent_id: "parent-food",
      })),
    ];
    const blocked = validateSubCategory({ ...baseInput, categories: full, name: "Sub terakhir" });
    expect(blocked).toEqual({ ok: false, reason: "limit_reached" });
  });
});

describe("kemiripan nama & hapus", () => {
  test("nameDistance <= 2 untuk typo kecil", () => {
    expect(nameDistance("Kopi", "Kopi")).toBe(0);
    expect(nameDistance("Kopi", "Kopii")).toBe(1);
    expect(nameDistance("Makan di luar", "makan diluar")).toBeLessThanOrEqual(2);
  });

  test("findSimilarCategory mengembalikan kandidat terdekat", () => {
    expect(findSimilarCategory("Coffee", categories)?.id).toBe("sub-coffee");
    expect(findSimilarCategory("Transport", categories)).toBeNull();
  });

  test("hapus hanya boleh kalau tidak dipakai transaksi dan tidak punya sub", () => {
    expect(canDeleteCategory({ categoryId: "sub-coffee", transactionsUsing: 32 })).toEqual({
      allowed: false,
      reason: "Dipakai 32 transaksi — pakai Arsipkan atau Gabungkan.",
    });
    expect(canDeleteCategory({ categoryId: "parent-food", transactionsUsing: 0, childCount: 2 }).allowed).toBe(false);
    expect(canDeleteCategory({ categoryId: "sub-kosong", transactionsUsing: 0 }).allowed).toBe(true);
  });
});
