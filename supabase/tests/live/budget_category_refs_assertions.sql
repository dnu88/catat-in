-- Run only against the disposable budget-category reconstruction.
\set ON_ERROR_STOP on
begin;

do $$
declare
  owner_id uuid := gen_random_uuid();
  member_id uuid := gen_random_uuid();
  foreign_id uuid := gen_random_uuid();
  outsider_id uuid := gen_random_uuid();
  home_id uuid := gen_random_uuid();
  foreign_home uuid := gen_random_uuid();
  owner_category uuid := gen_random_uuid();
  member_category uuid := gen_random_uuid();
  custom_category uuid := gen_random_uuid();
  private_category uuid := gen_random_uuid();
  owner_envelope uuid := gen_random_uuid();
  custom_envelope uuid := gen_random_uuid();
  foreign_envelope uuid := gen_random_uuid();
  personal_envelope uuid := gen_random_uuid();
  personal_tx uuid := gen_random_uuid();
  legacy_tx uuid := gen_random_uuid();
  wallet_id uuid := gen_random_uuid();
  tx_id uuid;
  replay_id uuid;
  request_id uuid := gen_random_uuid();
  drafts jsonb;
  ref_envelopes uuid[];
  rec record;
  phase int;
begin
  insert into auth.users(id, email) values
    (owner_id,'budget-owner@example.invalid'), (member_id,'budget-member@example.invalid'),
    (foreign_id,'budget-foreign@example.invalid'), (outsider_id,'budget-outsider@example.invalid');
  insert into public.households(id,name,owner_id,invite_code) values
    (home_id,'Household One',owner_id,'BUDGET1'), (foreign_home,'Household Two',foreign_id,'BUDGET2');
  insert into public.household_members(household_id,user_id,role,status) values
    (home_id,member_id,'member','active'), (home_id,foreign_id,'member','active'),
    (home_id,outsider_id,'member','removed');
  insert into public.wallets(id,user_id,household_id,name,type,balance) values
    (wallet_id,owner_id,home_id,'Budget test wallet','cash',100000);
  insert into public.categories(id,user_id,name,type,is_default) values
    (owner_category,owner_id,'Makan & Minum','expense',true),
    (member_category,member_id,'Food & Beverage','expense',true),
    (custom_category,foreign_id,'Makan & Minum','expense',false),
    (private_category,member_id,'Private transport','expense',false);
  insert into public.budget_envelopes(id,user_id,household_id,parent_category_id,name,limit_amount,start_date,end_date) values
    (owner_envelope,owner_id,home_id,owner_category,'Weekly cafe',80000,'2026-12-01','2026-12-31'),
    (custom_envelope,foreign_id,home_id,custom_category,'Food & Beverage',80000,'2026-12-01','2026-12-31'),
    (foreign_envelope,foreign_id,foreign_home,custom_category,'Other space',80000,'2026-12-01','2026-12-31'),
    (personal_envelope,member_id,null,member_category,'Personal',80000,'2026-12-01','2026-12-31');
  insert into public.transactions(id,user_id,household_id,type,nominal,kategori,tanggal,category_id) values
    (personal_tx,member_id,null,'expense',900,'Food & Beverage','2026-12-02',member_category),
    (legacy_tx,member_id,home_id,'expense',800,'Food & Beverage','2026-12-02',null);

  perform set_config('request.jwt.claim.sub', member_id::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('role','authenticated',true);
  ref_envelopes := array[owner_envelope, custom_envelope, foreign_envelope, personal_envelope, private_category];
  if (select count(*) from public.budget_envelopes e where e.id = any(ref_envelopes)) <> 3 then
    raise exception 'Fixture visibility does not match household/personal RLS';
  end if;
  if exists (select from public.categories where id in (owner_category, custom_category)) then
    raise exception 'Cross-owner categories unexpectedly visible via direct RLS';
  end if;
  if (select count(*) from public.get_household_budget_category_refs(home_id, ref_envelopes, array[personal_tx,legacy_tx])) <> 2
     or not exists (select from public.get_household_budget_category_refs(home_id, ref_envelopes, array[personal_tx,legacy_tx]) r
                    where r.reference_id = owner_envelope and r.category_id = owner_category
                      and r.name = 'Makan & Minum' and r.type = 'expense' and r.is_default)
     or not exists (select from public.get_household_budget_category_refs(home_id, ref_envelopes, null) r
                    where r.reference_id = custom_envelope and r.category_id = custom_category and not r.is_default) then
    raise exception 'Wrong envelope provenance or leaked unscoped reference';
  end if;
  if exists (select from public.get_household_budget_category_refs(foreign_home, ref_envelopes, null)) then
    raise exception 'Member read other household';
  end if;
  raise notice 'PASS member: hidden bilingual default and same-label custom are distinguished; personal/foreign refs denied';

  drafts := jsonb_build_array(jsonb_build_object('transaction_type','expense','amount',35000,
    'category','Food & Beverage','category_id',member_category,'description','Coffee','date','2026-12-02','wallet_id',wallet_id));
  select r.id into strict tx_id from public.create_transaction_entry_v2(request_id, 'budget-refs', 'household', home_id, drafts) r;
  select r.id into strict replay_id from public.create_transaction_entry_v2(request_id, 'budget-refs', 'household', home_id, drafts) r;
  if tx_id <> replay_id or (select w.balance from public.wallets w where w.id = wallet_id) is distinct from 65000::numeric
     or not exists (select 1 from public.transactions t where t.id = tx_id and t.household_id = home_id
                    and t.nominal = 35000 and t.category_id = member_category) then
    raise exception 'Household entry context, amount, category, replay or balance changed';
  end if;
  insert into public.transaction_envelope_allocations(transaction_id,envelope_id,amount) values (tx_id,owner_envelope,35000);
  raise notice 'PASS entry: household context, category, original amount, replay ID and wallet debit once';

  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  if exists (select from public.categories where id = member_category) then
    raise exception 'Owner can directly read member category';
  end if;
  select * into strict rec from public.get_household_budget_category_refs(home_id, null, array[tx_id,personal_tx,legacy_tx]);
  if rec.reference_id <> tx_id or rec.category_id <> member_category or rec.name <> 'Food & Beverage'
     or rec.type <> 'expense' or not rec.is_default then
    raise exception 'Owner did not recover member category for backfill';
  end if;
  for phase in 1..2 loop
    delete from public.transaction_envelope_allocations a where a.envelope_id = owner_envelope;
    insert into public.transaction_envelope_allocations(transaction_id,envelope_id,amount) values (tx_id,owner_envelope,35000);
    if (select sum(a.amount) from public.transaction_envelope_allocations a where a.envelope_id = owner_envelope) is distinct from 35000::numeric then
      raise exception 'Allocation rebuild changed spend';
    end if;
  end loop;
  raise notice 'PASS owner: hidden member category recovered; two allocation rebuilds preserve one full charge';

  -- A valid FK on a writable household transaction is not proof the category
  -- owner chose to share it. The audit trigger must overwrite a supplied actor.
  update public.transactions set category_id = private_category, updated_by = member_id where id = tx_id;
  if exists (select from public.get_household_budget_category_refs(home_id, null, array[tx_id])) then
    raise exception 'Foreign category link exposed private metadata';
  end if;
  raise notice 'PASS write provenance: editing another owner transaction cannot turn a private category FK into a read';

  perform set_config('request.jwt.claim.sub', foreign_id::text, true);
  if (select count(*) from public.get_household_budget_category_refs(foreign_home, ref_envelopes, array[tx_id])) <> 1
     or (select count(*) from public.get_household_budget_category_refs(home_id, ref_envelopes, array[tx_id])) <> 2 then
    raise exception 'User in both households received mixed-scope metadata';
  end if;
  perform set_config('request.jwt.claim.sub', outsider_id::text, true);
  if exists (select from public.get_household_budget_category_refs(home_id, ref_envelopes, array[tx_id])) then
    raise exception 'Removed/nonmember read household metadata';
  end if;
  perform set_config('request.jwt.claim.sub', '', true);
  if exists (select from public.get_household_budget_category_refs(home_id, ref_envelopes, array[tx_id])) then
    raise exception 'Authenticated role without identity read metadata';
  end if;
  perform set_config('role','anon',true);
  begin
    perform * from public.get_household_budget_category_refs(home_id, ref_envelopes, array[tx_id]);
    raise exception 'anon unexpectedly executed RPC';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS scope/grants: dual-member scoping, nonmember, missing identity and anon';
end;
$$;
rollback;
