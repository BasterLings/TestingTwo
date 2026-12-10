-- =====================================================================
-- SYSTIM database setup
-- Paste this whole file into Supabase → SQL Editor → New query → Run.
-- Run it once, on a fresh project.
-- =====================================================================

-- ---------- Tables ----------

create table public.profiles (
    id          uuid primary key references auth.users on delete cascade,
    student_id  text,
    name        text,
    email       text,
    role        text not null default 'student' check (role in ('student', 'admin')),
    last_login  timestamptz,
    created_at  timestamptz default now()
);

create table public.concerns (
    id          bigint generated always as identity primary key,
    user_id     uuid not null default auth.uid() references public.profiles(id) on delete cascade,
    category    text not null,
    subject     text not null,
    details     text not null,
    photo_url   text,
    status      text not null default 'Pending' check (status in ('Pending', 'In Review', 'Resolved')),
    created_at  timestamptz default now(),
    updated_at  timestamptz
);

create table public.notifications (
    id            bigint generated always as identity primary key,
    recipient_id  uuid references public.profiles(id) on delete cascade,  -- empty = for admins
    concern_id    bigint references public.concerns(id) on delete cascade,
    type          text,
    title         text,
    message       text,
    read          boolean not null default false,
    created_at    timestamptz default now()
);

-- ---------- Create a profile automatically when someone signs up ----------

create function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
    insert into public.profiles (id, email, name, student_id)
    values (
        new.id,
        new.email,
        coalesce(new.raw_user_meta_data->>'name', 'Student'),
        coalesce(new.raw_user_meta_data->>'student_id', split_part(new.email, '@', 1))
    );
    return new;
end;
$$;

create trigger on_auth_user_created
    after insert on auth.users
    for each row execute function public.handle_new_user();

-- ---------- Helper: is the current user an admin? ----------

create function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
    select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

-- ---------- Let a user delete their own account (used by the Profile page) ----------

create function public.delete_my_account()
returns void language sql security definer set search_path = public as $$
    delete from auth.users where id = auth.uid();
$$;

-- ---------- Row Level Security: who can see and change what ----------

alter table public.profiles      enable row level security;
alter table public.concerns      enable row level security;
alter table public.notifications enable row level security;

-- Profiles: you see your own, admins see everyone.
create policy "profiles: read own or admin" on public.profiles
    for select using (id = auth.uid() or public.is_admin());
create policy "profiles: update own" on public.profiles
    for update using (id = auth.uid());

-- Students may only change these columns (so nobody can make themselves an admin).
revoke update on public.profiles from authenticated;
grant update (name, email, last_login) on public.profiles to authenticated;

-- Concerns: students see and submit their own; admins see all and change status.
create policy "concerns: read own or admin" on public.concerns
    for select using (user_id = auth.uid() or public.is_admin());
create policy "concerns: students submit" on public.concerns
    for insert with check (user_id = auth.uid() and status = 'Pending');
create policy "concerns: admins update" on public.concerns
    for update using (public.is_admin());

-- Notifications: you see your own; admins see the admin ones (recipient empty).
create policy "notifications: read" on public.notifications
    for select using (recipient_id = auth.uid() or (recipient_id is null and public.is_admin()));
create policy "notifications: create" on public.notifications
    for insert with check (auth.uid() is not null and (recipient_id is null or public.is_admin()));
create policy "notifications: mark read" on public.notifications
    for update using (recipient_id = auth.uid() or (recipient_id is null and public.is_admin()));

-- ---------- Photo storage ----------

insert into storage.buckets (id, name, public)
values ('concern-photos', 'concern-photos', true);

-- Logged-in users can upload, but only into a folder named after their own user id.
create policy "photos: upload own folder" on storage.objects
    for insert to authenticated
    with check (bucket_id = 'concern-photos' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------- Live updates (the notification bell) ----------

alter publication supabase_realtime add table public.notifications;

-- =====================================================================
-- AFTER running this: make your admin account.
-- 1. Authentication → Users → Add user (tick "Auto confirm user").
-- 2. Then run this, with that account's email:
--
--    update public.profiles set role = 'admin' where email = 'admin@yourschool.edu';
-- =====================================================================
