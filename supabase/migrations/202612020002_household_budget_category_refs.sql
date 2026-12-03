begin;

-- Allocation needs identity for category FKs hidden by owner-only RLS. Accept
-- only references already readable under the household SELECT policies, never
-- category IDs. The audit trigger stamps updated_by with the authenticated actor.
create or replace function public.get_household_budget_category_refs(
  p_household_id uuid,
  p_envelope_ids uuid[],
  p_transaction_ids uuid[]
)
returns table (
  reference_kind text,
  reference_id uuid,
  category_id uuid,
  name text,
  type text,
  is_default boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  with allowed as materialized (
    select p_household_id as id
    where p_household_id is not null
      and auth.uid() is not null
      and public.is_household_member(p_household_id)
      and coalesce(cardinality(p_envelope_ids), 0) <= 100
      and coalesce(cardinality(p_transaction_ids), 0) <= 100
  )
  select 'envelope'::text, e.id, c.id, c.name, c.type::text, c.is_default
  from allowed a
  join public.budget_envelopes e on e.household_id = a.id
  join public.categories c on c.id = e.parent_category_id and c.user_id = e.updated_by
  where e.id = any(p_envelope_ids)
  union all
  select 'transaction'::text, t.id, c.id, c.name, c.type::text, c.is_default
  from allowed a
  join public.transactions t on t.household_id = a.id
  -- A transaction FK alone is not consent to show someone else's category.
  -- In particular, an admin can edit another member's transaction. Require
  -- the latest authenticated writer to own the category, not just the row owner.
  join public.categories c on c.id = t.category_id and c.user_id = t.updated_by
  where t.id = any(p_transaction_ids) and t.type = 'expense';
$$;

revoke all on function public.get_household_budget_category_refs(uuid, uuid[], uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.get_household_budget_category_refs(uuid, uuid[], uuid[])
  to authenticated;

commit;
