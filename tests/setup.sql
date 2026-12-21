drop database if exists mafia_test;
create database mafia_test;
\c mafia_test
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
create schema realtime;
create table realtime.sent (id serial, payload jsonb, event text, topic text, private boolean);
create function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void
language sql as $$ insert into realtime.sent(payload,event,topic,private) values ($1,$2,$3,$4) $$;
grant usage on schema realtime to public;
grant all on realtime.sent to public;
grant usage, select on all sequences in schema realtime to public;
-- mimic Supabase default: anon can execute everything in public
alter default privileges in schema public grant execute on functions to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
