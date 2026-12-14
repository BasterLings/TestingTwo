-- Fixes the shared moderation trigger so each row type only reads its own fields.
create or replace function public.reject_profanity()
returns trigger
language plpgsql
set search_path = ''
as $$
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
