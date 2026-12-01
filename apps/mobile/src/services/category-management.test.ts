import {
  archiveCategory,
  countCategoryUsage,
  createSubCategory,
  mergeCategory,
  renameCategory,
} from "./category-management";
import { supabase } from "../lib/supabase";

jest.mock("../lib/supabase", () => {
  const builder = () => {
    const chain: Record<string, unknown> = {};
    chain.eq = jest.fn(() => chain);
    chain.select = jest.fn(() => chain);
    chain.single = jest.fn(async () => ({ data: { id: "row" }, error: null }));
    chain.insert = jest.fn(() => chain);
    chain.update = jest.fn(() => chain);
    chain.delete = jest.fn(() => chain);
    return chain;
  };
  return {
    supabase: {
      from: jest.fn(() => builder()),
      auth: { getUser: jest.fn(async () => ({ data: { user: { id: "user-1" } } })) },
    },
  };
});

jest.mock("./categories", () => ({
  listCategories: jest.fn(async () => [
    { id: "parent-food", user_id: "user-1", name: "Food & Beverage", type: "expense", parent_id: null, is_default: true },
    { id: "parent-groceries", user_id: "user-1", name: "Groceries", type: "expense", parent_id: null, is_default: true },
    { id: "sub-coffee", user_id: "user-1", name: "Kopi", type: "expense", parent_id: "parent-food" },
  ]),
}));

jest.mock("./currentUser", () => ({
  getCurrentUserId: jest.fn(async () => "user-1"),
}));

const categories = [
  { id: "parent-food", user_id: "user-1", name: "Food & Beverage", type: "expense" as const, parent_id: null, is_default: true },
  { id: "parent-groceries", user_id: "user-1", name: "Groceries", type: "expense" as const, parent_id: null, is_default: true },
  { id: "sub-coffee", user_id: "user-1", name: "Kopi", type: "expense" as const, parent_id: "parent-food" },
];

describe("kelola kategori", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("membuat sub menolak nama mirip dan menyebut duplikatnya", async () => {
    const result = await createSubCategory({
      name: "Coffee",
      parentId: "parent-food",
      type: "expense",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("duplicate_name");
      expect(result.duplicateName).toBe("Kopi");
    }
  });

  test("membuat sub menolak induk yang salah tipe", async () => {
    const result = await createSubCategory({
      name: "Gaji sampingan",
      parentId: "parent-food",
      type: "income",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("type_mismatch");
  });

  test("ganti nama menolak bentrok dengan saudara", async () => {
    const result = await renameCategory("sub-coffee", "Kopi", categories as never);
    // mengganti dengan namanya sendiri bukan duplikat → diterima
    expect(result.ok).toBe(true);

    const clash = await renameCategory("sub-coffee", "Food & Beverage", categories as never);
    expect(clash.ok).toBe(false);
  });

  test("arsip ditolak bila induk masih punya sub", async () => {
    const result = await archiveCategory("parent-food", categories as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("sub");
  });

  test("gabung memindahkan referensi lalu mengarsipkan sumber", async () => {
    const update = jest.fn();
    (supabase.from as jest.Mock).mockImplementation((table: string) => {
      const chain: Record<string, unknown> = {};
      chain.eq = jest.fn((column: string) => {
        update({ table, column });
        return chain;
      });
      chain.select = jest.fn(() => chain);
      chain.single = jest.fn(async () => ({ data: { id: "x" }, error: null }));
      chain.update = jest.fn(() => chain);
      return chain;
    });

    const result = await mergeCategory({
      sourceId: "sub-coffee",
      targetId: "parent-food",
      categories: categories as never,
    });
    expect(result.ok).toBe(true);
    expect(update).toHaveBeenCalledWith({ table: "transactions", column: "category_id" });
    expect(update).toHaveBeenCalledWith({ table: "merchant_category_rules", column: "category_id" });
    expect(update).toHaveBeenCalledWith({ table: "budget_envelopes", column: "parent_category_id" });
  });

  test("gabung menolak lintas tipe", async () => {
    const result = await mergeCategory({
      sourceId: "sub-coffee",
      targetId: "parent-food",
      categories: [
        ...categories,
        { id: "parent-salary", user_id: "user-1", name: "Salary", type: "income" as const, parent_id: null, is_default: true },
      ] as never,
    });
    expect(result.ok).toBe(true);
    const mismatch = await mergeCategory({
      sourceId: "sub-coffee",
      targetId: "parent-salary",
      categories: [
        ...categories,
        { id: "parent-salary", user_id: "user-1", name: "Salary", type: "income" as const, parent_id: null, is_default: true },
      ] as never,
    });
    expect(mismatch.ok).toBe(false);
  });

  test("hitungan pemakaian dibaca dari transaksi", async () => {
    (supabase.from as jest.Mock).mockImplementation(() => {
      const chain: Record<string, unknown> = {};
      chain.select = jest.fn(() => chain);
      chain.eq = jest.fn(async () => ({ count: 7, error: null }));
      return chain;
    });
    await expect(countCategoryUsage("sub-coffee")).resolves.toBe(7);
  });
});
