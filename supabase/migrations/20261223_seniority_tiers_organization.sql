-- Надбавки за стаж принадлежат организации.
--
-- Таблица была общей: любая организация видела, меняла и отключала ступени
-- другой, а зарплата всех считалась по одним процентам. Существующие ступени
-- завела F16 — они остаются за ней.

begin;

alter table public.operator_salary_seniority_tiers
  add column if not exists organization_id uuid references public.organizations(id) on delete cascade;

update public.operator_salary_seniority_tiers
set organization_id = '447fdc6d-f3bd-453a-b471-465eb3c81e99'
where organization_id is null;

alter table public.operator_salary_seniority_tiers
  alter column organization_id set not null;

alter table public.operator_salary_seniority_tiers
  drop constraint if exists operator_salary_seniority_tiers_min_months_key;

create unique index if not exists operator_salary_seniority_tiers_org_months_key
  on public.operator_salary_seniority_tiers (organization_id, min_months);

commit;

notify pgrst, 'reload schema';
