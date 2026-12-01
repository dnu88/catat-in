import {
	analyzeReceiptImage,
	getApiBaseUrl,
	getReceiptAuthSession,
	receiptExtractionToDraft,
	receiptExtractionToDrafts,
	receiptItemLines,
	reconcileReceipt,
	uploadReceiptImage,
} from "./receipt-intake";

describe("receipt intake helpers", () => {
	it("defaults API base URL to the production API", () => {
		expect(getApiBaseUrl()).toBe("https://api.kaswise.com");
	});

	it("normalizes a readable receipt extraction into an expense draft", () => {
		expect(
			receiptExtractionToDraft({
				total_amount: 125000,
				merchant: "RM Sederhana",
				date: "2026-06-01",
				category: "Makan & Minum",
				confidence: 0.91,
			}),
		).toEqual({
			amount: 125000,
			transactionType: "expense",
			category: "Makan & Minum",
			description: "Struk RM Sederhana",
			merchant: "RM Sederhana",
			date: "2026-06-01",
			confidence: 0.91,
			reviewRequired: false,
		});
	});

	it("creates one draft per receipt item and adjusts total to match receipt", () => {
		const drafts = receiptExtractionToDrafts({
			total_amount: 53000,
			merchant: "Indomaret",
			date: "2026-06-01",
			category: "Belanja Bulanan",
			confidence: 0.9,
			items: [
				{ name: "AQUA 600ML", qty: 2, price: 5000 },
				{ name: "SABUN LIFEBUOY", price: 18000 },
				{ name: "OBH COMBI", price: 25000 },
			],
		});

		expect(drafts).toHaveLength(3);
		expect(drafts.map((draft) => draft.amount)).toEqual([10000, 18000, 25000]);
		expect(drafts.map((draft) => draft.category)).toEqual([
			"Makan & Minum",
			"Belanja Bulanan",
			"Kesehatan",
		]);
		expect(drafts[0]).toMatchObject({
			description: "AQUA 600ML",
			quantity: 2,
			merchant: "Indomaret",
			date: "2026-06-01",
		});
	});

	it("returns null when receipt extraction has no valid amount", () => {
		expect(receiptExtractionToDraft({ total_amount: null })).toBeNull();
	});

	it("refreshes the auth session before receipt analysis when the cached session is empty", async () => {
		const refreshedSession = { access_token: "fresh-token" };
		const getSession = jest.fn(async () => ({ data: { session: null } }));
		const refreshSession = jest.fn(async () => ({ data: { session: refreshedSession } }));

		await expect(
			getReceiptAuthSession({ auth: { getSession, refreshSession } } as never),
		).resolves.toBe(refreshedSession);
		expect(refreshSession).toHaveBeenCalledTimes(1);
	});

	it.each(["ocr", "upload"])("does not start %s if the scan was canceled while reading the photo", async (operation) => {
		let current = true;
		const upload = jest.fn();
		const fetch = jest.spyOn(global, "fetch").mockResolvedValue({
			ok: true,
			blob: async () => {
				current = false;
				return new Blob(["image"], { type: "image/jpeg" });
			},
		} as Response);
		const supabase = {
			auth: { getSession: async () => ({ data: { session: { access_token: "token" } } }) },
			storage: { from: () => ({ upload }) },
		} as never;
		const photo = { uri: "file:///receipt.jpg", mimeType: "image/jpeg" };
		try {
			const request = operation === "ocr"
				? analyzeReceiptImage(supabase, photo, null, () => current)
				: uploadReceiptImage(supabase, "user-1", photo, () => current);
			await expect(request).rejects.toThrow("Receipt scan canceled");
			expect(fetch).toHaveBeenCalledTimes(1);
			expect(upload).not.toHaveBeenCalled();
		} finally {
			fetch.mockRestore();
		}
	});

	it("rejects unsupported receipt upload MIME types before storage upload", async () => {
		const upload = jest.fn();
		const originalFetch = global.fetch;
		global.fetch = jest.fn(async () => ({
			ok: true,
			blob: async () => new Blob(["not an image"], { type: "text/plain" }),
		})) as unknown as typeof fetch;

		await expect(
			uploadReceiptImage(
				{ storage: { from: () => ({ upload }) } } as never,
				"user-1",
				{ uri: "file:///bad.txt", fileName: "bad.txt", mimeType: "text/plain" },
			),
		).rejects.toThrow(/Format struk/);
		expect(upload).not.toHaveBeenCalled();
		global.fetch = originalFetch;
	});
	it("sends receipt analysis as a typed multipart file and keeps backend details", async () => {
		const originalFetch = global.fetch;
		global.fetch = jest
			.fn()
			.mockResolvedValueOnce({
				ok: true,
				blob: async () => new Blob(["image"], { type: "" }),
			})
			.mockResolvedValueOnce({
				ok: false,
				json: async () => ({ detail: "Format file tidak didukung." }),
			}) as unknown as typeof fetch;

		await expect(
			analyzeReceiptImage(
				{ auth: { getSession: async () => ({ data: { session: { access_token: "token" } } }) } } as never,
				{ uri: "file:///receipt", fileName: "receipt.png", mimeType: "image/png" },
			),
		).rejects.toThrow("Format file tidak didukung.");

		const apiRequest = (global.fetch as jest.Mock).mock.calls[1][1];
		const file = (apiRequest.body as FormData).get("file") as File;
		expect(file.type).toBe("image/png");
		expect(file.name).toBe("receipt.png");
		global.fetch = originalFetch;
	});

});

