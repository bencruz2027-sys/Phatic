-- Phatic: what the iPhone widget needs. Run this after schema.sql, the same way:
-- Supabase > SQL Editor > paste > Run. It is safe to run again.
--
-- Each person gets one private widget key. It can only read what their widget
-- shows. It can't send, change or delete anything.

create table if not exists phatic.widget_keys (
  owner  uuid primary key references phatic.profiles(id) on delete cascade,
  secret text not null unique
         default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
);
alter table phatic.widget_keys enable row level security;

-- My key. Pass fresh = true to replace it, which turns off widgets using the old one.
create or replace function public.widget_key(fresh boolean default false) returns text
language plpgsql security definer set search_path = '' as $$
declare k text;
begin
  if not exists (select 1 from phatic.profiles where id = auth.uid()) then
    raise exception 'Please finish signing up first.'; end if;
  if fresh then delete from phatic.widget_keys where owner = auth.uid(); end if;
  insert into phatic.widget_keys (owner) values (auth.uid()) on conflict (owner) do nothing;
  select secret into k from phatic.widget_keys where owner = auth.uid();
  return k;
end $$;

-- One person, as the widget shows them. "person" is the name on my page; empty
-- means my first connection. The photo is only sent when it is a new one.
create or replace function public.widget_feed(key text, person text, have_photo uuid) returns json
language plpgsql stable security definer set search_path = '' as $$
declare me uuid; c record; ph record; msg record; nm text := lower(btrim(coalesce(person, '')));
begin
  select w.owner into me from phatic.widget_keys w where w.secret = widget_feed.key;
  if me is null then return json_build_object('problem', 'key'); end if;

  select x.* into c from (
    select k.id, k.created_at,
           case when k.a = me then k.a_label else k.b_label end as label,
           case when k.a = me then k.a_closeness else k.b_closeness end as closeness,
           o.id as other, o.status, o.status_at, o.status_seq
    from phatic.connections k
    join phatic.profiles o on o.id = case when k.a = me then k.b else k.a end
    where k.active and me in (k.a, k.b)) x
  where nm = '' or lower(x.label) = nm
  order by x.created_at limit 1;
  if c.id is null then return json_build_object('problem', 'person'); end if;

  select p.id, p.image into ph from phatic.photos p
    where p.connection = c.id and p.owner = c.other and p.status = c.status;
  select m.subject, m.body, m.created_at into msg from phatic.messages m
    where m.connection = c.id and m.sender = c.other and m.created_at > now() - interval '24 hours'
    order by m.id desc limit 1;

  return json_build_object(
    'id', c.id, 'label', c.label, 'closeness', c.closeness,
    'status', c.status, 'status_at', c.status_at, 'status_seq', c.status_seq,
    'can_wave', c.status_seq > 0 and not exists (select 1 from phatic.waves w
      where w.connection = c.id and w.sender = me and w.status_seq = c.status_seq),
    'message', case when msg.body is null then null else left(msg.body, 200) end,
    'message_at', msg.created_at,
    'photo', ph.id,
    'image', case when ph.id is distinct from have_photo then ph.image end);
end $$;

revoke all on function public.widget_key(boolean) from public, anon, authenticated;
revoke all on function public.widget_feed(text, text, uuid) from public, anon, authenticated;
grant execute on function public.widget_key(boolean) to authenticated;
grant execute on function public.widget_feed(text, text, uuid) to anon, authenticated;
