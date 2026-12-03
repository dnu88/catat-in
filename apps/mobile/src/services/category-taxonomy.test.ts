import { areCategoryNamesEquivalent } from "./category-taxonomy";

describe("areCategoryNamesEquivalent", () => {
	it("treats two labels of the same built-in category as equivalent", () => {
		expect(areCategoryNamesEquivalent("Makan & Minum", "Food & Beverage")).toBe(true);
		expect(areCategoryNamesEquivalent("Transportasi", "Transport")).toBe(true);
	});

	it("treats the same custom label as equivalent", () => {
		// Manual entry saves the label only, so a custom category must equal itself
		// even though it has no taxonomy id.
		expect(areCategoryNamesEquivalent("Hobi Smoke", "hobi  smoke")).toBe(true);
		expect(areCategoryNamesEquivalent("Kopi Kenangan", "Kopi Kenangan")).toBe(true);
	});

	it("keeps two different custom labels apart", () => {
		expect(areCategoryNamesEquivalent("Hobi Smoke", "Kopi Smoke")).toBe(false);
		expect(areCategoryNamesEquivalent("Hobi", "Kopi")).toBe(false);
	});

	it("does not equate a custom label with a built-in category sharing a word", () => {
		expect(areCategoryNamesEquivalent("Coffee Shop", "Coffee")).toBe(false);
		expect(areCategoryNamesEquivalent("Belanja Online", "Belanja Pribadi")).toBe(false);
	});

	it("returns false for empty input", () => {
		expect(areCategoryNamesEquivalent("", "Hobi")).toBe(false);
		expect(areCategoryNamesEquivalent(null, null)).toBe(false);
		expect(areCategoryNamesEquivalent(undefined, "Hobi")).toBe(false);
	});
});
