-- Konsolidasi duplikat kategori yang setara (mis. "Kartu Kredit" + "Credit Card").
--
-- Aturan keeper: baris `is_default = true` lebih dulu, lalu yang paling tua.
-- Yang kalah diarsipkan (bukan dihapus) dan `merged_into` menunjuk keeper,
-- sementara semua referensi (transaksi, aturan merchant, budget envelope)
-- dipindah ke keeper supaya laporan & anggaran tidak pecah.
--
-- Sifat: idempoten (baris yang sudah diarsipkan tidak disentuh lagi).

begin;

create temp table _dup_pairs on commit drop as
with normalized as (
  select
    id,
    user_id,
    coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid) as scope_parent,
    case
      when lower(trim(name)) in ('kartu kredit', 'credit card', 'credit card ', 'kartu kredit ') then 'credit_card'
      when lower(trim(name)) in ('makan & minum', 'food & beverage') then 'food_beverage'
      when lower(trim(name)) in ('lainnya', 'other expenses') then 'other_expenses'
      when lower(trim(name)) in ('pemasukan lainnya', 'other income') then 'other_income'
      else null
    end as canonical_key,
    is_default,
    created_at
  from public.categories
  where is_archived is not true
)
select id, user_id, canonical_key, scope_parent,
       first_value(id) over (
         partition by user_id, canonical_key, scope_parent
         order by is_default desc nulls last, created_at asc nulls last, id asc
       ) as keeper_id
from normalized
where canonical_key is not null;

update public.transactions t
set category_id = pairs.keeper_id
from _dup_pairs pairs
where t.category_id = pairs.id
  and pairs.id <> pairs.keeper_id;

update public.merchant_category_rules r
set category_id = pairs.keeper_id
from _dup_pairs pairs
where r.category_id = pairs.id
  and pairs.id <> pairs.keeper_id;

update public.budget_envelopes e
set parent_category_id = pairs.keeper_id
from _dup_pairs pairs
where e.parent_category_id = pairs.id
  and pairs.id <> pairs.keeper_id;

update public.categories c
set is_archived = true,
    merged_into = pairs.keeper_id
from _dup_pairs pairs
where c.id = pairs.id
  and pairs.id <> pairs.keeper_id
  and c.is_archived is not true;

commit;