describe("reconcileReceipt", () => {
	it("reports an exactly reconciled receipt", () => {
		const reconciliation = reconcileReceipt({
			total_amount: 53000,
			merchant: "Indomaret",
			items: [
				{ name: "AQUA 600ML", qty: 2, price: 5000 },
				{ name: "SABUN LIFEBUOY", price: 18000 },
				{ name: "OBH COMBI", price: 25000 },
			],
		});

		expect(reconciliation).toEqual({
			total: 53000,
			itemsSubtotal: 53000,
			discrepancy: 0,
			reconciled: true,
			hasItems: true,
		});
	});

	it("reports the real discrepancy instead of absorbing it into one item", () => {
		const extraction = {
			total_amount: 100000,
			merchant: "Indomaret",
			items: [
				{ name: "Kopi", price: 30000 },
				{ name: "Roti", price: 40000 },
			],
		};

		const reconciliation = reconcileReceipt(extraction);
		expect(reconciliation.total).toBe(100000);
		expect(reconciliation.itemsSubtotal).toBe(70000);
		expect(reconciliation.discrepancy).toBe(30000);
		expect(reconciliation.reconciled).toBe(false);
		expect(reconciliation.hasItems).toBe(true);

		// The printed lines themselves are untouched: the largest item is not
		// silently inflated to hide the missing 30000.
		expect(receiptItemLines(extraction).map((line) => line.amount)).toEqual([
			30000, 40000,
		]);
	});

	it("ignores the total for a total-less items-only receipt", () => {
		const reconciliation = reconcileReceipt({
			total_amount: null,
			items: [{ name: "Kopi", price: 15000 }],
		});
		expect(reconciliation.total).toBeNull();
		expect(reconciliation.itemsSubtotal).toBe(15000);
		expect(reconciliation.discrepancy).toBe(0);
		expect(reconciliation.reconciled).toBe(false);
		expect(reconciliation.hasItems).toBe(true);
	});

	it("reports no items when only a total is readable", () => {
		const reconciliation = reconcileReceipt({ total_amount: 125000 });
		expect(reconciliation.total).toBe(125000);
		expect(reconciliation.itemsSubtotal).toBe(0);
		expect(reconciliation.hasItems).toBe(false);
		expect(reconciliation.reconciled).toBe(false);
	});

	it("keeps the legacy draft path absorbing while reconciliation stays honest", () => {
		const extraction = {
			total_amount: 100000,
			merchant: "Indomaret",
			items: [
				{ name: "Kopi", price: 30000 },
				{ name: "Roti", price: 40000 },
			],
		};

		// Legacy caller still receives a reconciled (adjusted) set...
		const legacyAmounts = receiptExtractionToDrafts(extraction).map(
			(draft) => draft.amount,
		);
		expect(legacyAmounts.reduce((sum, amount) => sum + amount, 0)).toBe(100000);
		// ...while the honest reconciliation reports the printed subtotal.
		expect(reconcileReceipt(extraction).itemsSubtotal).toBe(70000);
	});
});
