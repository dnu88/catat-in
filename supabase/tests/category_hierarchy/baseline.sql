-- Skema minimal yang meniru produksi (hanya kolom yang disentuh migrasi hierarki).
create extension if not exists "pgcrypto";

create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  name text not null,
  icon text,
  type text check (type in ('income','expense')),
  is_default boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  category_id uuid references public.categories(id) on delete set null,
  kategori text,
  type text check (type in ('income','expense','transfer')),
  nominal numeric,
  created_at timestamptz not null default now()
);

create table if not exists public.budget_envelopes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  parent_category_id uuid references public.categories(id) on delete set null
);
