/**
 * Regresi insiden 2026-11-27: cleanup fixture smoke tidak menyentuh categories,
 * bill_reminders, report_period_*, households, profiles, dan auth user,
 * sehingga 12 akun + 194 kategori tertinggal di produksi.
 *
 * Tes memakai SupabaseClient palsu: tidak ada jaringan, hanya memastikan
 * setiap tabel disentuh, auth user dihapus, dan kegagalan dilempar (fail loud).
 */

type DeleteCall = { table: string; filter: string; value: string };

function makeAdmin(options: { failing?: string[] } = {}) {
  const calls: DeleteCall[] = [];
  const failing = new Set(options.failing ?? []);
  const deletedAuth: string[] = [];

  const builder = (table: string) => {
    const chain = {
      delete: () => chain,
      eq: (filter: string, value: string) => {
        calls.push({ table, filter, value });
        if (failing.has(table)) {
          return Promise.resolve({ error: { code: '42501', message: 'denied' } });
        }
        return Promise.resolve({ error: null });
      },
      in: (filter: string, value: string[]) => {
        calls.push({ table, filter, value: value.join(',') });
        if (failing.has(table)) {
          return Promise.resolve({ error: { code: '42501', message: 'denied' } });
        }
        return Promise.resolve({ error: null });
      },
      or: () => Promise.resolve({ data: [{ id: 'tx-1' }], error: null }),
      select: () => chain,
    };
    return chain;
  };

  const admin = {
    from: (table: string) => builder(table),
    auth: {
      admin: {
        deleteUser: async (id: string) => {
          deletedAuth.push(id);
          return { error: null };
        },
      },
    },
  };

  return { admin, calls, deletedAuth };
}

const mod = require('../tests/golive/supabase-admin');

describe('cleanupGoLiveUserData', () => {
  test('menyapu semua tabel milik user, termasuk categories dan bill_reminders', async () => {
    const { admin, calls } = makeAdmin();
    const report = await mod.cleanupGoLiveUserData(admin as never, 'user-1');

    const tables = new Set(calls.map((call) => call.table));
    for (const table of [
      'categories',
      'bill_reminders',
      'budgets',
      'wallets',
      'transactions',
      'budget_envelopes',
      'report_period_rules',
      'report_period_preferences',
      'household_members',
      'households',
      'groups',
      'profiles',
    ]) {
      expect(tables.has(table)).toBe(true);
    }
    expect(report.failures).toEqual([]);
    expect(report.deleted).toContain('categories');
    expect(report.deleted).toContain('profiles');
  });

  test('melempar error keras bila satu tabel gagal dihapus', async () => {
    const { admin } = makeAdmin({ failing: ['categories'] });
    await expect(mod.cleanupGoLiveUserData(admin as never, 'user-1')).rejects.toThrow(
      /Cleanup fixture gagal.*categories/,
    );
  });

  test('deleteGoLiveUser juga menghapus auth user', async () => {
    const { admin, deletedAuth } = makeAdmin();
    const report = await mod.deleteGoLiveUser(admin as never, 'user-9');
    expect(deletedAuth).toEqual(['user-9']);
    expect(report.deleted).toContain('auth.user');
  });
});
