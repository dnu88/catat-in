import type { CategoryCreate } from './categories';

export type AppLanguage = 'id' | 'en';
export type CategoryCanonicalId =
  | 'food_beverage'
  | 'household_personal_care'
  | 'groceries'
  | 'personal_shopping'
  | 'transport'
  | 'bills'
  | 'credit_card'
  | 'health'
  | 'entertainment'
  | 'education'
  | 'investment'
  | 'sport'
  | 'gifts_donations'
  | 'other_expenses'
  | 'salary'
  | 'bonus'
  | 'freelance';

export type CategoryDefinition = {
  id: CategoryCanonicalId;
  labels: Record<AppLanguage, string>;
  helper: Record<AppLanguage, string>;
  icon: string;
  type: 'income' | 'expense';
  aliases: string[];
};

export const categoryDefinitions: CategoryDefinition[] = [
  {
    id: 'food_beverage',
    labels: { id: 'Makan & Minum', en: 'Food & Beverage' },
    helper: {
      id: 'Siap makan/minum, restoran, kopi, delivery.',
      en: 'Ready-to-eat/drink, restaurants, coffee, delivery.',
    },
    icon: 'food',
    type: 'expense',
    aliases: ['food', 'food beverage', 'food and beverage', 'fnb', 'f&b', 'makanan', 'makanan minuman', 'makanan & minuman', 'makan', 'makan minum', 'makan & minum', 'makan dan minum', 'kuliner'],
  },
  {
    id: 'household_personal_care',
    labels: { id: 'Kebutuhan Rumah & Pribadi', en: 'Household & Personal Care' },
    helper: {
      id: 'Stok rumah, toiletries, skincare, dan kebutuhan harian.',
      en: 'Household stock, toiletries, skincare, and daily essentials.',
    },
    icon: 'basket',
    type: 'expense',
    aliases: ['household', 'rumah tangga', 'personal care', 'personal_care', 'self care'],
  },
  {
    id: 'groceries',
    labels: { id: 'Belanja Bulanan', en: 'Groceries' },
    helper: {
      id: 'Bahan dapur, stok rumah, minimarket.',
      en: 'Kitchen supplies, household stock, minimarket.',
    },
    icon: 'groceries',
    type: 'expense',
    aliases: ['groceries', 'grocery', 'belanja bulanan', 'kebutuhan harian', 'kebutuhan rumah', 'stok rumah', 'sembako', 'bahan pokok', 'supermarket', 'minimarket'],
  },
  {
    id: 'personal_shopping',
    labels: { id: 'Belanja Pribadi', en: 'Personal Shopping' },
    helper: {
      id: 'Baju, skincare, gadget kecil, marketplace.',
      en: 'Clothes, skincare, small gadgets, marketplace.',
    },
    icon: 'tag',
    type: 'expense',
    aliases: ['belanja pribadi', 'personal shopping', 'shopping', 'belanja', 'marketplace', 'pakaian', 'baju', 'sepatu', 'tas', 'skincare', 'kosmetik', 'parfum', 'aksesoris', 'gadget', 'tokopedia', 'shopee', 'lazada', 'zalora'],
  },
  {
    id: 'transport',
    labels: { id: 'Transportasi', en: 'Transport' },
    helper: { id: 'Ojol, bensin, parkir, tol, kendaraan umum.', en: 'Ride-hailing, fuel, parking, tolls, public transport.' },
    icon: 'transport',
    type: 'expense',
    aliases: ['transport', 'transportasi', 'transportation'],
  },
  {
    id: 'bills',
    labels: { id: 'Tagihan', en: 'Bills' },
    helper: { id: 'Listrik, internet, pulsa, paket data, BPJS.', en: 'Electricity, internet, phone credit, data, insurance.' },
    icon: 'bills',
    type: 'expense',
    aliases: ['tagihan', 'bills', 'bill', 'utilities'],
  },
  {
    id: 'credit_card',
    labels: { id: 'Kartu Kredit', en: 'Credit Card' },
    helper: { id: 'Tagihan kartu kredit, cicilan, dan biaya kartu.', en: 'Credit card bills, installments, and card fees.' },
    icon: 'creditCard',
    type: 'expense',
    aliases: ['kartu kredit', 'credit card', 'kartu kredit', 'cc', 'tagihan kartu kredit', 'cicilan kartu kredit', 'billing kartu kredit', 'BI checking'],
  },
  {
    id: 'health',
    labels: { id: 'Kesehatan', en: 'Health' },
    helper: { id: 'Obat, dokter, apotek, vitamin.', en: 'Medicine, doctor, pharmacy, vitamins.' },
    icon: 'firstAid',
    type: 'expense',
    aliases: ['kesehatan', 'health', 'medical'],
  },
  {
    id: 'entertainment',
    labels: { id: 'Hiburan', en: 'Entertainment' },
    helper: { id: 'Streaming, bioskop, game, rekreasi.', en: 'Streaming, cinema, games, recreation.' },
    icon: 'recreation',
    type: 'expense',
    aliases: ['hiburan', 'entertainment', 'recreation', 'rekreasi'],
  },
  {
    id: 'education',
    labels: { id: 'Pendidikan', en: 'Education' },
    helper: { id: 'Buku, kursus, sekolah, kuliah.', en: 'Books, courses, school, college.' },
    icon: 'graduationCap',
    type: 'expense',
    aliases: ['pendidikan', 'education', 'school'],
  },
  {
    id: 'investment',
    labels: { id: 'Investasi', en: 'Investment' },
    helper: { id: 'Reksa dana, saham, deposito, DPLK, emas, crypto.', en: 'Mutual funds, stocks, deposits, pension, gold, crypto.' },
    icon: 'investment',
    type: 'expense',
    aliases: ['investasi', 'investment', 'invest', 'reksa dana', 'reksadana', 'mutual fund', 'mutual funds', 'saham', 'stock', 'stocks', 'deposito', 'deposit', 'dplk', 'obligasi', 'bond', 'bonds', 'emas', 'gold', 'crypto', 'kripto', 'bibit', 'ajaib', 'portofolio', 'portfolio'],
  },
  {
    id: 'sport',
    labels: { id: 'Olahraga', en: 'Sport' },
    helper: { id: 'Gym, futsal, perlengkapan olahraga.', en: 'Gym, sports, sport equipment.' },
    icon: 'sport',
    type: 'expense',
    aliases: ['olahraga', 'sport', 'sports', 'gym', 'fitness', 'futsal'],
  },
  {
    id: 'gifts_donations',
    labels: { id: 'Hadiah & Donasi', en: 'Gifts & Donations' },
    helper: { id: 'Kado, donasi, sedekah, bantuan.', en: 'Gifts, donations, charity, support.' },
    icon: 'gift',
    type: 'expense',
    aliases: ['hadiah', 'donasi', 'gift', 'gifts', 'donation', 'donations', 'kado', 'sedekah', 'amal', 'bantuan', 'sumbangan', 'zakat', 'infak', 'infaq', 'angpao', 'amplop', 'kasih uang', 'ngasih uang', 'beri uang', 'memberi uang', 'charity'],
  },
  {
    id: 'other_expenses',
    labels: { id: 'Lainnya', en: 'Other expenses' },
    helper: { id: 'Fallback sementara jika belum ada kategori pas.', en: 'Temporary fallback when no category fits.' },
    icon: 'otherExpenses',
    type: 'expense',
    aliases: ['lainnya', 'other', 'other expenses', 'uncategorized', 'misc', 'miscellaneous'],
  },
  {
    id: 'salary',
    labels: { id: 'Gaji', en: 'Salary' },
    helper: { id: 'Gaji dan pendapatan utama.', en: 'Salary and primary income.' },
    icon: 'bank',
    type: 'income',
    aliases: ['gaji', 'salary', 'income', 'pendapatan', 'penghasilan'],
  },
  {
    id: 'bonus',
    labels: { id: 'Bonus', en: 'Bonus' },
    helper: { id: 'Bonus, THR, insentif.', en: 'Bonus, holiday allowance, incentives.' },
    icon: 'trophy',
    type: 'income',
    aliases: ['bonus', 'thr', 'incentive', 'insentif'],
  },
  {
    id: 'freelance',
    labels: { id: 'Freelance', en: 'Freelance' },
    helper: { id: 'Proyek, klien, kerja sampingan.', en: 'Projects, clients, side work.' },
    icon: 'briefcase',
    type: 'income',
    aliases: ['freelance', 'proyek', 'project', 'klien', 'client'],
  },
];

