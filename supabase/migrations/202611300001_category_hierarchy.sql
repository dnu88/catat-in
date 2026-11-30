-- Kategori dua tingkat: induk tetap Kaswise + sub milik user.
-- Additive & idempoten. Tidak menghapus/mengubah data yang ada.
-- Fase: P2 (skema). Diuji di DB lokal disposable sebelum menyentuh produksi.

alter table public.categories
  add column if not exists parent_id uuid references public.categories(id) on delete restrict,
  add column if not exists is_archived boolean not null default false,
  add column if not exists merged_into uuid references public.categories(id) on delete set null;

-- depth dijaga trigger (bukan generated column supaya bisa diisi BEFORE trigger);
-- maksimal 2 tingkat: induk = 0, sub = 1.
alter table public.categories
  add column if not exists depth smallint not null default 0;

create index if not exists categories_parent_idx
  on public.categories (user_id, parent_id, is_archived);

-- Nama sub unik per (user, induk) setelah dinormalisasi huruf kecil; induk
-- sistem boleh punya nama yang sama dengan sub user? Tidak: satu kanonik satu
-- baris, jadi indeks ini juga mencegah duplikat id/en pada level yang sama.
create unique index if not exists categories_sibling_name_uniq
  on public.categories (user_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(btrim(name)))
  where is_archived = false;

-- Guard: anak wajib setipe induk, tidak boleh menunjuk sub lain (maks 2 tingkat),
-- dan tidak boleh membuat siklus.
create or replace function public.validate_category_hierarchy()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  parent_row public.categories%rowtype;
begin
  if new.parent_id is null then
    new.depth := 0;
    return new;
  end if;

  select * into parent_row from public.categories where id = new.parent_id;
  if not found then
    raise exception 'parent kategori tidak ditemukan'
      using errcode = '23503';
  end if;
  if parent_row.parent_id is not null then
    raise exception 'kategori hanya boleh 2 tingkat (induk → sub)'
      using errcode = '23514';
  end if;
  if parent_row.user_id <> new.user_id then
    raise exception 'induk dan sub harus milik user yang sama'
      using errcode = '42501';
  end if;
  if parent_row.type is not null and new.type is not null and parent_row.type <> new.type then
    raise exception 'tipe sub (%) harus sama dengan induk (%)', new.type, parent_row.type
      using errcode = '23514';
  end if;
  if new.id = new.parent_id then
    raise exception 'kategori tidak boleh menjadi induk dirinya sendiri'
      using errcode = '23514';
  end if;

  new.depth := 1;
  return new;
end;
$$;

drop trigger if exists validate_category_hierarchy_trg on public.categories;
create trigger validate_category_hierarchy_trg
  before insert or update of parent_id, type, user_id on public.categories
  for each row execute function public.validate_category_hierarchy();

-- Transaksi tetap menyimpan category_id (sub atau induk). Induk diturunkan di
-- sini supaya laporan/AI tidak perlu join berulang.
alter table public.transactions
  add column if not exists category_parent_id uuid references public.categories(id) on delete set null;

create index if not exists transactions_category_parent_idx
  on public.transactions (user_id, category_parent_id);

create or replace function public.set_transaction_category_parent()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if new.category_id is null then
    new.category_parent_id := null;
    return new;
  end if;
  select coalesce(parent_id, id) into new.category_parent_id
  from public.categories
  where id = new.category_id;
  return new;
end;
$$;

drop trigger if exists set_transaction_category_parent_trg on public.transactions;
create trigger set_transaction_category_parent_trg
  before insert or update of category_id on public.transactions
  for each row execute function public.set_transaction_category_parent();

-- View baca: satu baris transaksi + induk efektif (dipakai laporan & AI insight).
create or replace view public.transactions_with_category as
select
  t.*,
  coalesce(c.parent_id, c.id) as category_root_id,
  coalesce(p.name, c.name) as category_root_name
from public.transactions t
left join public.categories c on c.id = t.category_id
left join public.categories p on p.id = c.parent_id;

comment on column public.categories.parent_id is
  'NULL = induk (tetap, milik sistem); terisi = sub milik user. Maksimal 2 tingkat.';
comment on column public.categories.is_archived is
  'Kategori yang punya transaksi tidak dihapus; diarsipkan agar hilang dari daftar pilihan.';
comment on column public.transactions.category_parent_id is
  'Induk efektif dari category_id (diturunkan trigger).';
