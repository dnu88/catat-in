/**
 * Layar Kelola kategori — tes perilaku inti (gated flag, tambah sub, peringatan mirip).
 */
import React from "react";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { ThemeProvider } from "../src/theme/theme-context";
import { I18nProvider } from "../src/i18n/i18n-context";

const mockCreateSubCategory = jest.fn();

jest.mock("../src/services/category-management", () => ({
  loadHierarchy: jest.fn(async () => [
    { id: "p-food", user_id: "u1", name: "Food & Beverage", type: "expense", parent_id: null, is_default: true },
    { id: "p-groc", user_id: "u1", name: "Groceries", type: "expense", parent_id: null, is_default: true },
    { id: "s-kopi", user_id: "u1", name: "Kopi", type: "expense", parent_id: "p-food", is_default: false },
  ]),
  createSubCategory: (...args: any[]) => mockCreateSubCategory(...args),
  renameCategory: jest.fn(),
  archiveCategory: jest.fn(),
  mergeCategory: jest.fn(),
  countCategoryUsage: jest.fn(async () => 0),
}));

jest.mock("../src/services/currentUser", () => ({
  getCurrentUserId: jest.fn(async () => "u1"),
}));

let mockHierarchyEnabled = true;
jest.mock("../src/config/features", () => ({
  featureFlags: {
    categoryHierarchy: true,
    hasCategoryHierarchyUsers: () => true,
    isCategoryHierarchyUser: () => mockHierarchyEnabled,
  },
}));

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  useFocusEffect: (cb: () => void) => {
    const React = require("react");
    React.useEffect(() => {
      cb();
    }, []);
  },
}));

jest.mock("../src/components/icons/kaswise-icons", () => ({
  KaswiseIcon: () => null,
}));

jest.mock("expo-linear-gradient", () => ({
  LinearGradient: ({ children }: any) => children,
}));

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children }: any) => children,
}));

jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: () => Promise.resolve(null),
  setItem: () => Promise.resolve(),
}));

const renderScreen = () =>
  render(
    <I18nProvider>
      <ThemeProvider>
        <CategoriesManage />
      </ThemeProvider>
    </I18nProvider>,
  );

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CategoriesManage = require("../app/categories-manage").default;

describe("Kelola kategori", () => {
  beforeEach(() => {
    mockHierarchyEnabled = true;
    mockCreateSubCategory.mockReset();
  });

  it("menampilkan induk dan sub milik user", async () => {
    const view = renderScreen();
    await waitFor(() => expect(view.getByTestId("categories-manage-parent-p-food")).toBeTruthy());
    expect(view.getByTestId("categories-manage-sub-s-kopi")).toBeTruthy();
    expect(view.getByTestId("categories-manage-parent-p-groc")).toBeTruthy();
  });

  it("menyembunyikan isi bila flag tidak aktif untuk akun ini", async () => {
    mockHierarchyEnabled = false;
    const view = renderScreen();
    await waitFor(() => expect(view.getByTestId("categories-manage-disabled")).toBeTruthy());
    expect(view.queryByTestId("categories-manage-parent-p-food")).toBeNull();
  });

  it("memberi peringatan saat sub yang dibuat terlalu mirip", async () => {
    mockCreateSubCategory.mockResolvedValue({
      ok: false,
      reason: "duplicate_name",
      duplicateName: "Kopi",
    });
    const view = renderScreen();
    await waitFor(() => expect(view.getByTestId("categories-manage-add-sub-p-food")).toBeTruthy());

    fireEvent.press(view.getByTestId("categories-manage-add-sub-p-food"));
    await waitFor(() => expect(view.getByTestId("categories-manage-name-input")).toBeTruthy());
    fireEvent.changeText(view.getByTestId("categories-manage-name-input"), "Coffee");
    fireEvent.press(view.getByTestId("categories-manage-save"));

    await waitFor(() =>
      expect(view.getByTestId("categories-manage-message").props.children).toBeTruthy(),
    );
    expect(mockCreateSubCategory).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Coffee", parentId: "p-food", type: "expense" }),
    );
  });
});
