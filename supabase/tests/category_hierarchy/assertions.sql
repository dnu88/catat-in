-- Tes perilaku migrasi hierarki. Dijalankan setelah baseline + migrasi.
-- Setiap kegagalan membuat psql berhenti (ON_ERROR_STOP=1 di skrip pemanggil).
begin;

insert into public.categories (id, user_id, name, type, is_default) values
  ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Food & Beverage', 'expense', true),
  ('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Salary', 'income', true);

-- 1) sub sah: parent_id terisi, depth = 1
insert into public.categories (id, user_id, name, type, parent_id) values
  ('33333333-3333-3333-3333-333333333333', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Kopi', 'expense', '11111111-1111-1111-1111-111111111111');
do $$
begin
  if (select depth from public.categories where id = '33333333-3333-3333-3333-333333333333') <> 1 then
    raise exception 'TES GAGAL: depth sub harus 1';
  end if;
end $$;

-- 2) maksimal 2 tingkat: sub di bawah sub ditolak
do $$
begin
  begin
    insert into public.categories (user_id, name, type, parent_id)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Latte', 'expense', '33333333-3333-3333-3333-333333333333');
    raise exception 'TES GAGAL: sub-di-bawah-sub seharusnya ditolak';
  exception when check_violation then
    null; -- diharapkan
  end;
end $$;

-- 3) guard tipe: sub pemasukan di bawah induk pengeluaran ditolak
do $$
begin
  begin
    insert into public.categories (user_id, name, type, parent_id)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Gaji sampingan', 'income', '11111111-1111-1111-1111-111111111111');
    raise exception 'TES GAGAL: type mismatch seharusnya ditolak';
  exception when check_violation then
    null;
  end;
end $$;

-- 4) nama sibling duplikat (case-insensitive) ditolak
do $$
begin
  begin
    insert into public.categories (user_id, name, type, parent_id)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '  kopi ', 'expense', '11111111-1111-1111-1111-111111111111');
    raise exception 'TES GAGAL: nama sibling duplikat seharusnya ditolak';
  exception when unique_violation then
    null;
  end;
end $$;

-- 5) transaksi menunjuk sub → category_parent_id = induk
insert into public.transactions (id, user_id, category_id, kategori, type, nominal)
values ('44444444-4444-4444-4444-444444444444', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        '33333333-3333-3333-3333-333333333333', 'Kopi', 'expense', 25000);
do $$
begin
  if (select category_parent_id from public.transactions where id = '44444444-4444-4444-4444-444444444444')
     <> '11111111-1111-1111-1111-111111111111' then
    raise exception 'TES GAGAL: trigger tidak mengisi induk dari sub';
  end if;
end $$;

-- 6) transaksi ber-induk langsung → category_parent_id = dirinya
insert into public.transactions (id, user_id, category_id, kategori, type, nominal)
values ('55555555-5555-5555-5555-555555555555', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        '11111111-1111-1111-1111-111111111111', 'Food & Beverage', 'expense', 10000);
do $$
begin
  if (select category_parent_id from public.transactions where id = '55555555-5555-5555-5555-555555555555')
     <> '11111111-1111-1111-1111-111111111111' then
    raise exception 'TES GAGAL: induk langsung harus menunjuk dirinya';
  end if;
end $$;

-- 7) view mengembalikan induk efektif
do $$
begin
  if (select category_root_name from public.transactions_with_category
      where id = '44444444-4444-4444-4444-444444444444') <> 'Food & Beverage' then
    raise exception 'TES GAGAL: view tidak mengembalikan induk efektif';
  end if;
end $$;

-- 8) arsip: baris tersembunyi dari picker tapi tetap ada
update public.categories set is_archived = true where id = '33333333-3333-3333-3333-333333333333';
do $$
begin
  if not exists (select 1 from public.categories where id = '33333333-3333-3333-3333-333333333333') then
    raise exception 'TES GAGAL: arsip tidak boleh menghapus baris';
  end if;
end $$;

-- 9) induk tidak bisa dihapus saat masih dipakai sub (FK restrict)
do $$
begin
  begin
    delete from public.categories where id = '11111111-1111-1111-1111-111111111111';
    raise exception 'TES GAGAL: induk dengan sub seharusnya tidak bisa dihapus';
  exception when foreign_key_violation then
    null;
  end;
end $$;

rollback;
