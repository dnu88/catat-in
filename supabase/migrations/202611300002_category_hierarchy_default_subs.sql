-- Sub-kategori bawaan untuk hierarki dua tingkat.
--
-- Keputusan produk: Sport dan Personal Shopping tidak lagi berdiri sebagai induk
-- (terlalu sempit untuk jadi induk), melainkan sub dari induk yang sudah ada:
--   Sport             -> Health / Kesehatan
--   Personal Shopping -> Household & Personal Care / Kebutuhan Rumah & Pribadi
--
-- Sifat: idempoten, hanya menyentuh baris yang masih induk (parent_id null),
-- tidak pernah membuat siklus (induk wajib parent_id null), dan tidak mengubah
-- tipe kategori. Rollback ada di bagian bawah file.

begin;

create temp table _hierarchy_promotions on commit drop as
select
  child.id as child_id,
  child.user_id,
  parent.id as parent_id
from public.categories child
join public.categories parent
  on parent.user_id = child.user_id
 and parent.parent_id is null
 and parent.type = child.type
 and lower(parent.name) in (
   'health', 'kesehatan',
   'household & personal care', 'kebutuhan rumah & pribadi',
   'household & personal care ', 'rumah tangga & perawatan pribadi'
 )
where child.parent_id is null
  and (
    (lower(child.name) in ('sport', 'olahraga')
      and lower(parent.name) in ('health', 'kesehatan'))
    or
    (lower(child.name) in ('personal shopping', 'belanja pribadi')
      and lower(parent.name) in (
        'household & personal care', 'kebutuhan rumah & pribadi',
        'household & personal care ', 'rumah tangga & perawatan pribadi'
      ))
  );

update public.categories target
set parent_id = promotion.parent_id
from _hierarchy_promotions promotion
where target.id = promotion.child_id
  and target.parent_id is null
  and target.id <> promotion.parent_id;

-- Rollback (jalankan manual bila perlu membatalkan promosi bawaan):
--   update public.categories set parent_id = null
--   where parent_id in (select id from public.categories where parent_id is null and lower(name) in ('health','kesehatan','household & personal care','kebutuhan rumah & pribadi'))
--     and lower(name) in ('sport','olahraga','personal shopping','belanja pribadi');

commit;
