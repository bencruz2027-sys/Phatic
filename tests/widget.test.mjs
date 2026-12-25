import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb } from './db.mjs';

let as, sql, ben, sofia, key, id;
const img = (s) => 'data:image/jpeg;base64,' + Buffer.from(s).toString('base64');
const feed = (k = key, person = '', have_photo = null) => as(null, 'widget_feed', { key: k, person, have_photo });

before(async () => {
  let user; ({ as, sql, user } = await makeDb());
  ben = await user('ben@example.com'); sofia = await user('sofia@example.com');
  const who = { phone: '', mottos: ['a', 'b', 'c'], mind: ['x'] };
  await as(ben, 'join_phatic', { first_name: 'Ben', ...who });
  await as(ben, 'create_invite', { their_email: 'sofia@example.com', label: 'Sofia', closeness: 'romantic' });
  await as(sofia, 'join_phatic', { first_name: 'Sofia', ...who });
  const req = (await as(sofia, 'hub')).requests[0];
  await as(sofia, 'answer_request', { invite: req.id, yes: true, label: 'Ben', closeness: 'romantic' });
  key = await as(ben, 'widget_key', { fresh: false });
  id = (await as(ben, 'hub')).connections[0].id;
});

test('the key is private, stays the same, and a wrong one shows nothing', async () => {
  assert.equal(await as(ben, 'widget_key', { fresh: false }), key);
  assert.notEqual(await as(sofia, 'widget_key', { fresh: false }), key);
  assert.deepEqual(await feed('wrong'), { problem: 'key' });
  assert.deepEqual(await feed(''), { problem: 'key' });
  await assert.rejects(as(null, 'widget_key', { fresh: false }), /permission denied/);
});

test('shows the person by name, any capitals', async () => {
  assert.equal((await feed()).label, 'Sofia');
  assert.equal((await feed(key, ' SOFIA ')).label, 'Sofia');
  assert.deepEqual(await feed(key, 'Mom'), { problem: 'person' });
  assert.equal((await feed()).status, null);
  assert.equal((await feed()).can_wave, false);
});

test('sends their photo for me once, and the wave until I send it', async () => {
  await as(sofia, 'set_photo', { conn: id, for_status: 'happy', image: img('sofia'), thumb: img('t') });
  await as(ben, 'set_photo', { conn: id, for_status: 'happy', image: img('ben'), thumb: img('t') });
  await as(sofia, 'set_status', { new_status: 'happy' });
  const f = await feed();
  assert.equal(f.image, img('sofia'));
  assert.equal((await feed(key, '', f.photo)).image, null);
  assert.equal((await feed(key, '', f.photo)).photo, f.photo);
  assert.equal(f.can_wave, true);
  await as(ben, 'send_wave', { conn: id, words: 'x' });
  assert.equal((await feed()).can_wave, false);
  await as(sofia, 'set_status', { new_status: 'eating' });
  assert.equal((await feed()).photo, null);
});

test('shows their message to me for 24 hours, never mine', async () => {
  await as(ben, 'send_message', { conn: id, subject: '', body: 'from ben' });
  assert.equal((await feed()).message, null);
  await as(sofia, 'send_message', { conn: id, subject: '', body: 'from sofia' });
  assert.equal((await feed()).message, 'from sofia');
  assert.equal((await as(ben, 'hub')).connections[0].latest.unread, true);   // the widget doesn't mark it read
  await sql(`update phatic.messages set created_at = created_at - interval '25 hours'`);
  assert.equal((await feed()).message, null);
});

test('a new key turns off the old one, and removing someone clears their widget', async () => {
  const fresh = await as(ben, 'widget_key', { fresh: true });
  assert.deepEqual(await feed(key), { problem: 'key' });
  assert.equal((await feed(fresh)).label, 'Sofia');
  await as(sofia, 'remove_connection', { conn: id });
  assert.deepEqual(await feed(fresh), { problem: 'person' });
});
