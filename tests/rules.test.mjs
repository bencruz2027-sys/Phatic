// Runs supabase/schema.sql in a real Postgres (PGlite) and checks the rules.
//   npm install && npm test
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb } from './db.mjs';

let db, as, sql, ben, sofia, mom, eve;
const minds = ['one'], mottos = ['a', 'b', 'c'];
const hub = async (u) => as(u, 'hub');
const conn = async (u) => (await hub(u)).connections[0];
// Pretend time has passed for one connection.
const age = (id, hours) => sql(`update phatic.connections
  set waiting_since = waiting_since - interval '${hours} hours' where id = $1`, [id]);
const newDay = () => sql(`update phatic.points_log set day = day - 1`);

before(async () => {
  ({ as, sql, user: db } = await makeDb());
  ben = await db('ben@example.com'); sofia = await db('sofia@example.com');
  mom = await db('mom@example.com'); eve = await db('eve@example.com');
});

test('first person can join alone, strangers cannot', async () => {
  await as(ben, 'join_phatic', { first_name: 'Ben', phone: '', mottos, mind: minds });
  await assert.rejects(as(eve, 'join_phatic', { first_name: 'Eve', phone: '', mottos, mind: minds }), /invite only/);
});

test('sign-up needs 3 mottos and 1 to 3 thoughts', async () => {
  const token = await as(ben, 'create_invite', { their_email: 'Sofia@Example.com', label: 'Sofia', closeness: 'romantic' });
  const j = (m, t) => as(sofia, 'join_phatic', { first_name: 'Sofia', phone: '1', mottos: m, mind: t, invite_token: token });
  await assert.rejects(j(['a', ' ', 'c'], minds), /3 mottos/);
  await assert.rejects(j(mottos, []), /1 to 3/);
});

test('joining by link waits for approval, then opens on both sides', async () => {
  const token = (await hub(ben)).invites[0].token;
  assert.equal(await as(null, 'peek_invite', { invite_token: token }), 'Ben');
  await as(sofia, 'join_phatic', { first_name: 'Sofia', phone: '1', mottos, mind: minds, invite_token: token });
  assert.equal((await hub(sofia)).connections.length, 0);
  assert.deepEqual((await hub(sofia)).waiting, ['Ben']);
  const id = (await hub(ben)).approvals[0].id;
  await as(sofia, 'approve', { conn: id, yes: true });           // not hers to approve
  assert.equal((await hub(sofia)).connections.length, 0);
  await as(ben, 'approve', { conn: id, yes: true });
  assert.equal((await conn(ben)).label, 'Sofia');
  assert.equal((await conn(sofia)).label, 'Ben');
});

test('waves: +1 per status change, once each', async () => {
  const id = (await conn(ben)).id;
  assert.equal((await conn(sofia)).can_wave, false);
  for (const [i, s] of ['happy', 'eating', 'studying'].entries()) {
    await as(ben, 'set_status', { new_status: s });
    assert.equal((await conn(sofia)).can_wave, true);
    assert.equal(await as(sofia, 'send_wave', { conn: id, words: 'Yakap' }), 1);
    assert.equal(await as(sofia, 'send_wave', { conn: id, words: 'Yakap' }), 0);
    assert.equal((await conn(ben)).points, i + 1);
  }
  await as(ben, 'set_status', { new_status: 'studying' });        // same status is not a change
  assert.equal((await conn(sofia)).can_wave, false);
  assert.equal((await conn(ben)).their_wave.words, 'Yakap');
});

test('messages: +3 for a reply within 24 hours, once a day', async () => {
  const id = (await conn(ben)).id;
  assert.equal(await as(sofia, 'send_message', { conn: id, subject: 'hi', body: 'hello' }), 0);
  await age(id, 23);
  assert.equal(await as(ben, 'send_message', { conn: id, subject: '', body: 'hey' }), 3);
  assert.equal(await as(sofia, 'send_message', { conn: id, subject: '', body: 'again' }), 0);
  assert.equal((await conn(ben)).points, 6);
});

test('never more than 8 points in a day', async () => {
  const id = (await conn(ben)).id;
  for (const s of ['tired', 'bored', 'excited', 'reading'])  {
    await as(ben, 'set_status', { new_status: s });
    await as(sofia, 'send_wave', { conn: id, words: 'x' });
  }
  assert.equal((await conn(ben)).points, 8);
  assert.equal((await conn(sofia)).points, 8);
});

