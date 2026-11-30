import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import { optionalBool, requiredEnv } from './env';

type TestUser = {
  id: string;
  email: string;
};

const SAFE_EMAIL_PATTERN = /(golive|go-live|smoke|e2e|qa|test)/i;

export function assertSafeGoLiveEmail(email: string) {
  if (SAFE_EMAIL_PATTERN.test(email)) return;
  if (optionalBool('KASWISE_GOLIVE_ALLOW_UNSAFE_EMAIL')) return;

  throw new Error(
    `Refusing to clean live data for ${email}. Use a dedicated email containing golive/smoke/e2e/qa/test, or set KASWISE_GOLIVE_ALLOW_UNSAFE_EMAIL=true intentionally.`,
  );
}

export function createSupabaseAdmin(): SupabaseClient {
  const url = process.env.SUPABASE_URL || process.env.EXPO_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url) requiredEnv('SUPABASE_URL');
  if (!key) requiredEnv('SUPABASE_SERVICE_ROLE_KEY');

  return createClient(url || '', key || '', {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

async function findUserByEmail(admin: SupabaseClient, email: string): Promise<TestUser | null> {
  let page = 1;
  const perPage = 100;

  for (;;) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    if (error) throw error;

    const found = data.users.find((user) => user.email?.toLowerCase() === email.toLowerCase());
    if (found?.email) return { id: found.id, email: found.email };
    if (data.users.length < perPage) return null;
    page += 1;
  }
}

export async function ensureGoLiveUser(admin: SupabaseClient, email: string, password: string): Promise<TestUser> {
  assertSafeGoLiveEmail(email);

  const existing = await findUserByEmail(admin, email);
  if (existing) {
    const { data, error } = await admin.auth.admin.updateUserById(existing.id, {
      password,
      email_confirm: true,
      user_metadata: { purpose: 'kaswise-golive-smoke' },
    });
    if (error) throw error;
    return { id: data.user.id, email: data.user.email || email };
  }

  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { purpose: 'kaswise-golive-smoke' },
  });
  if (error) throw error;
  if (!data.user.email) throw new Error(`Supabase created user ${data.user.id} without email`);
  return { id: data.user.id, email: data.user.email };
}

function isMissingTableOrColumn(error: { code?: string } | null) {
  return Boolean(error && ['42P01', '42703', 'PGRST204', 'PGRST205'].includes(error.code || ''));
}

async function deleteWhereUser(admin: SupabaseClient, table: string, userId: string) {
  const { error } = await admin.from(table).delete().eq('user_id', userId);
  if (error && !isMissingTableOrColumn(error)) throw error;
}

async function deleteWhereCreatedBy(admin: SupabaseClient, table: string, userId: string) {
  const { error } = await admin.from(table).delete().eq('created_by', userId);
  if (error && !isMissingTableOrColumn(error)) throw error;
}

/**
 * Tabel yang menyimpan data per user. Tambahkan tabel baru di sini begitu
 * dibuat — dulu daftar ini tertinggal (categories, bill_reminders,
 * report_period_*, households) sehingga smoke meninggalkan 194 kategori yatim
 * di produksi dan 12 auth user yang tidak pernah dihapus.
 */
const USER_TABLES = [
  'transaction_envelope_allocations',
  'merchant_category_rules',
  'budget_envelopes',
  'bill_reminders',
  'bills',
  'budgets',
  'transactions',
  'wallets',
  'categories',
  'report_period_rules',
  'report_period_preferences',
  'ai_usage',
  'notifications',
  'notification_preferences',
  'savings_goals',
  'saved_views',
] as const;

const OWNER_TABLES = ['households', 'groups'] as const;

export type CleanupReport = {
  userId: string;
  deleted: string[];
  skipped: string[];
  failures: string[];
};

/**
 * Hapus SEMUA jejak satu user fixture. Melempar error bila ada langkah gagal
 * (kecuali tabel/kolom yang memang tidak ada di proyek ini) — pemanggil tidak
 * boleh menganggap cleanup berhasil hanya karena tidak ada exception.
 */
