-- Mafia game: ephemeral rooms, no accounts.
-- Every player is identified by a random secret token kept in their browser.
-- Clients never touch tables directly: all reads and writes go through the
-- functions below (security definer), so hidden roles and the mafia chat
-- never leave the server for players who must not see them.

-- ───────────────────────── tables ─────────────────────────

create table if not exists public.rooms (
  id            uuid primary key default gen_random_uuid(),
  code          text not null unique,
  host_id       uuid,
  status        text not null default 'lobby' check (status in ('lobby','playing','finished')),
  phase         text not null default 'lobby' check (phase in ('lobby','night','day','vote','ended')),
  day_number    int  not null default 0,
  phase_ends_at timestamptz,
  settings      jsonb not null default '{"mafia":1,"godfather":true,"doctor":true,"detective":true,"bettor":true,"jester":true,"reveal_on_death":true}',
  winner        text,
  version       bigint not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table if not exists public.players (
  id          uuid primary key default gen_random_uuid(),
  room_id     uuid not null references public.rooms(id) on delete cascade,
  token_hash  text not null,
  name        text not null,
  seat        int  not null,
  alive       boolean not null default true,
  left_game   boolean not null default false,
  role        text,
  promoted    boolean not null default false,
  bet_target  uuid,
  bet_won     boolean not null default false,
  jester_won  boolean not null default false,
  joined_at   timestamptz not null default now(),
  unique (room_id, token_hash)
);
create unique index if not exists players_room_name on public.players (room_id, lower(name));

do $$ begin
  alter table public.rooms add constraint rooms_host_fk
    foreign key (host_id) references public.players(id) on delete set null;
exception when duplicate_object then null; end $$;

create table if not exists public.night_actions (
  room_id    uuid not null references public.rooms(id) on delete cascade,
  night      int  not null,
  actor_id   uuid not null references public.players(id) on delete cascade,
  kind       text not null check (kind in ('kill','protect','investigate','bet')),
  target_id  uuid not null references public.players(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp(),
  primary key (room_id, night, actor_id, kind)
);

create table if not exists public.votes (
  room_id    uuid not null references public.rooms(id) on delete cascade,
  day        int  not null,
  voter_id   uuid not null references public.players(id) on delete cascade,
  target_id  uuid references public.players(id) on delete cascade, -- null = skip
  created_at timestamptz not null default clock_timestamp(),
  primary key (room_id, day, voter_id)
);

create table if not exists public.messages (
  id         bigserial primary key,
  room_id    uuid not null references public.rooms(id) on delete cascade,
  channel    text not null check (channel in ('public','mafia')),
  sender_id  uuid not null references public.players(id) on delete cascade,
  body       text not null,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists messages_room on public.messages (room_id, id);

create table if not exists public.events (
  id         bigserial primary key,
  room_id    uuid not null references public.rooms(id) on delete cascade,
  day        int  not null,
  kind       text not null,
  payload    jsonb not null default '{}',
  audience   text not null default 'all' check (audience in ('all','mafia','player')),
  player_id  uuid references public.players(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists events_room on public.events (room_id, id);

-- Lock the tables: RLS on, no policies, no grants. Only the functions read them.
alter table public.rooms         enable row level security;
alter table public.players       enable row level security;
alter table public.night_actions enable row level security;
alter table public.votes         enable row level security;
alter table public.messages      enable row level security;
alter table public.events        enable row level security;
revoke all on public.rooms, public.players, public.night_actions, public.votes,
              public.messages, public.events from anon, authenticated, public;

-- ───────────────────────── helpers ─────────────────────────

create or replace function public._hash(p_token text) returns text
language sql immutable set search_path = public as $$
  select encode(sha256(convert_to(coalesce(p_token,''), 'UTF8')), 'hex')
$$;

create or replace function public._is_team(p_role text) returns boolean
language sql immutable as $$ select coalesce(p_role in ('mafia','godfather'), false) $$;

-- Finds the room and the calling player. Locks the room row when asked,
-- which serialises every change to one room.
create or replace function public._auth(p_code text, p_token text, p_lock boolean,
  out r public.rooms, out p public.players)
language plpgsql security definer set search_path = public as $$
begin
  if p_token is null or length(p_token) < 16 then raise exception 'BAD_TOKEN'; end if;
  if p_lock then
    select * into r from rooms where code = upper(trim(p_code)) for update;
  else
    select * into r from rooms where code = upper(trim(p_code));
  end if;
  if r.id is null then raise exception 'ROOM_NOT_FOUND'; end if;
  select * into p from players where room_id = r.id and token_hash = _hash(p_token);
  if p.id is null then raise exception 'NOT_IN_ROOM'; end if;
end $$;

-- Bumps the room version and pings every client subscribed to the room.
-- The ping carries no game data; clients re-read their own view with get_state.
create or replace function public._touch(p_room uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_code text; v_ver bigint;
begin
  update rooms set version = version + 1, updated_at = now()
   where id = p_room returning code, version into v_code, v_ver;
  begin
    perform realtime.send(jsonb_build_object('v', v_ver), 'sync', 'room-' || v_code, false);
  exception when others then null; -- realtime is optional; clients also poll
  end;
end $$;

create or replace function public._event(p_room uuid, p_day int, p_kind text,
  p_payload jsonb default '{}', p_audience text default 'all', p_player uuid default null)
returns void language sql security definer set search_path = public as $$
  insert into events (room_id, day, kind, payload, audience, player_id)
  values (p_room, p_day, p_kind, coalesce(p_payload,'{}'), p_audience, p_player)
$$;

create or replace function public._action_kind(p public.players) returns text
language sql immutable as $$
  select case
    when not p.alive or p.left_game then null
    when p.role = 'mafia' then 'kill'
    when p.role = 'godfather' and p.promoted then 'kill'
    when p.role = 'doctor' then 'protect'
    when p.role = 'detective' then 'investigate'
    when p.role = 'bettor' and p.bet_target is null then 'bet'
    else null end
$$;

-- Role shown in announcements only when the room reveals roles on death.
create or replace function public._public_role(p_room public.rooms, p_role text) returns text
language sql immutable as $$
  select case when coalesce((p_room.settings->>'reveal_on_death')::boolean, true) then p_role end
$$;

create or replace function public._check_bettor(p_room public.rooms, p_target uuid) returns void
language plpgsql security definer set search_path = public as $$
declare b record;
begin
  for b in update players set bet_won = true
            where room_id = p_room.id and role = 'bettor' and bet_target = p_target and not bet_won
            returning id
  loop
    perform _event(p_room.id, p_room.day_number, 'bettor_won',
                   jsonb_build_object('bettor', b.id, 'target', p_target));
  end loop;
end $$;

-- When the last mafia member dies, the godfather takes over the killing.
create or replace function public._promote_godfather(p_room public.rooms) returns void
language plpgsql security definer set search_path = public as $$
declare g uuid;
begin
  if exists (select 1 from players where room_id = p_room.id and role = 'mafia' and alive) then return; end if;
  update players set promoted = true
   where room_id = p_room.id and role = 'godfather' and alive and not promoted
   returning id into g;
  if g is not null then
    perform _event(p_room.id, p_room.day_number, 'godfather_promoted',
                   jsonb_build_object('player', g), 'mafia');
  end if;
end $$;

-- Ends the game when one side has won. Returns true if it ended.
create or replace function public._check_win(p_room public.rooms) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_team int; v_others int; v_winner text;
begin
  select count(*) filter (where _is_team(role)), count(*) filter (where not _is_team(role))
    into v_team, v_others
    from players where room_id = p_room.id and alive;
  if v_team = 0 then v_winner := 'town';
  elsif v_team >= v_others then v_winner := 'mafia';
  else return false; end if;
  update rooms set status = 'finished', phase = 'ended', phase_ends_at = null, winner = v_winner
   where id = p_room.id;
  perform _event(p_room.id, p_room.day_number, 'game_over', jsonb_build_object('winner', v_winner));
  return true;
end $$;

create or replace function public._night_complete(p_room public.rooms) returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (
    select 1 from players p
     where p.room_id = p_room.id
       and _action_kind(p) is not null
       and not exists (select 1 from night_actions a
                        where a.room_id = p_room.id and a.night = p_room.day_number
                          and a.actor_id = p.id and a.kind = _action_kind(p)))
$$;

create or replace function public._resolve_night(p_room public.rooms) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_night int := p_room.day_number;
  v_kill uuid; v_prot uuid; v_doc uuid; v_role text;
  a record; b record; v_pick uuid;
begin
  -- mafia target: most votes, ties go to the latest vote
  select target_id into v_kill from night_actions
   where room_id = p_room.id and night = v_night and kind = 'kill'
   group by target_id order by count(*) desc, max(created_at) desc limit 1;

  select target_id, actor_id into v_prot, v_doc from night_actions
   where room_id = p_room.id and night = v_night and kind = 'protect' limit 1;

  -- detective results, private to the detective. The godfather reads as innocent.
  for a in select n.actor_id, n.target_id, t.role from night_actions n
             join players t on t.id = n.target_id
            where n.room_id = p_room.id and n.night = v_night and n.kind = 'investigate'
  loop
    perform _event(p_room.id, v_night, 'investigation',
      jsonb_build_object('target', a.target_id, 'mafia', a.role = 'mafia'), 'player', a.actor_id);
  end loop;

  -- a bettor who never picked gets a random target
  for b in select id from players where room_id = p_room.id and role = 'bettor'
              and alive and bet_target is null
  loop
    select id into v_pick from players
     where room_id = p_room.id and alive and id <> b.id order by random() limit 1;
    if v_pick is not null then
      update players set bet_target = v_pick where id = b.id;
      perform _event(p_room.id, v_night, 'bet_auto', jsonb_build_object('target', v_pick), 'player', b.id);
    end if;
  end loop;

  if v_kill is not null and v_kill is not distinct from v_prot then
    perform _event(p_room.id, v_night, 'saved', jsonb_build_object('target', v_kill), 'player', v_doc);
    perform _event(p_room.id, v_night, 'night_result', jsonb_build_object('killed', null));
  elsif v_kill is not null then
    update players set alive = false where id = v_kill returning role into v_role;
    perform _event(p_room.id, v_night, 'night_result',
      jsonb_build_object('killed', v_kill, 'role', _public_role(p_room, v_role)));
    perform _check_bettor(p_room, v_kill);
  else
    perform _event(p_room.id, v_night, 'night_result', jsonb_build_object('killed', null));
  end if;

  perform _promote_godfather(p_room);
  if not _check_win(p_room) then
    update rooms set phase = 'day' where id = p_room.id;
  end if;
end $$;

create or replace function public._resolve_vote(p_room public.rooms) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_day int := p_room.day_number;
  v_top uuid; v_top_c int; v_second_c int; v_skips int; v_role text;
begin
  select v.target_id, count(*) into v_top, v_top_c from votes v
    join players t on t.id = v.target_id and t.alive
   where v.room_id = p_room.id and v.day = v_day
   group by v.target_id order by count(*) desc limit 1;
  select count(*) into v_second_c from votes v
    join players t on t.id = v.target_id and t.alive
   where v.room_id = p_room.id and v.day = v_day
   group by v.target_id order by count(*) desc offset 1 limit 1;
  select count(*) into v_skips from votes
   where room_id = p_room.id and day = v_day and target_id is null;

  if v_top is not null and coalesce(v_second_c, 0) < v_top_c and v_top_c > v_skips then
    update players set alive = false where id = v_top returning role into v_role;
    perform _event(p_room.id, v_day, 'voted_out',
      jsonb_build_object('target', v_top, 'votes', v_top_c, 'role', _public_role(p_room, v_role)));
    if v_role = 'jester' then
      update players set jester_won = true where id = v_top;
      perform _event(p_room.id, v_day, 'jester_won', jsonb_build_object('player', v_top));
    end if;
    perform _check_bettor(p_room, v_top);
  else
    perform _event(p_room.id, v_day, 'no_elimination', '{}');
  end if;

  perform _promote_godfather(p_room);
  if not _check_win(p_room) then
    update rooms set phase = 'night', day_number = day_number + 1 where id = p_room.id;
  end if;
end $$;

-- ───────────────────────── public API ─────────────────────────

create or replace function public.create_room(p_name text, p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_code text; v_room uuid; v_player uuid; v_name text := trim(p_name); i int := 0;
begin
  if v_name is null or char_length(v_name) not between 1 and 20 then raise exception 'BAD_NAME'; end if;
  if p_token is null or length(p_token) < 16 then raise exception 'BAD_TOKEN'; end if;
  -- nothing is kept: rooms idle for 12 hours are removed
  delete from rooms where updated_at < now() - interval '12 hours';
  loop
    i := i + 1;
    v_code := lpad((floor(random() * 10000))::int::text, 4, '0');
    begin
      insert into rooms (code) values (v_code) returning id into v_room;
      exit;
    exception when unique_violation then
      if i > 30 then raise exception 'NO_CODE'; end if;
    end;
  end loop;
  insert into players (room_id, token_hash, name, seat)
  values (v_room, _hash(p_token), v_name, 1) returning id into v_player;
  update rooms set host_id = v_player where id = v_room;
  return jsonb_build_object('code', v_code, 'player_id', v_player);
end $$;

create or replace function public.join_room(p_code text, p_name text, p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r rooms; v_player uuid; v_name text := trim(p_name); v_seat int;
begin
  if p_token is null or length(p_token) < 16 then raise exception 'BAD_TOKEN'; end if;
  select * into r from rooms where code = upper(trim(p_code)) for update;
  if r.id is null then raise exception 'ROOM_NOT_FOUND'; end if;
  select id into v_player from players where room_id = r.id and token_hash = _hash(p_token);
  if v_player is not null then
    return jsonb_build_object('code', r.code, 'player_id', v_player); -- rejoin
  end if;
  if r.status <> 'lobby' then raise exception 'GAME_IN_PROGRESS'; end if;
  if v_name is null or char_length(v_name) not between 1 and 20 then raise exception 'BAD_NAME'; end if;
  if (select count(*) from players where room_id = r.id) >= 10 then raise exception 'ROOM_FULL'; end if;
  if exists (select 1 from players where room_id = r.id and lower(name) = lower(v_name)) then
    raise exception 'NAME_TAKEN';
  end if;
  select coalesce(max(seat), 0) + 1 into v_seat from players where room_id = r.id;
  insert into players (room_id, token_hash, name, seat)
  values (r.id, _hash(p_token), v_name, v_seat) returning id into v_player;
  perform _touch(r.id);
  return jsonb_build_object('code', r.code, 'player_id', v_player);
end $$;

create or replace function public.leave_room(p_code text, p_token text) returns void
language plpgsql security definer set search_path = public as $$
declare v_a record; r rooms; p players; v_next uuid;
begin
  select * into v_a from _auth(p_code, p_token, true); r := v_a.r; p := v_a.p;
  if r.status = 'playing' then
    update players set alive = false, left_game = true where id = p.id;
    perform _event(r.id, r.day_number, 'left', jsonb_build_object('player', p.id));
    perform _promote_godfather(r);
    perform _check_win(r);
  else
    delete from players where id = p.id;
  end if;
  if r.host_id = p.id then
    select id into v_next from players where room_id = r.id and not left_game and id <> p.id
     order by joined_at limit 1;
    if v_next is null then
      delete from rooms where id = r.id;
      return;
    end if;
    update rooms set host_id = v_next where id = r.id;
  end if;
  perform _touch(r.id);
end $$;

create or replace function public.kick_player(p_code text, p_token text, p_player uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_a record; r rooms; p players;
begin
  select * into v_a from _auth(p_code, p_token, true); r := v_a.r; p := v_a.p;
  if r.host_id <> p.id then raise exception 'NOT_HOST'; end if;
  if r.status <> 'lobby' then raise exception 'NOT_IN_LOBBY'; end if;
  if p_player = p.id then raise exception 'BAD_TARGET'; end if;
  delete from players where id = p_player and room_id = r.id;
  perform _touch(r.id);
end $$;

create or replace function public.update_settings(p_code text, p_token text, p_settings jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v_a record; r rooms; p players; s jsonb; n jsonb := coalesce(p_settings, '{}');
begin
  select * into v_a from _auth(p_code, p_token, true); r := v_a.r; p := v_a.p;
  if r.host_id <> p.id then raise exception 'NOT_HOST'; end if;
  if r.status <> 'lobby' then raise exception 'NOT_IN_LOBBY'; end if;
  s := r.settings;
  s := jsonb_build_object(
    'mafia',           least(3, greatest(1, coalesce((n->>'mafia')::int, (s->>'mafia')::int))),
    'godfather',       coalesce((n->>'godfather')::boolean, (s->>'godfather')::boolean),
    'doctor',          coalesce((n->>'doctor')::boolean, (s->>'doctor')::boolean),
    'detective',       coalesce((n->>'detective')::boolean, (s->>'detective')::boolean),
    'bettor',          coalesce((n->>'bettor')::boolean, (s->>'bettor')::boolean),
    'jester',          coalesce((n->>'jester')::boolean, (s->>'jester')::boolean),
    'reveal_on_death', coalesce((n->>'reveal_on_death')::boolean, (s->>'reveal_on_death')::boolean)
  );
  update rooms set settings = s where id = r.id;
  perform _touch(r.id);
end $$;

create or replace function public.start_game(p_code text, p_token text) returns void
language plpgsql security definer set search_path = public as $$
declare v_a record; r rooms; p players; s jsonb; v_n int; v_roles text[] := '{}'; v_team int; i int;
begin
  select * into v_a from _auth(p_code, p_token, true); r := v_a.r; p := v_a.p;
  if r.host_id <> p.id then raise exception 'NOT_HOST'; end if;
  if r.status <> 'lobby' then raise exception 'NOT_IN_LOBBY'; end if;
  s := r.settings;
  select count(*) into v_n from players where room_id = r.id;
  if v_n < 4 then raise exception 'NOT_ENOUGH_PLAYERS'; end if;

  for i in 1..(s->>'mafia')::int loop v_roles := array_append(v_roles, 'mafia'); end loop;
  if (s->>'godfather')::boolean then v_roles := array_append(v_roles, 'godfather'); end if;
  v_team := cardinality(v_roles);
  if (s->>'doctor')::boolean    then v_roles := array_append(v_roles, 'doctor'); end if;
  if (s->>'detective')::boolean then v_roles := array_append(v_roles, 'detective'); end if;
  if (s->>'bettor')::boolean    then v_roles := array_append(v_roles, 'bettor'); end if;
  if (s->>'jester')::boolean    then v_roles := array_append(v_roles, 'jester'); end if;
  if v_team * 2 >= v_n then raise exception 'TOO_MANY_MAFIA'; end if;
  if cardinality(v_roles) > v_n then raise exception 'TOO_MANY_ROLES'; end if;
  while cardinality(v_roles) < v_n loop v_roles := array_append(v_roles, 'citizen'); end loop;

  delete from night_actions where room_id = r.id;
  delete from votes where room_id = r.id;
  delete from events where room_id = r.id;
  delete from messages where room_id = r.id;

  update players pl set role = v_roles[x.rn], alive = true, promoted = false,
         bet_target = null, bet_won = false, jester_won = false
    from (select id, row_number() over (order by random()) as rn
            from players where room_id = r.id) x
   where pl.id = x.id;

  update rooms set status = 'playing', phase = 'night', day_number = 1, winner = null
   where id = r.id;
  perform _event(r.id, 1, 'game_started', jsonb_build_object('players', v_n));
  perform _touch(r.id);
end $$;

create or replace function public.night_action(p_code text, p_token text, p_target uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_a record; r rooms; p players; t players; v_kind text; v_last uuid;
begin
  select * into v_a from _auth(p_code, p_token, true); r := v_a.r; p := v_a.p;
  if r.phase <> 'night' then raise exception 'WRONG_PHASE'; end if;
  v_kind := _action_kind(p);
  if v_kind is null then raise exception 'NO_ACTION'; end if;
  select * into t from players where id = p_target and room_id = r.id and alive;
  if t.id is null then raise exception 'BAD_TARGET'; end if;

  if v_kind = 'kill' and _is_team(t.role) then raise exception 'BAD_TARGET'; end if;
  if v_kind in ('investigate','bet') and t.id = p.id then raise exception 'BAD_TARGET'; end if;
  if v_kind = 'protect' then
    select target_id into v_last from night_actions
     where room_id = r.id and night = r.day_number - 1 and actor_id = p.id and kind = 'protect';
    if v_last = t.id then raise exception 'SAME_PROTECT'; end if;
  end if;

  insert into night_actions (room_id, night, actor_id, kind, target_id)
  values (r.id, r.day_number, p.id, v_kind, t.id)
  on conflict (room_id, night, actor_id, kind)
  do update set target_id = excluded.target_id, created_at = clock_timestamp();

  if v_kind = 'bet' then update players set bet_target = t.id where id = p.id; end if;

  if _night_complete(r) then perform _resolve_night(r); end if;
  perform _touch(r.id);
end $$;

-- The host moves the game on (no timers: the group talks on a call).
-- Night and vote also end by themselves once everyone has acted.
-- p_phase/p_day guard against a double tap moving two phases.
create or replace function public.advance(p_code text, p_token text, p_phase text, p_day int) returns void
language plpgsql security definer set search_path = public as $$
declare v_a record; r rooms; p players;
begin
  select * into v_a from _auth(p_code, p_token, true); r := v_a.r; p := v_a.p;
  if r.host_id <> p.id then raise exception 'NOT_HOST'; end if;
  if r.phase <> p_phase or r.day_number <> p_day then return; end if;
  if r.phase = 'night' then
    perform _resolve_night(r);
  elsif r.phase = 'day' then
    update rooms set phase = 'vote' where id = r.id;
  elsif r.phase = 'vote' then
    perform _resolve_vote(r);
  else
    return;
  end if;
  perform _touch(r.id);
end $$;

create or replace function public.cast_vote(p_code text, p_token text, p_target uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_a record; r rooms; p players;
begin
  select * into v_a from _auth(p_code, p_token, true); r := v_a.r; p := v_a.p;
  if r.phase <> 'vote' then raise exception 'WRONG_PHASE'; end if;
  if not p.alive then raise exception 'DEAD'; end if;
  if p_target is not null and (p_target = p.id or not exists (
       select 1 from players where id = p_target and room_id = r.id and alive)) then
    raise exception 'BAD_TARGET';
  end if;
  insert into votes (room_id, day, voter_id, target_id) values (r.id, r.day_number, p.id, p_target)
  on conflict (room_id, day, voter_id) do update set target_id = excluded.target_id, created_at = clock_timestamp();

  if not exists (select 1 from players pl where pl.room_id = r.id and pl.alive
                   and not exists (select 1 from votes v where v.room_id = r.id
                                     and v.day = r.day_number and v.voter_id = pl.id)) then
    perform _resolve_vote(r);
  end if;
  perform _touch(r.id);
end $$;

create or replace function public.send_message(p_code text, p_token text, p_channel text, p_body text) returns void
language plpgsql security definer set search_path = public as $$
declare v_a record; r rooms; p players; v_body text := trim(p_body);
begin
  select * into v_a from _auth(p_code, p_token, true); r := v_a.r; p := v_a.p;
  if v_body is null or char_length(v_body) not between 1 and 300 then raise exception 'BAD_MESSAGE'; end if;
  if p_channel = 'public' then
    if r.status = 'playing' and not (p.alive and r.phase in ('day','vote')) then
      raise exception 'CHAT_CLOSED';
    end if;
  elsif p_channel = 'mafia' then
    if r.status <> 'playing' or not _is_team(p.role) or not p.alive then raise exception 'CHAT_CLOSED'; end if;
  else
    raise exception 'BAD_CHANNEL';
  end if;
  insert into messages (room_id, channel, sender_id, body) values (r.id, p_channel, p.id, v_body);
  perform _touch(r.id);
end $$;

create or replace function public.play_again(p_code text, p_token text) returns void
language plpgsql security definer set search_path = public as $$
declare v_a record; r rooms; p players;
begin
  select * into v_a from _auth(p_code, p_token, true); r := v_a.r; p := v_a.p;
  if r.host_id <> p.id then raise exception 'NOT_HOST'; end if;
  if r.status <> 'finished' then raise exception 'NOT_FINISHED'; end if;
  delete from players where room_id = r.id and left_game;
  delete from night_actions where room_id = r.id;
  delete from votes where room_id = r.id;
  delete from events where room_id = r.id;
  delete from messages where room_id = r.id;
  update players set role = null, alive = true, promoted = false, bet_target = null,
         bet_won = false, jester_won = false where room_id = r.id;
  update rooms set status = 'lobby', phase = 'lobby', day_number = 0, winner = null,
         phase_ends_at = null where id = r.id;
  perform _touch(r.id);
end $$;

-- Everything the calling player is allowed to see, in one read.
create or replace function public.get_state(p_code text, p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_a record; r rooms; p players; v_team boolean; v_done boolean; v_reveal boolean;
  v_players jsonb; v_events jsonb; v_messages jsonb; v_votes jsonb; v_kills jsonb;
  v_my_target uuid; v_last_protect uuid;
begin
  select * into v_a from _auth(p_code, p_token, false); r := v_a.r; p := v_a.p;
  v_team := _is_team(p.role) and r.status <> 'lobby';
  v_done := r.status = 'finished';
  v_reveal := coalesce((r.settings->>'reveal_on_death')::boolean, true);

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.id, 'name', x.name, 'seat', x.seat, 'alive', x.alive, 'left', x.left_game,
      'is_host', x.id = r.host_id,
      'role', case when x.id = p.id or v_done
                     or (v_team and _is_team(x.role))
                     or (not x.alive and v_reveal and not x.left_game and r.status <> 'lobby')
                   then x.role end,
      'teammate', v_team and _is_team(x.role) and x.id <> p.id,
      'promoted', case when v_done or (v_team and _is_team(x.role)) then x.promoted else false end,
      'bet_target', case when v_done then x.bet_target end,
      'bet_won', x.bet_won, 'jester_won', x.jester_won,
      'voted', r.phase = 'vote' and exists (select 1 from votes v where v.room_id = r.id
                 and v.day = r.day_number and v.voter_id = x.id)
    ) order by x.seat), '[]') into v_players
  from players x where x.room_id = r.id;

  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'day', e.day, 'kind', e.kind,
      'payload', e.payload, 'audience', e.audience, 'at', e.created_at) order by e.id), '[]')
    into v_events
  from events e where e.room_id = r.id
    and (e.audience = 'all' or (e.audience = 'mafia' and v_team) or (e.audience = 'player' and e.player_id = p.id));

  select coalesce(jsonb_agg(m.j order by m.id), '[]') into v_messages from (
    select id, jsonb_build_object('id', id, 'channel', channel, 'sender', sender_id,
                                  'body', body, 'at', created_at) j
      from messages
     where room_id = r.id and (channel = 'public' or (channel = 'mafia' and v_team))
     order by id desc limit 200) m;

  if r.phase = 'vote' then
    select coalesce(jsonb_agg(jsonb_build_object('voter', voter_id, 'target', target_id)), '[]')
      into v_votes from votes where room_id = r.id and day = r.day_number;
  end if;

  if v_team and r.phase = 'night' then
    select coalesce(jsonb_agg(jsonb_build_object('actor', actor_id, 'target', target_id)), '[]')
      into v_kills from night_actions where room_id = r.id and night = r.day_number and kind = 'kill';
  end if;

  select target_id into v_my_target from night_actions
   where room_id = r.id and night = r.day_number and actor_id = p.id and r.phase = 'night'
   order by created_at desc limit 1;
  select target_id into v_last_protect from night_actions
   where room_id = r.id and night = r.day_number - 1 and actor_id = p.id and kind = 'protect';

  return jsonb_build_object(
    'server_now', now(),
    'room', jsonb_build_object('code', r.code, 'status', r.status, 'phase', r.phase,
        'day', r.day_number, 'ends_at', r.phase_ends_at, 'settings', r.settings,
        'winner', r.winner, 'host_id', r.host_id, 'version', r.version),
    'me', jsonb_build_object('id', p.id, 'name', p.name, 'alive', p.alive, 'role', p.role,
        'promoted', p.promoted, 'bet_target', p.bet_target, 'bet_won', p.bet_won,
        'jester_won', p.jester_won, 'action', case when r.phase = 'night' then _action_kind(p) end,
        'my_target', v_my_target, 'last_protect', v_last_protect),
    'players', v_players,
    'events', v_events,
    'messages', v_messages,
    'votes', coalesce(v_votes, '[]'),
    'team_kills', coalesce(v_kills, '[]')
  );
end $$;

-- ───────────────────────── grants ─────────────────────────
-- Supabase grants execute on new functions to anon by default: take it back
-- from the internal helpers, then open only the public API.
revoke execute on function public._hash(text), public._is_team(text),
  public._auth(text,text,boolean), public._touch(uuid),
  public._event(uuid,int,text,jsonb,text,uuid), public._action_kind(public.players),
  public._public_role(public.rooms,text), public._check_bettor(public.rooms,uuid),
  public._promote_godfather(public.rooms), public._check_win(public.rooms),
  public._night_complete(public.rooms), public._resolve_night(public.rooms),
  public._resolve_vote(public.rooms)
  from public, anon, authenticated;

grant execute on function
  public.create_room(text,text), public.join_room(text,text,text), public.leave_room(text,text),
  public.kick_player(text,text,uuid), public.update_settings(text,text,jsonb),
  public.start_game(text,text), public.night_action(text,text,uuid),
  public.advance(text,text,text,int), public.cast_vote(text,text,uuid),
  public.send_message(text,text,text,text), public.play_again(text,text),
  public.get_state(text,text)
  to anon, authenticated;

alter function public._is_team(text) set search_path = public;
alter function public._action_kind(public.players) set search_path = public;
alter function public._public_role(public.rooms, text) set search_path = public;
