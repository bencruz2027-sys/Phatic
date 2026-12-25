-- Phatic: the whole database.
-- Paste this file into Supabase > SQL Editor and press Run. It is safe to run again.
--
-- Every table lives in the private "phatic" schema, which the website cannot
-- reach. The website can only call the functions at the bottom, and each one
-- checks who is asking.

create schema if not exists phatic;
revoke all on schema phatic from public;

-- ---------------------------------------------------------------- settings

-- "A day" for the daily points limit starts at midnight in this time zone.
create or replace function phatic.today() returns date
language sql stable set search_path = '' as
$$ select (now() at time zone 'America/Chicago')::date $$;

create or replace function phatic.daily_max() returns int
language sql immutable set search_path = '' as $$ select 8 $$;

create or replace function phatic.statuses() returns text[]
language sql immutable set search_path = '' as $$
  select array['studying','working','chilling','sleeping','happy','working out',
    'eating','reading','brainstorming','in-meeting','tired','bored','sad',
    'excited','anxious','missing you']
$$;

-- ------------------------------------------------------------------ tables

create table if not exists phatic.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  first_name  text not null check (length(first_name) between 1 and 40),
  phone       text not null default '',
  mottos      text[] not null,
  mind        text[] not null,
  status      text,
  status_at   timestamptz,
  status_seq  int not null default 0,       -- goes up by 1 on every change
  created_at  timestamptz not null default now()
);

create table if not exists phatic.invites (
  id          uuid primary key default gen_random_uuid(),
  token       text not null unique
              default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  from_user   uuid not null references phatic.profiles(id) on delete cascade,
  email       text not null,
  label       text not null,                -- what the sender calls them
  closeness   text not null check (closeness in ('romantic','family','friend')),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '14 days',
  unique (from_user, email)
);

create table if not exists phatic.connections (
  id            uuid primary key default gen_random_uuid(),
  a             uuid not null references phatic.profiles(id) on delete cascade, -- invited
  b             uuid not null references phatic.profiles(id) on delete cascade, -- accepted
  a_label       text not null,              -- what a calls b
  b_label       text not null,              -- what b calls a
  a_closeness   text not null,
  b_closeness   text not null,
  active        boolean not null default false,  -- false = a still has to approve
  points        int not null default 0 check (points >= 0),
  waiting_on    uuid,                       -- who owes a reply
  waiting_since timestamptz,
  penalties     int not null default 0,     -- missed days already charged
  created_at    timestamptz not null default now(),
  check (a <> b)
);
create unique index if not exists one_connection_per_pair
  on phatic.connections (least(a, b), greatest(a, b));

