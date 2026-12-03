-- Run on the disposable production-shaped replica, after the v2 guard.
begin;
do $$
declare
  owner_id uuid := gen_random_uuid();
  outsider_id uuid := gen_random_uuid();
  source_wallet uuid := gen_random_uuid();
  target_wallet uuid := gen_random_uuid();
  food_root uuid := gen_random_uuid();
  selected_category uuid := gen_random_uuid();
  keeper_category uuid := gen_random_uuid();
  archived_category uuid := gen_random_uuid();
  income_category uuid := gen_random_uuid();
  foreign_category uuid := gen_random_uuid();
  unknown_category uuid := gen_random_uuid();
  invalid_category uuid;
  request_id uuid := gen_random_uuid();
  rejected_request uuid := gen_random_uuid();
  base_draft jsonb;
  image_draft jsonb;
  saved public.transactions;
  replayed public.transactions;
  persisted public.transactions;
begin
  insert into auth.users (id, email) values
    (owner_id, 'receipt-guard-owner@example.test'),
    (outsider_id, 'receipt-guard-outsider@example.test');
  insert into public.wallets (id, user_id, name, type, balance) values
    (source_wallet, owner_id, 'Source test wallet', 'cash', 1000),
    (target_wallet, owner_id, 'Target test wallet', 'cash', 0);
  insert into public.categories (id, user_id, name, type, is_archived) values
    (food_root, owner_id, 'Receipt test root', 'expense', false),
    (keeper_category, owner_id, 'Receipt test keeper', 'expense', false),
    (archived_category, owner_id, 'Receipt test archived', 'expense', true),
    (income_category, owner_id, 'Receipt test income', 'income', false),
    (foreign_category, outsider_id, 'Receipt test foreign', 'expense', false);
  insert into public.categories (id, user_id, name, type, parent_id)
    values (selected_category, owner_id, 'Receipt test sub', 'expense', food_root);
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('role', 'authenticated', true);

  base_draft := jsonb_build_object('wallet_id', source_wallet, 'transaction_type', 'expense',
    'amount', 20, 'category', 'Receipt test sub', 'date', '2026-12-01', 'input_type', 'image');
  image_draft := base_draft || jsonb_build_object('category_id', selected_category);

  foreach invalid_category in array array[archived_category, income_category, foreign_category, unknown_category]
  loop
    begin
      perform * from public.create_transaction_entry_v2(rejected_request, 'bad', 'personal', null,
        jsonb_build_array(image_draft, base_draft || jsonb_build_object('category_id', invalid_category)));
      raise exception 'guard accepted invalid category %', invalid_category;
    exception when sqlstate '22023' then
      if sqlerrm not like 'ENTRY_INVALID_RECEIPT_CATEGORY:%' then raise; end if;
    end;
  end loop;
  if exists (select 1 from public.transaction_entry_operations)
    or exists (select 1 from public.transactions)
    or (select balance from public.wallets where id = source_wallet) is distinct from 1000::numeric then
    raise exception 'denied mixed batch left an operation, transaction, or balance change';
  end if;
  raise notice 'PASS C1: archive, wrong type, foreign owner and missing ID denied; mixed batch fully rolled back';

  select * into strict saved from public.create_transaction_entry_v2(request_id, 'save', 'personal', null,
    jsonb_build_array(image_draft));
  if saved.category_id is distinct from selected_category or saved.category_parent_id is distinct from food_root
    or (select balance from public.wallets where id = source_wallet) is distinct from 980::numeric then
    raise exception 'active owned, correctly typed subcategory did not persist and debit';
  end if;
  raise notice 'PASS C2: active owned subcategory persisted with root and one expense debit';

  update public.transactions set category_id = keeper_category, kategori = 'Receipt test keeper' where id = saved.id;
  update public.categories set is_archived = true, merged_into = keeper_category where id = selected_category;
  select * into strict persisted from public.transactions where id = saved.id;
  select * into strict replayed from public.create_transaction_entry_v2(request_id, 'save', 'personal', null,
    jsonb_build_array(image_draft));
  if replayed is distinct from persisted or replayed.id is distinct from saved.id
    or replayed.category_id is distinct from keeper_category or replayed.category_parent_id is distinct from keeper_category
    or replayed.kategori is distinct from 'Receipt test keeper'
    or (select count(*) from public.transactions) <> 1
    or (select count(*) from public.transaction_entry_operations) <> 1
    or (select balance from public.wallets where id = source_wallet) is distinct from 980::numeric then
    raise exception 'replay changed or did not return the reconciled persisted result';
  end if;
  begin
    perform * from public.create_transaction_entry_v2(request_id, 'conflict', 'personal', null, jsonb_build_array(image_draft));
    raise exception 'conflicting fingerprint accepted';
  exception when unique_violation then
    if sqlerrm not like 'ENTRY_REQUEST_CONFLICT:%' then raise; end if;
  end;
  raise notice 'PASS C3: archived payload replays current reconciled row exactly; fingerprint conflict still wins';

  select * into strict saved from public.create_transaction_entry_v2(rejected_request, 'legacy', 'personal', null,
    jsonb_build_array(base_draft || jsonb_build_object('category', 'Receipt test keeper')));
  if saved.category_id is distinct from keeper_category then
    raise exception 'legacy omitted ID no longer resolves by category name';
  end if;
  select * into strict saved from public.create_transaction_entry_v2(gen_random_uuid(), 'label-only', 'personal', null,
    jsonb_build_array(base_draft || jsonb_build_object('category', 'Receipt test unknown label')));
  if saved.category_id is not null or saved.kategori is distinct from 'Receipt test unknown label' then
    raise exception 'legacy label without a matching category no longer saves';
  end if;
  raise notice 'PASS C4: omitted ID accepts legacy name resolution and label-only saves';

  select * into strict saved from public.create_transaction_entry_v2(gen_random_uuid(), 'manual', 'personal', null,
    jsonb_build_array(base_draft || jsonb_build_object('input_type', 'manual', 'category_id', archived_category)));
  if saved.category_id is distinct from archived_category then
    raise exception 'non-image path changed';
  end if;
  select * into strict saved from public.create_transaction_entry_v2(gen_random_uuid(), 'transfer', 'personal', null,
    jsonb_build_array((base_draft - 'category') || jsonb_build_object('input_type', 'manual',
      'transaction_type', 'transfer', 'target_wallet_id', target_wallet, 'amount', 100)));
  if saved.type <> 'transfer' or saved.target_wallet_id is distinct from target_wallet
    or (select balance from public.wallets where id = source_wallet) is distinct from 820::numeric
    or (select balance from public.wallets where id = target_wallet) is distinct from 100::numeric then
    raise exception 'transfer data or wallet balances changed';
  end if;
  raise notice 'PASS C5: non-image path unchanged; transfer debits and credits the correct wallets';
end;
$$;
rollback;