test('your example: sent day 1, answered day 4, costs 6', async () => {
  const id = (await conn(ben)).id;
  await newDay();
  await as(ben, 'send_message', { conn: id, subject: '', body: 'reset' });  // answers sofia: +3 = 11
  assert.equal((await conn(ben)).points, 11);
  await age(id, 60);                                                        // now two full days late
  assert.equal((await conn(ben)).points, 5);
  assert.equal((await conn(ben)).points, 5);                                // charged only once
  assert.equal(await as(sofia, 'send_message', { conn: id, subject: '', body: 'late' }), 0);
  assert.equal((await conn(ben)).points, 5);
});

test('points never go below zero, and writing twice does not restart the clock', async () => {
  const id = (await conn(ben)).id;
  await age(id, 20);
  await as(sofia, 'send_message', { conn: id, subject: '', body: 'still me' });
  await age(id, 5);
  assert.equal((await conn(ben)).points, 2);
  await age(id, 24 * 30);
  assert.equal((await conn(ben)).points, 0);
});

test('photos belong to one status, one person and one connection', async () => {
  const id = (await conn(ben)).id;
  const img = (s) => 'data:image/jpeg;base64,' + Buffer.from(s).toString('base64');
  await as(sofia, 'set_photo', { conn: id, for_status: 'happy', image: img('sofia'), thumb: img('t') });
  await as(ben, 'set_photo', { conn: id, for_status: 'happy', image: img('ben'), thumb: img('t') });
  await as(sofia, 'set_status', { new_status: 'happy' });
  await as(ben, 'set_status', { new_status: 'happy' });
  assert.equal(await as(ben, 'get_photo', { photo: (await conn(ben)).photo }), img('sofia'));
  assert.equal(await as(sofia, 'get_photo', { photo: (await conn(sofia)).photo }), img('ben'));
  await assert.rejects(as(ben, 'set_photo', { conn: id, for_status: 'happy', image: 'javascript:1', thumb: 'x' }), /could not be used/);

  // Same status, second connection: no photo of its own, so none is shown.
  await as(ben, 'create_invite', { their_email: 'mom@example.com', label: 'Mom', closeness: 'family' });
  await as(mom, 'join_phatic', { first_name: 'Ana', phone: '', mottos, mind: minds });
  const req = (await hub(mom)).requests[0];
  await as(mom, 'answer_request', { invite: req.id, yes: true, label: 'Benny', closeness: 'family' });
  assert.equal((await conn(mom)).label, 'Benny');
  assert.equal((await conn(mom)).status, 'happy');
  assert.equal((await conn(mom)).photo, null);
  assert.equal((await conn(mom)).points, 0);
});

test('other people cannot see or touch a connection', async () => {
  const id = (await conn(sofia)).id, photo = (await conn(sofia)).photo;
  assert.equal(await as(mom, 'get_photo', { photo }), null);
  for (const [f, a] of [['read_messages', {}], ['send_message', { subject: '', body: 'x' }],
    ['send_wave', { words: 'x' }], ['add_plan', { body: 'x' }], ['my_photos', {}]])
    await assert.rejects(as(mom, f, { conn: id, ...a }), /not available/);
  await as(mom, 'remove_connection', { conn: id });
  assert.ok(await conn(sofia));
  await assert.rejects(as(null, 'hub'), /permission denied/);
  await assert.rejects(as(mom, null, null, 'select * from phatic.messages'), /permission denied/);
});

test('plans are shared, and either person can remove the connection', async () => {
  const id = (await conn(sofia)).id;
  await as(sofia, 'add_plan', { conn: id, body: 'Dinner' });
  const plan = (await hub(ben)).connections.find((c) => c.id === id).plans[0];
  await as(mom, 'remove_plan', { plan: plan.id });
  assert.equal((await conn(sofia)).plans.length, 1);
  await as(ben, 'remove_plan', { plan: plan.id });
  assert.equal((await conn(sofia)).plans.length, 0);
  await as(sofia, 'remove_connection', { conn: id });
  assert.equal((await hub(ben)).connections.length, 1);
});