export async function cleanupGoLiveUserData(
  admin: SupabaseClient,
  userId: string,
): Promise<CleanupReport> {
  const report: CleanupReport = { userId, deleted: [], skipped: [], failures: [] };

  const attempt = async (label: string, run: () => Promise<{ error?: { code?: string } | null }>) => {
    const { error } = await run();
    if (!error) {
      report.deleted.push(label);
      return;
    }
    if (isMissingTableOrColumn(error)) {
      report.skipped.push(label);
      return;
    }
    report.failures.push(`${label}: ${error.code ?? 'error'}`);
  };

  // Alokasi envelope ikut transaksi user (bisa tidak punya user_id sendiri).
  const { data: transactions, error: txSelectError } = await admin
    .from('transactions')
    .select('id')
    .or(`user_id.eq.${userId},created_by.eq.${userId}`);
  if (txSelectError && !isMissingTableOrColumn(txSelectError)) {
    report.failures.push(`transactions.select: ${txSelectError.code ?? 'error'}`);
  }
  const transactionIds = (transactions || []).map((row: { id: string }) => row.id);
  if (transactionIds.length > 0) {
    await attempt('transaction_envelope_allocations', async () =>
      admin.from('transaction_envelope_allocations').delete().in('transaction_id', transactionIds),
    );
  }

  for (const table of USER_TABLES) {
    await attempt(table, async () => admin.from(table).delete().eq('user_id', userId));
    if (['transactions', 'budget_envelopes', 'budgets', 'bills', 'bill_reminders', 'wallets'].includes(table)) {
      await attempt(`${table}.created_by`, async () =>
        admin.from(table).delete().eq('created_by', userId),
      );
    }
  }

  await attempt('household_members', async () =>
    admin.from('household_members').delete().eq('user_id', userId),
  );
  for (const table of OWNER_TABLES) {
    await attempt(table, async () => admin.from(table).delete().eq('owner_id', userId));
  }
  await attempt('group_members', async () => admin.from('group_members').delete().eq('user_id', userId));
  await attempt('profiles', async () => admin.from('profiles').delete().eq('id', userId));

  if (report.failures.length > 0) {
    throw new Error(
      `Cleanup fixture gagal untuk ${userId}: ${report.failures.join('; ')}. Data mungkin tersisa — perbaiki sebelum melanjutkan.`,
    );
  }
  return report;
}

/**
 * Hapus data + auth user fixture. Dipakai teardown supaya akun uji tidak
 * menumpuk di auth produksi (insiden 2026-11-27: 12 akun tertinggal).
 */
export async function deleteGoLiveUser(admin: SupabaseClient, userId: string): Promise<CleanupReport> {
  const report = await cleanupGoLiveUserData(admin, userId);
  const { error } = await admin.auth.admin.deleteUser(userId);
  if (error) {
    throw new Error(
      `Gagal menghapus auth user fixture ${userId}: ${error.message}. Data sudah dibersihkan, tapi akun masih ada.`,
    );
  }
  report.deleted.push('auth.user');
  return report;
}

export async function readGoLiveState(admin: SupabaseClient, userId: string) {
  const [{ data: wallets }, { data: transactions }, { data: envelopes }] = await Promise.all([
    admin.from('wallets').select('*').eq('user_id', userId),
    admin.from('transactions').select('*').eq('user_id', userId),
    admin.from('budget_envelopes').select('*').eq('user_id', userId),
  ]);

  const transactionIds = (transactions || []).map((row: { id: string }) => row.id);
  const { data: allocations } = transactionIds.length > 0
    ? await admin.from('transaction_envelope_allocations').select('*').in('transaction_id', transactionIds)
    : { data: [] };

  return {
    wallets: wallets || [],
    transactions: transactions || [],
    envelopes: envelopes || [],
    allocations: allocations || [],
  };
}
