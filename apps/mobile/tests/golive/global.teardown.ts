import type { FullConfig } from '@playwright/test';

import { loadGoLiveEnv, optionalBool } from './env';
import { createSupabaseAdmin, deleteGoLiveUser } from './supabase-admin';

/**
 * Hapus akun fixture di akhir run. Tanpa teardown, setiap run meninggalkan
 * satu auth user + ~17 kategori di produksi (insiden 2026-11-27).
 */
async function globalTeardown(_config: FullConfig) {
  if (optionalBool('KASWISE_GOLIVE_SKIP_CLEANUP')) return;
  loadGoLiveEnv();
  const userId = process.env.KASWISE_GOLIVE_USER_ID;
  if (!userId) return;

  const admin = createSupabaseAdmin();
  try {
    const report = await deleteGoLiveUser(admin, userId);
    console.log(
      `[golive teardown] fixture ${userId} dibersihkan (${report.deleted.length} langkah).`,
    );
  } catch (error) {
    // Gagal keras: exit code non-zero supaya CI merah, bukan diam-diam kotor.
    console.error(`[golive teardown] GAGAL membersihkan ${userId}: ${(error as Error).message}`);
    throw error;
  }
}

export default globalTeardown;