export function normalizeCategoryName(value: string | null | undefined) {
  return (value ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function getCategoryDefinitionByName(value: string | null | undefined) {
  const normalized = normalizeCategoryName(value);
  if (!normalized) return null;

  return categoryDefinitions.find((definition) => {
    const names = [
      definition.labels.id,
      definition.labels.en,
      ...definition.aliases,
    ].map(normalizeCategoryName);
    return names.includes(normalized);
  }) ?? null;
}

export function getCategoryCanonicalId(value: string | null | undefined) {
  return getCategoryDefinitionByName(value)?.id ?? null;
}

export function areCategoryNamesEquivalent(
  left: string | null | undefined,
  right: string | null | undefined,
) {
  const leftKey = getCategoryCanonicalId(left);
  const rightKey = getCategoryCanonicalId(right);
  if (leftKey && rightKey) return leftKey === rightKey;

  // At least one side is a user-created label with no taxonomy id. Two different
  // custom labels are NOT equivalent, but the same label must still equal itself:
  // manual entry saves only the label, so an exact match is the only identity we
  // have. Without this, every custom category is rejected as UNKNOWN_CATEGORY.
  const leftName = normalizeCategoryName(left);
  const rightName = normalizeCategoryName(right);
  return Boolean(leftName && leftName === rightName);
}

export function getLocalizedCategoryName(
  value: string | null | undefined,
  language: AppLanguage,
) {
  return getCategoryDefinitionByName(value)?.labels[language] ?? value ?? '';
}

export type CategoryIdentityRow = {
  id?: string;
  name: string;
  type?: string | null;
  parent_id?: string | null;
  is_default?: boolean;
  is_archived?: boolean;
};

export function sameCategoryLabel(left: string, right: string) {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

export function isOfficialCategoryLabel(value: string) {
  const definition = getCategoryDefinitionByName(value);
  return Boolean(definition && Object.values(definition.labels).some((label) => sameCategoryLabel(label, value)));
}

export function isBuiltInCategoryRow(row: CategoryIdentityRow) {
  // The hierarchy migration reparents built-ins without changing is_default.
  // Subcategories that were seeded as default children (e.g. Sport under
  // Health, Personal Shopping under Personal Care) remain built-in even
  // after reparenting.
  return row.is_default === true || (!row.parent_id &&
    row.is_default === undefined && isOfficialCategoryLabel(row.name));
}

export function isCategoryAvailable(row: CategoryIdentityRow, type: string) {
  // Historic built-ins can predate `type`; the taxonomy still defines their type.
  const rowType = row.type ?? (isBuiltInCategoryRow(row) ? getCategoryDefinitionByName(row.name)?.type : null);
  return !row.is_archived && (!rowType || rowType === type);
}

function uniqueCategory<T>(rows: readonly T[]): T | undefined {
  return rows.length === 1 ? rows[0] : undefined;
}

export function findBuiltInCategory<T extends CategoryIdentityRow>(rows: readonly T[], name: string): T | undefined {
  const definition = getCategoryDefinitionByName(name);
  if (!definition) return undefined;
  // Prefer the marked default row for this canonical identity; fall back to
  // any built-in row with an equivalent name. Within the same parent, marked
  // defaults are deduplicated so that a migrated bilingual pair (e.g. "Sport"
  // and "Olahraga" reparented under "Health"/"Kesehatan") does not leave two
  // active rows indistinguishable by name-only lookups.
  const candidates = rows.filter((row) =>
    isBuiltInCategoryRow(row) &&
    areCategoryNamesEquivalent(row.name, name)
  );
  const defaults = candidates.filter((row) => row.is_default === true);
  const pool = defaults.length > 0 ? defaults : candidates;
  if (pool.length === 0) return undefined;
  // If there are multiple candidates (migrated bilingual rows with the same
  // parent), prefer the oldest active non-archived one to stay deterministic.
  const active = pool.filter((row) => !row.is_archived);
  const pick = active.length > 0 ? active : pool;
  if (pick.length === 1) return pick[0];
  // Deterministic order: sort by category name (locale-independent) so the
  // result is stable even when created_at is not present.
  return pick.sort((a, b) => a.name.localeCompare(b.name))[0];
}

/** Official OCR labels refer to the taxonomy; custom OCR results match literally. */
export function resolveReceiptCategory<T extends CategoryIdentityRow>(rows: readonly T[], value: string): T | undefined {
  if (!isOfficialCategoryLabel(value)) {
    const exact = rows.filter((row) => sameCategoryLabel(row.name, value));
    if (exact.length) return uniqueCategory(exact);
  }
  return findBuiltInCategory(rows, value);
}

export function getReceiptCategoryLabel(
  value: string,
  language: AppLanguage,
  categories: readonly CategoryIdentityRow[],
  categoryId?: string | null,
) {
  const category = categoryId ? categories.find((row) => row.id === categoryId && !row.is_archived) : undefined;
  if (categoryId && (!category || !isBuiltInCategoryRow(category))) return category?.name ?? value;
  return getLocalizedCategoryName(category?.name ?? value, language);
}

export function getLocalizedCategoryHelper(
  value: string | null | undefined,
  language: AppLanguage,
) {
  return getCategoryDefinitionByName(value)?.helper[language] ?? null;
}

export function getDefaultCategoryCreates(): Array<Required<Pick<CategoryCreate, 'name' | 'icon' | 'type'>>> {
  return categoryDefinitions.map((definition) => ({
    name: definition.labels.en,
    icon: definition.icon,
    type: definition.type,
  }));
}

export function getMissingDefaultCategoryCreates(existingNames: Array<string | null | undefined>) {
  const existingIds = new Set(existingNames.map(getCategoryCanonicalId).filter(Boolean));
  return getDefaultCategoryCreates().filter(
    (category) => !existingIds.has(getCategoryCanonicalId(category.name)),
  );
}