create table if not exists phatic.messages (
  id         bigint generated always as identity primary key,
  connection uuid not null references phatic.connections(id) on delete cascade,
  sender     uuid not null references phatic.profiles(id) on delete cascade,
  subject    text not null default '',
  body       text not null,
  read_at    timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists messages_by_connection on phatic.messages (connection, id desc);

create table if not exists phatic.waves (
  connection uuid not null references phatic.connections(id) on delete cascade,
  sender     uuid not null references phatic.profiles(id) on delete cascade,
  status_seq int not null,
  words      text not null,
  created_at timestamptz not null default now(),
  primary key (connection, sender, status_seq)     -- one wave per status change
);

create table if not exists phatic.points_log (
  id         bigint generated always as identity primary key,
  connection uuid not null references phatic.connections(id) on delete cascade,
  kind       text not null check (kind in ('messages','wave')),
  amount     int not null,
  day        date not null
);
create index if not exists points_by_day on phatic.points_log (connection, day);

create table if not exists phatic.plans (
  id         bigint generated always as identity primary key,
  connection uuid not null references phatic.connections(id) on delete cascade,
  body       text not null,
  created_at timestamptz not null default now()
);

-- The photo "owner" shows to the other person in this one connection.
create table if not exists phatic.photos (
  id         uuid not null default gen_random_uuid(),
  connection uuid not null references phatic.connections(id) on delete cascade,
  owner      uuid not null references phatic.profiles(id) on delete cascade,
  status     text not null,
  image      text not null,
  thumb      text not null,
  primary key (connection, owner, status)
);
create unique index if not exists photos_by_id on phatic.photos (id);

alter table phatic.profiles    enable row level security;
alter table phatic.invites     enable row level security;
alter table phatic.connections enable row level security;
alter table phatic.messages    enable row level security;
alter table phatic.waves       enable row level security;
alter table phatic.points_log  enable row level security;
alter table phatic.plans       enable row level security;
alter table phatic.photos      enable row level security;

-- ----------------------------------------------------------------- helpers

create or replace function phatic.clean_list(items text[], lo int, hi int, what text)
returns text[] language plpgsql immutable set search_path = '' as $$
declare out text[];
begin
  select coalesce(array_agg(left(btrim(x), 160) order by n), '{}') into out
  from unnest(items) with ordinality t(x, n) where btrim(x) <> '';
  if cardinality(out) < lo or cardinality(out) > hi then
    raise exception '%', what;
  end if;
  return out;
end $$;

create or replace function phatic.my_email() returns text
language sql stable security definer set search_path = '' as $$
  select lower(email) from auth.users
  where id = auth.uid() and email_confirmed_at is not null
$$;

-- The active connection, only if the person asking is in it.
create or replace function phatic.mine(conn uuid) returns phatic.connections
language plpgsql stable security definer set search_path = '' as $$
declare c phatic.connections;
begin
  select * into c from phatic.connections
  where id = conn and active and auth.uid() in (a, b);
  if not found then raise exception 'That connection is not available.'; end if;
  return c;
end $$;

-- Take 3 points for each full 24 hours a message has gone unanswered.
create or replace function phatic.settle(conn uuid) returns void
language sql security definer set search_path = '' as $$
  update phatic.connections c
  set points = greatest(0, points
        - 3 * (floor(extract(epoch from now() - waiting_since) / 86400)::int - penalties)),
      penalties = floor(extract(epoch from now() - waiting_since) / 86400)::int
  where id = conn and waiting_since is not null
    and floor(extract(epoch from now() - waiting_since) / 86400)::int > penalties
$$;

-- Give points, never past the daily limit. Returns what was given.
create or replace function phatic.award(conn uuid, what text, amount int) returns int
language plpgsql security definer set search_path = '' as $$
declare given int; so_far int;
begin
  perform 1 from phatic.connections where id = conn for update;
  select coalesce(sum(l.amount), 0) into so_far
    from phatic.points_log l where l.connection = conn and l.day = phatic.today();
  given := least(award.amount, phatic.daily_max() - so_far);
  if given <= 0 then return 0; end if;
  insert into phatic.points_log (connection, kind, amount, day)
    values (conn, what, given, phatic.today());
  update phatic.connections set points = points + given where id = conn;
  return given;
end $$;

-- ------------------------------------------ what the website is allowed to do

-- Who sent this link? Shown on the sign-up page.
create or replace function public.peek_invite(invite_token text) returns text
language sql stable security definer set search_path = '' as $$
  select p.first_name from phatic.invites i join phatic.profiles p on p.id = i.from_user
  where i.token = invite_token and i.expires_at > now()
$$;

-- Finish sign-up. Only the very first person can join without an invite.
create or replace function public.join_phatic(
  first_name text, phone text, mottos text[], mind text[], invite_token text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare inv phatic.invites; me uuid := auth.uid();
begin
  if me is null then raise exception 'Please sign in first.'; end if;
  if exists (select 1 from phatic.profiles where id = me) then return; end if;
  lock table phatic.profiles in share row exclusive mode;

  select * into inv from phatic.invites i
    where i.token = invite_token and i.expires_at > now();
  if inv.id is null
     and exists (select 1 from phatic.profiles)
     and not exists (select 1 from phatic.invites i
                     where i.email = phatic.my_email() and i.expires_at > now()) then
    raise exception 'Phatic is invite only. Ask someone who uses it to send you a link.';
  end if;

  insert into phatic.profiles (id, first_name, phone, mottos, mind) values (
    me, left(btrim(join_phatic.first_name), 40), left(btrim(coalesce(join_phatic.phone, '')), 30),
    phatic.clean_list(join_phatic.mottos, 3, 3, 'Please write 3 mottos.'),
    phatic.clean_list(join_phatic.mind, 1, 3, 'Please write 1 to 3 things on your mind.'));

  -- Came through a link: tied to the sender, who still has to approve.
  if inv.id is not null then
    insert into phatic.connections (a, b, a_label, b_label, a_closeness, b_closeness)
    select inv.from_user, me, inv.label, p.first_name, inv.closeness, inv.closeness
      from phatic.profiles p where p.id = inv.from_user;
    delete from phatic.invites where id = inv.id;
  end if;
end $$;

create or replace function public.set_mottos(items text[]) returns void
language sql security definer set search_path = '' as $$
  update phatic.profiles set mottos = phatic.clean_list(items, 3, 3, 'Please keep 3 mottos.')
  where id = auth.uid()
$$;

create or replace function public.set_mind(items text[]) returns void
language sql security definer set search_path = '' as $$
  update phatic.profiles
  set mind = phatic.clean_list(items, 1, 3, 'Please keep 1 to 3 things here.')
  where id = auth.uid()
$$;

create or replace function public.set_status(new_status text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not new_status = any (phatic.statuses()) then raise exception 'Unknown status.'; end if;
  update phatic.profiles
  set status = new_status, status_at = now(), status_seq = status_seq + 1
  where id = auth.uid() and status is distinct from new_status;
end $$;

create or replace function public.create_invite(their_email text, label text, closeness text)
returns text language plpgsql security definer set search_path = '' as $$
declare t text; e text := lower(btrim(their_email));
begin
  if not exists (select 1 from phatic.profiles where id = auth.uid()) then
    raise exception 'Please finish signing up first.'; end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Please check the email address.'; end if;
  if e = phatic.my_email() then raise exception 'That is your own email.'; end if;
  if btrim(create_invite.label) = '' then raise exception 'Please add a name for them.'; end if;
  if exists (select 1 from phatic.connections c join auth.users u
               on u.id = case when c.a = auth.uid() then c.b else c.a end
             where auth.uid() in (c.a, c.b) and lower(u.email) = e) then
    raise exception 'You are already connected, or waiting for a yes.'; end if;
  insert into phatic.invites as i (from_user, email, label, closeness)
    values (auth.uid(), e, left(btrim(create_invite.label), 24), create_invite.closeness)
  on conflict (from_user, email) do update
    set label = excluded.label, closeness = excluded.closeness,
        created_at = now(), expires_at = now() + interval '14 days'
  returning i.token into t;
  return t;
end $$;

create or replace function public.cancel_invite(invite uuid) returns void
language sql security definer set search_path = '' as $$
  delete from phatic.invites where id = invite and from_user = auth.uid()
$$;

-- An existing user opened someone's link: works like signing up through it.
create or replace function public.claim_invite(invite_token text) returns void
language plpgsql security definer set search_path = '' as $$
declare inv phatic.invites;
begin
  select * into inv from phatic.invites where token = invite_token and expires_at > now();
  if inv.id is null or inv.from_user = auth.uid() or inv.email = phatic.my_email()
     or not exists (select 1 from phatic.profiles where id = auth.uid()) then return; end if;
  insert into phatic.connections (a, b, a_label, b_label, a_closeness, b_closeness)
  select inv.from_user, auth.uid(), inv.label, p.first_name, inv.closeness, inv.closeness
    from phatic.profiles p where p.id = inv.from_user
  on conflict do nothing;
  delete from phatic.invites where id = inv.id;
end $$;

-- A request sent to my own email. My yes completes it.
create or replace function public.answer_request(invite uuid, yes boolean, label text, closeness text)
returns void language plpgsql security definer set search_path = '' as $$
declare inv phatic.invites;
begin
  select * into inv from phatic.invites
    where id = invite and email = phatic.my_email() and expires_at > now();
  if inv.id is null then raise exception 'That request is no longer available.'; end if;
  if yes then
    if btrim(coalesce(answer_request.label, '')) = '' then raise exception 'Please add a name for them.'; end if;
    if answer_request.closeness not in ('romantic','family','friend') then
      raise exception 'Please choose how close you are.'; end if;
    insert into phatic.connections (a, b, a_label, b_label, a_closeness, b_closeness, active)
      values (inv.from_user, auth.uid(), inv.label, left(btrim(answer_request.label), 24),
              inv.closeness, answer_request.closeness, true)
      on conflict do nothing;
    -- If I had also invited them, that invite is done too.
    delete from phatic.invites i using auth.users u
      where i.from_user = auth.uid() and u.id = inv.from_user and i.email = lower(u.email);
  end if;
  delete from phatic.invites where id = inv.id;
end $$;

-- Someone joined through my link. I say yes or no.
create or replace function public.approve(conn uuid, yes boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if yes then
    update phatic.connections set active = true where id = conn and a = auth.uid();
  else
    delete from phatic.connections where id = conn and a = auth.uid() and not active;
  end if;
end $$;

create or replace function public.edit_connection(conn uuid, label text, closeness text)
returns void language plpgsql security definer set search_path = '' as $$
declare c phatic.connections := phatic.mine(conn); l text := left(btrim(label), 24);
begin
  if l = '' then raise exception 'Please add a name for them.'; end if;
  if edit_connection.closeness not in ('romantic','family','friend') then
    raise exception 'Please choose how close you are.'; end if;
  if c.a = auth.uid() then
    update phatic.connections set a_label = l, a_closeness = edit_connection.closeness where id = conn;
  else
    update phatic.connections set b_label = l, b_closeness = edit_connection.closeness where id = conn;
  end if;
end $$;

create or replace function public.remove_connection(conn uuid) returns void
language sql security definer set search_path = '' as $$
  delete from phatic.connections where id = conn and auth.uid() in (a, b)
$$;

create or replace function public.send_message(conn uuid, subject text, body text) returns int
language plpgsql security definer set search_path = '' as $$
declare c phatic.connections := phatic.mine(conn); me uuid := auth.uid(); got int := 0;
begin
  if btrim(coalesce(body, '')) = '' then raise exception 'Please write a message.'; end if;
  perform phatic.settle(conn);
  select * into c from phatic.connections where id = conn for update;
  insert into phatic.messages (connection, sender, subject, body)
    values (conn, me, left(btrim(coalesce(send_message.subject, '')), 120),
            left(btrim(send_message.body), 5000));
  if c.waiting_on = me and now() - c.waiting_since < interval '24 hours'
     and not exists (select 1 from phatic.points_log l
                     where l.connection = conn and l.kind = 'messages' and l.day = phatic.today()) then
    got := phatic.award(conn, 'messages', 3);
  end if;
  -- Now it is the other person's turn. Writing twice does not restart their clock.
  if c.waiting_on is distinct from (case when c.a = me then c.b else c.a end) then
    update phatic.connections
      set waiting_on = case when c.a = me then c.b else c.a end,
          waiting_since = now(), penalties = 0
      where id = conn;
  end if;
  return got;
end $$;

-- The 50 newest messages. Reading them marks theirs as read.
create or replace function public.read_messages(conn uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare c phatic.connections := phatic.mine(conn); out json;
begin
  update phatic.messages set read_at = now()
    where connection = conn and sender <> auth.uid() and read_at is null;
  select coalesce(json_agg(json_build_object('mine', m.sender = auth.uid(), 'subject', m.subject,
           'body', m.body, 'at', m.created_at) order by m.id desc), '[]') into out
  from (select * from phatic.messages where connection = conn order by id desc limit 50) m;
  return out;
end $$;

create or replace function public.send_wave(conn uuid, words text) returns int
language plpgsql security definer set search_path = '' as $$
declare c phatic.connections := phatic.mine(conn); seq int; n int;
begin
  select status_seq into seq from phatic.profiles
    where id = case when c.a = auth.uid() then c.b else c.a end;
  if seq = 0 then raise exception 'They have not set a status yet.'; end if;
  insert into phatic.waves (connection, sender, status_seq, words)
    values (conn, auth.uid(), seq, left(send_wave.words, 40)) on conflict do nothing;
  get diagnostics n = row_count;
  if n = 0 then return 0; end if;
  perform phatic.settle(conn);
  return phatic.award(conn, 'wave', 1);
end $$;

create or replace function public.add_plan(conn uuid, body text) returns void
language plpgsql security definer set search_path = '' as $$
declare c phatic.connections := phatic.mine(conn);
begin
  if btrim(add_plan.body) = '' then raise exception 'Please write the plan.'; end if;
  insert into phatic.plans (connection, body) values (conn, left(btrim(add_plan.body), 160));
end $$;

create or replace function public.remove_plan(plan bigint) returns void
language sql security definer set search_path = '' as $$
  delete from phatic.plans p using phatic.connections c
  where p.id = plan and c.id = p.connection and c.active and auth.uid() in (c.a, c.b)
$$;

-- The photo I show this one person for this one status.
create or replace function public.set_photo(conn uuid, for_status text, image text, thumb text)
returns void language plpgsql security definer set search_path = '' as $$
declare c phatic.connections := phatic.mine(conn);
begin
  if not for_status = any (phatic.statuses()) then raise exception 'Unknown status.'; end if;
  if image !~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$' or length(image) > 700000
     or thumb !~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$' or length(thumb) > 80000 then
    raise exception 'That photo could not be used. Please try another one.'; end if;
  insert into phatic.photos (connection, owner, status, image, thumb)
    values (conn, auth.uid(), for_status, set_photo.image, set_photo.thumb)
  on conflict (connection, owner, status) do update
    set id = gen_random_uuid(), image = excluded.image, thumb = excluded.thumb;
end $$;

create or replace function public.remove_photo(conn uuid, for_status text) returns void
language sql security definer set search_path = '' as $$
  delete from phatic.photos where connection = conn and owner = auth.uid() and status = for_status
$$;

create or replace function public.my_photos(conn uuid) returns json
language plpgsql stable security definer set search_path = '' as $$
declare c phatic.connections := phatic.mine(conn);
begin
  return (select coalesce(json_object_agg(status, thumb), '{}') from phatic.photos
          where connection = conn and owner = auth.uid());
end $$;

create or replace function public.get_photo(photo uuid) returns text
language sql stable security definer set search_path = '' as $$
  select p.image from phatic.photos p join phatic.connections c on c.id = p.connection
  where p.id = photo and c.active and auth.uid() in (c.a, c.b)
$$;

-- Everything the pages show, in one call.
create or replace function public.hub() returns json
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); p phatic.profiles;
begin
  if me is null then raise exception 'Please sign in first.'; end if;
  select * into p from phatic.profiles where id = me;
  if p.id is null then return json_build_object('profile', null); end if;
  perform phatic.settle(c.id) from phatic.connections c where c.active and me in (c.a, c.b);

  return json_build_object(
    'profile', json_build_object('first_name', p.first_name, 'mottos', p.mottos, 'mind', p.mind,
                                 'status', p.status, 'status_at', p.status_at),
    'requests', (select coalesce(json_agg(json_build_object('id', i.id, 'from', f.first_name,
                   'closeness', i.closeness) order by i.created_at), '[]')
                 from phatic.invites i join phatic.profiles f on f.id = i.from_user
                 where i.email = phatic.my_email() and i.expires_at > now()),
    'approvals', (select coalesce(json_agg(json_build_object('id', c.id, 'label', c.a_label,
                    'first_name', o.first_name, 'email', u.email) order by c.created_at), '[]')
                  from phatic.connections c join phatic.profiles o on o.id = c.b
                  join auth.users u on u.id = c.b
                  where c.a = me and not c.active),
    'waiting', (select coalesce(json_agg(c.b_label order by c.created_at), '[]')
                from phatic.connections c where c.b = me and not c.active),
    'invites', (select coalesce(json_agg(json_build_object('id', i.id, 'label', i.label,
                  'email', i.email, 'token', i.token) order by i.created_at), '[]')
                from phatic.invites i where i.from_user = me and i.expires_at > now()),
    'connections', (select coalesce(json_agg(json_build_object(
        'id', c.id,
        'label', case when c.a = me then c.a_label else c.b_label end,
        'closeness', case when c.a = me then c.a_closeness else c.b_closeness end,
        'points', c.points,
        'mottos', o.mottos, 'mind', o.mind,
        'status', o.status, 'status_at', o.status_at, 'status_seq', o.status_seq,
        'photo', (select ph.id from phatic.photos ph where ph.connection = c.id
                  and ph.owner = o.id and ph.status = o.status),
        'can_wave', o.status_seq > 0 and not exists (select 1 from phatic.waves w
            where w.connection = c.id and w.sender = me and w.status_seq = o.status_seq),
        'their_wave', (select json_build_object('words', w.words, 'at', w.created_at)
            from phatic.waves w where w.connection = c.id and w.sender = o.id
            and w.status_seq = p.status_seq),
        'latest', (select json_build_object('subject', m.subject, 'body', left(m.body, 200),
              'at', m.created_at, 'unread', m.read_at is null)
            from phatic.messages m where m.connection = c.id and m.sender = o.id
            order by m.id desc limit 1),
        'my_turn', coalesce(c.waiting_on = me, false),
        'plans', (select coalesce(json_agg(json_build_object('id', pl.id, 'body', pl.body)
            order by pl.id), '[]') from phatic.plans pl where pl.connection = c.id)
      ) order by c.created_at), '[]')
      from phatic.connections c
      join phatic.profiles o on o.id = case when c.a = me then c.b else c.a end
      where c.active and me in (c.a, c.b)));
end $$;

-- ------------------------------------------------------------- who may call

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname, n.nspname
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'phatic' or (n.nspname = 'public' and p.proname in (
             'peek_invite','join_phatic','set_mottos','set_mind','set_status','create_invite',
             'cancel_invite','claim_invite','answer_request','approve','edit_connection',
             'remove_connection','send_message','read_messages','send_wave','add_plan',
             'remove_plan','set_photo','remove_photo','my_photos','get_photo','hub'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.nspname = 'public' then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end $$;
grant execute on function public.peek_invite(text) to anon;
