-- SYSTIM additive dashboard migration
-- Run once in Supabase SQL Editor for an existing project. This keeps user data.
-- It assumes the profiles, concerns, and notifications tables already exist.
begin;

alter table public.profiles
    add column if not exists is_frozen boolean not null default false,
    add column if not exists frozen_at timestamptz,
    add column if not exists frozen_reason text;

alter table public.concerns
    add column if not exists submission_type text not null default 'concern';
alter table public.concerns alter column user_id set default auth.uid();

-- Preserve older suggestions that were stored with a title prefix.
update public.concerns
set submission_type = 'suggestion',
    subject = regexp_replace(subject, '^\[Suggestion\]\s*', '')
where subject like '[Suggestion]%';

do $$
begin
    if not exists (
        select 1 from pg_constraint
        where conname = 'concerns_submission_type_check'
          and conrelid = 'public.concerns'::regclass
    ) then
        alter table public.concerns add constraint concerns_submission_type_check
            check (submission_type in ('concern', 'suggestion'));
    end if;
end;
$$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
    select exists (
        select 1 from public.profiles
        where id = (select auth.uid()) and role = 'admin'
    );
$$;

create or replace function public.is_account_frozen()
returns boolean language sql stable security definer set search_path = '' as $$
    select exists (
        select 1 from public.profiles
        where id = (select auth.uid()) and is_frozen
    );
$$;

-- Normalize common leetspeak and punctuation, then reject whole-word matches.
create or replace function public.contains_profanity(input_text text)
returns boolean language sql immutable set search_path = '' as $$
    with normalized as (
        select regexp_replace(
            translate(lower(coalesce(input_text, '')), '013457@$!', 'oieastasi'),
            '[^a-z0-9]+', ' ', 'g'
        ) as value
    ), blocked_words(word) as (
        values ('fuck'), ('shit'), ('bitch'), ('asshole'), ('bastard'),
               ('cunt'), ('dick'), ('piss'), ('motherfucker'), ('slut'), ('whore')
    )
    select exists (
        select 1 from normalized, blocked_words
        where normalized.value ~ ('(^| )' || blocked_words.word || '( |$)')
    );
$$;

create or replace function public.reject_profanity()
returns trigger language plpgsql set search_path = '' as $$
begin
    if tg_table_name = 'profiles' then
        if public.contains_profanity(new.name) then
            raise exception 'Please remove inappropriate language from your name.' using errcode = '22023';
        end if;
    elsif tg_table_name = 'concerns' then
        if public.contains_profanity(new.subject) or public.contains_profanity(new.details) then
            raise exception 'Please remove inappropriate language from your submission.' using errcode = '22023';
        end if;
    end if;
    return new;
end;
$$;

create or replace function public.validate_student_id()
returns trigger language plpgsql set search_path = '' as $$
begin
    if new.student_id is not null and new.student_id !~ '^02000[0-9]{6}$' then
        raise exception 'Student ID must start with 02000 and contain exactly 11 digits.' using errcode = '22023';
    end if;
    return new;
end;
$$;

drop trigger if exists profiles_validate_student_id on public.profiles;
create trigger profiles_validate_student_id
before insert or update of student_id on public.profiles
for each row execute function public.validate_student_id();

drop trigger if exists profiles_reject_profanity on public.profiles;
create trigger profiles_reject_profanity
before insert or update of name on public.profiles
for each row execute function public.reject_profanity();

drop trigger if exists concerns_reject_profanity on public.concerns;
create trigger concerns_reject_profanity
before insert or update of subject, details on public.concerns
for each row execute function public.reject_profanity();

alter table public.profiles enable row level security;
alter table public.concerns enable row level security;
alter table public.notifications enable row level security;

-- Restrictive policies layer on top of existing permissive rules, so a broad
-- policy left from an earlier setup cannot let a held account read or write.
drop policy if exists "SYSTIM held account profile guard" on public.profiles;
create policy "SYSTIM held account profile guard" on public.profiles
as restrictive for select to authenticated
using ((id = (select auth.uid()) and not public.is_account_frozen()) or public.is_admin());

drop policy if exists "SYSTIM profile update guard" on public.profiles;
create policy "SYSTIM profile update guard" on public.profiles
as restrictive for update to authenticated
using ((id = (select auth.uid()) and not public.is_account_frozen()) or public.is_admin())
with check ((id = (select auth.uid()) and role = 'student' and not is_frozen and not public.is_admin()) or public.is_admin());

drop policy if exists "SYSTIM held account submission read guard" on public.concerns;
create policy "SYSTIM held account submission read guard" on public.concerns
as restrictive for select to authenticated
using ((user_id = (select auth.uid()) and not public.is_account_frozen()) or public.is_admin());

drop policy if exists "SYSTIM submission insert guard" on public.concerns;
create policy "SYSTIM submission insert guard" on public.concerns
as restrictive for insert to authenticated
with check (user_id = (select auth.uid()) and not public.is_account_frozen() and not public.is_admin());

drop policy if exists "SYSTIM submission update guard" on public.concerns;
create policy "SYSTIM submission update guard" on public.concerns
as restrictive for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "SYSTIM submission delete guard" on public.concerns;
create policy "SYSTIM submission delete guard" on public.concerns
as restrictive for delete to authenticated using (public.is_admin());

drop policy if exists "SYSTIM notification read guard" on public.notifications;
create policy "SYSTIM notification read guard" on public.notifications
as restrictive for select to authenticated
using ((recipient_id = (select auth.uid()) and not public.is_account_frozen()) or public.is_admin());

drop policy if exists "SYSTIM notification insert guard" on public.notifications;
create policy "SYSTIM notification insert guard" on public.notifications
as restrictive for insert to authenticated
with check (public.is_admin() or (not public.is_account_frozen() and recipient_id is null and exists (
    select 1 from public.concerns c
    where c.id = concern_id and c.user_id = (select auth.uid())
)));

drop policy if exists "SYSTIM notification update guard" on public.notifications;
create policy "SYSTIM notification update guard" on public.notifications
as restrictive for update to authenticated
using ((recipient_id = (select auth.uid()) and not public.is_account_frozen()) or public.is_admin())
with check ((recipient_id = (select auth.uid()) and not public.is_account_frozen()) or public.is_admin());

drop policy if exists "SYSTIM notification delete guard" on public.notifications;
create policy "SYSTIM notification delete guard" on public.notifications
as restrictive for delete to authenticated
using ((recipient_id = (select auth.uid()) and not public.is_account_frozen()) or public.is_admin());

-- Students may change their own profile fields without being able to edit
-- their role or account-hold columns.
grant usage on schema public to authenticated;
revoke all on public.profiles, public.concerns, public.notifications from anon;
grant select on public.profiles to authenticated;
revoke update on public.profiles from authenticated;
grant update (name, email, last_login) on public.profiles to authenticated;
grant select, insert, update on public.concerns to authenticated;
grant select, insert, update, delete on public.notifications to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- Prevent held accounts from uploading additional public concern images.
drop policy if exists "SYSTIM held account upload guard" on storage.objects;
create policy "SYSTIM held account upload guard" on storage.objects
as restrictive for insert to authenticated
with check (
    bucket_id = 'concern-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and not public.is_account_frozen()
);

commit;
