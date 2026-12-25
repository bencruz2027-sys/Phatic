// A throwaway Postgres that looks enough like Supabase to run the schema.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

export async function makeDb() {
  const pg = new PGlite();
  await pg.exec(`
    create role anon; create role authenticated;
    create schema auth; grant usage on schema auth to anon, authenticated;
    create table auth.users (id uuid primary key default gen_random_uuid(), email text unique,
      email_confirmed_at timestamptz default now());
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('test.uid', true), '')::uuid $$;`);
  const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  await pg.exec(schema);
  await pg.exec(schema); // running it twice must be safe
  const widget = readFileSync(new URL('../supabase/widget.sql', import.meta.url), 'utf8');
  await pg.exec(widget);
  await pg.exec(widget);
  await pg.exec(schema); // and running the first file again later must not break the widget

  let queue = Promise.resolve();
  const as = (uid, fn, args = {}, raw) => {
    const run = () => pg.transaction(async (tx) => {
      await tx.query(`select set_config('test.uid', $1, true)`, [uid ?? '']);
      await tx.exec(`set local role ${uid ? 'authenticated' : 'anon'}`);
      if (raw) return (await tx.query(raw)).rows;
      const keys = Object.keys(args ?? {});
      const list = keys.map((k, i) => `${k} => $${i + 1}`).join(', ');
      return (await tx.query(`select public.${fn}(${list}) as r`, keys.map((k) => args[k]))).rows[0].r;
    });
    const p = queue.then(run, run);
    queue = p.catch(() => {});
    return p;
  };
  return {
    as,
    sql: async (q, a) => (await pg.query(q, a)).rows,
    user: async (email) => (await pg.query(
      `insert into auth.users (email) values ($1) on conflict (email) do update set email = excluded.email returning id`,
      [email])).rows[0].id,
  };
}
