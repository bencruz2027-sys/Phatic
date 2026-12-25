import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { STATUSES, CLOSENESS, WAVES, cap, longDate, ago } from './words.js';
import { cropper } from './crop.js';

const $ = (s, el = document) => el.querySelector(s);
const app = $('#app'), dialog = $('#dialog');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const REFRESH_MS = 8000;

let sb, hub = null, shown = '', session = null;
let ui = {};                       // small things open on the page right now
const photos = new Map();          // photo id -> image

// ------------------------------------------------------------------ helpers

async function call(fn, args) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new Error(friendly(error));
  return data;
}

function friendly(e) {
  const m = e?.message || '';
  if (/fetch|network|load failed/i.test(m)) return 'No connection. Please try again.';
  if (e?.code === 'PGRST202') return 'The widget isn’t set up in the database yet. Run supabase/widget.sql in Supabase first.';
  if (/rate limit|security purposes/i.test(m)) return 'Please wait a minute, then ask for a new code.';
  if (/not authorized/i.test(m)) return 'The sign-in email could not be sent to that address yet.';
  if (/expired|invalid.*(token|otp)/i.test(m)) return 'That code is wrong or has expired.';
  return m || 'Something went wrong. Please try again.';
}

let toastTimer;
function toast(text) {
  $('#toast').textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').textContent = ''; }, 3200);
}

const saved = {                    // private browsing can block storage
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* fine */ } },
};

const closenessChoices = (value) => `<fieldset><legend>How close are you?</legend><div class="choices">${
  Object.entries(CLOSENESS).map(([k, v]) => `<label class="choice"><input type="radio" name="closeness" value="${k}" ${
    k === value ? 'checked' : ''} required>${v}</label>`).join('')}</div></fieldset>`;

const field = (label, name, attrs = '') =>
  `<label class="field"><span>${label}</span><input name="${name}" ${attrs}></label>`;

// ------------------------------------------------------- sign in and sign up

let gate = {};

function slideTo(step) {
  const old = $('.gate > section');
  const next = () => { gate.step = step; drawGate('slide-in'); };
  if (!old) return next();
  old.classList.add('slide-out');
  setTimeout(next, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 260);
}

function drawGate(motion = '') {
  const from = gate.from ? `<p>${esc(gate.from)} invited you.</p>` : '';
  const steps = {
    start: () => `<h1>Phatic</h1>${from}
      <div class="row"><button class="pill ${gate.open ? '' : 'solid'}" data-act="new-user" aria-expanded="${gate.open === 'new'}">New user</button>
      <button class="link" data-act="sign-in" aria-expanded="${gate.open === 'old'}">I already have an account</button></div>
      ${gate.open === 'new' ? `<form class="form drop" data-form="start">
        ${field('Name', 'first_name', 'required maxlength="40" autocomplete="given-name"')}
        ${field('Email', 'email', 'type="email" required autocomplete="email"')}
        ${field('Phone number', 'phone', 'type="tel" required maxlength="30" autocomplete="tel"')}
        <p class="problem" role="alert"></p><button class="pill solid">Continue</button></form>` : ''}
      ${gate.open === 'old' ? `<form class="form drop" data-form="start">
        ${field('Email', 'email', 'type="email" required autocomplete="email"')}
        <p class="problem" role="alert"></p><button class="pill solid">Email me a code</button></form>` : ''}`,
    code: () => `<h2>Check your email</h2><p>We sent a 6-digit code to ${esc(gate.email)}.</p>
      <form class="form" data-form="code">
        ${field('Code', 'code', 'inputmode="numeric" autocomplete="one-time-code" required maxlength="10"')}
        <p class="problem" role="alert"></p><button class="pill solid">Confirm</button></form>
      <button class="link" data-act="restart">Use a different email</button>`,
    name: () => `<h2>What’s your name?</h2><form class="form" data-form="name">
        ${field('Name', 'first_name', 'required maxlength="40" autocomplete="given-name"')}
        ${field('Phone number', 'phone', 'type="tel" required maxlength="30" autocomplete="tel"')}
        <p class="problem" role="alert"></p><button class="pill solid">Continue</button></form>`,
    mottos: () => `<h2>What are 3 mottos you are living by?</h2><form class="form" data-form="mottos">
        ${[1, 2, 3].map((n) => field(`Motto ${n}`, 'item', 'required maxlength="160"')).join('')}
        <p class="problem" role="alert"></p><button class="pill solid">Continue</button></form>`,
    mind: () => `<h2>In the last 24 hours, what has been on your mind?</h2><form class="form" data-form="mind">
        ${field('First', 'item', 'required maxlength="160"')}
        ${field('Second, if you like', 'item', 'maxlength="160"')}
        ${field('Third, if you like', 'item', 'maxlength="160"')}
        <p class="problem" role="alert"></p><button class="pill solid">Finish</button></form>`,
  };
  app.innerHTML = `<div class="gate"><section class="${motion}">${steps[gate.step]()}</section></div>`;
  if (motion || gate.open) $('.gate input')?.focus({ preventScroll: true });
}

async function sendCode(details) {
  Object.assign(gate, details);
  const back = new URL(location.pathname, location.origin);
  const invite = saved.get('invite');
  if (invite) back.searchParams.set('invite', invite);
  const { error } = await sb.auth.signInWithOtp({ email: gate.email, options: {
    emailRedirectTo: back.href,
    data: details.first_name ? { first_name: details.first_name, phone: details.phone } : undefined } });
  if (error) throw new Error(friendly(error));
  slideTo('code');
}

// Signed in: go home, or carry on with sign-up.
async function enter() {
  const invite = saved.get('invite');
  hub = await call('hub');
  if (!hub.profile) {
    const known = session.user.user_metadata || {};
    gate.first_name ||= known.first_name; gate.phone ||= known.phone;
    return slideTo(gate.first_name ? 'mottos' : 'name');
  }
  if (invite) { await call('claim_invite', { invite_token: invite }); saved.set('invite', null); hub = await call('hub'); }
  gate = {}; ui = {};
  draw(true);
}

// -------------------------------------------------------------------- pages

const route = () => {
  const [page, id, sub] = location.hash.slice(1).split('/');
  if (page === 'add' || page === 'widget') return { page };
  const c = page === 'with' && hub.connections.find((x) => x.id === id);
  return c ? { page: 'with', c, sub } : { page: 'home' };
};

const lines = (items, kind) => `<ol class="lines">${items.map((t, i) => {
  if (ui.edit === `${kind}-${i}`) return `<li><input class="edit" data-edit="${kind}-${i}" value="${esc(t)}" maxlength="160" aria-label="Edit"></li>`;
  return `<li><button class="text" data-act="edit" data-key="${kind}-${i}" title="Double-click to edit">${esc(t)}</button></li>`;
}).join('')}</ol>`;

function answers() {
  return hub.approvals.map((a) => `<div class="ask"><p><b>${esc(a.first_name)}</b> (${esc(a.email)}) joined through your link for ${esc(a.label)}. Allow the connection?</p>
      <div class="row"><button class="pill solid" data-act="approve" data-id="${a.id}">Allow</button><button class="link" data-act="refuse" data-id="${a.id}">Don’t allow</button></div></div>`).join('')
    + hub.requests.map((r) => `<form class="ask" data-form="answer" data-id="${r.id}"><p><b>${esc(r.from)}</b> wants to connect with you.</p>
      ${field('Name on your page', 'label', `required maxlength="24" value="${esc(r.from)}"`)}${closenessChoices(r.closeness)}
      <p class="problem" role="alert"></p>
      <div class="row"><button class="pill solid">Allow</button><button type="button" class="link" data-act="decline" data-id="${r.id}">Don’t allow</button></div></form>`).join('');
}

function homePage() {
  const p = hub.profile, asks = answers();
  return `<main class="two stack">
    <div class="col"><h2 class="page-title o1">Home</h2>
      ${asks ? `<div class="block o1">${asks}</div>` : ''}
      ${hub.waiting.length ? `<p class="quiet o1">Waiting for ${hub.waiting.map(esc).join(' and ')} to allow your connection.</p>` : ''}
      <section class="block o3"><h3>Your mottos</h3>${lines(p.mottos, 'mottos')}</section>
      <section class="block o4"><h3>What’s on your mind?</h3>${lines(ui.edit === `mind-${p.mind.length}` ? [...p.mind, ''] : p.mind, 'mind')}
        ${p.mind.length < 3 && ui.edit !== `mind-${p.mind.length}` ? '<button class="link" data-act="add-mind">+ add</button>' : ''}</section>
    </div>
    <div class="col"><section class="block o2">
      <button class="pill" data-act="status-menu" aria-expanded="${!!ui.menu}">+ Change status</button>
      ${ui.menu ? `<fieldset class="menu drop" aria-label="Status">${STATUSES.map((s) => `<label class="choice"><input type="radio" name="status" value="${s}" ${
        s === p.status ? 'checked' : ''}>${cap(s)}</label>`).join('')}</fieldset>`
      : p.status ? `<div><p class="quiet small">Your status</p><p class="status-now">${cap(p.status)}</p><p class="quiet small">${ago(p.status_at)}</p></div>` : ''}
    </section></div></main>
    <footer class="top"><a class="link" href="#widget">iPhone widget</a><button class="link" data-act="sign-out">Sign out</button></footer>`;
}

function photoTile(c) {
  if (!c.status) return `<div class="photo"><span class="display">No status yet</span></div>`;
  const src = c.photo && photos.get(c.photo);
  return `<div class="photo">${src ? `<img src="${src}" alt="${esc(c.label)}’s photo for ${c.status}">` : `<span class="display">${c.photo ? '' : cap(c.status)}</span>`}</div>`;
}

const waveWords = (c) => WAVES[c.closeness][c.status_seq % 3];

function personPage(c) {
  const name = esc(c.label), base = `#with/${c.id}`, [lang, words] = waveWords(c), m = c.latest;
  return `<main class="two stack">
    <div class="col">
      <section class="block o1"><h2 class="name">${name}</h2>
        <ul class="lines dots">${c.mottos.map((t) => `<li><span class="text">${esc(t)}</span></li>`).join('')}</ul>
        <p class="points">You &amp; ${name} have ${c.points} point${c.points === 1 ? '' : 's'}</p></section>
      <section class="block o3"><a class="pill" href="${base}/message">+ Send message</a>
        ${m ? `<a class="latest" href="${base}/message"><span class="quiet small">${m.unread ? '<b class="points">New</b> from' : 'Latest from'} ${name}, ${ago(m.at)}</span><br>${m.subject ? `<b>${esc(m.subject)}</b> ` : ''}${esc(m.body.slice(0, 90))}${m.body.length > 90 ? '…' : ''}</a>` : ''}</section>
      <section class="block o5"><h3>Upcoming plans with ${name}</h3>
        ${c.plans.length ? `<ol class="lines">${c.plans.map((p) => `<li><span class="text">${esc(p.body)}</span><button class="x" data-act="remove-plan" data-id="${p.id}" aria-label="Remove ${esc(p.body)}">×</button></li>`).join('')}</ol>` : ''}
        ${ui.plan ? `<form class="form" data-form="plan" data-id="${c.id}">${field('Plan', 'body', 'required maxlength="160"')}<p class="problem" role="alert"></p><button class="pill">Add</button></form>`
      : '<button class="link" data-act="add-plan">+ add plans</button>'}</section>
    </div>
    <div class="col">
      <section class="block o2"><h3>What’s up with ${name}?</h3>
        <div class="up">${photoTile(c)}<div class="now">
          ${c.status ? `<div><p class="quiet small">Status</p><p class="status-now">${cap(c.status)}</p><p class="quiet small">${ago(c.status_at)}</p></div>` : ''}
          ${c.can_wave ? `<div class="wave"><p class="quiet">Send ${name} a wave</p><button class="pill solid" lang="${lang}" data-act="wave" data-id="${c.id}">${words}</button></div>` : ''}
          ${c.their_wave ? `<p><span class="quiet small">${name} sent you</span><br>“${esc(c.their_wave.words)}”</p>` : ''}
        </div></div>
        <a class="link" href="${base}/photos">+ add status to relationship</a></section>
      <section class="block o4"><h3>What’s on ${name}’s mind</h3>
        <ol class="lines">${c.mind.map((t) => `<li><span class="text">${esc(t)}</span></li>`).join('')}</ol></section>
    </div></main>`;
}

function messagePage(c) {
  return `<main><section class="block"><a class="link" href="#with/${c.id}">‹ Back to ${esc(c.label)}</a>
    <form class="mail" data-form="message" data-id="${c.id}"><div class="to"><span class="quiet">To:</span><span>${esc(c.label)}</span></div>
      ${field('Subject', 'subject', 'maxlength="120"')}
      <label class="field"><span>Message</span><textarea name="body" required maxlength="5000"></textarea></label>
      <p class="problem" role="alert"></p><div><button class="pill solid">Send</button></div></form></section>
    <section class="block" id="thread"></section></main>`;
}

async function fillThread(c) {
  const list = await call('read_messages', { conn: c.id });
  const el = $('#thread');
  if (!el || !list.length) return;
  el.innerHTML = `<h3>Earlier</h3><ul class="thread">${list.map((m) => `<li><div class="head"><span>${m.mine ? 'You' : esc(c.label)}</span><span>${ago(m.at)}</span></div>${
    m.subject ? `<b>${esc(m.subject)}</b>\n` : ''}${esc(m.body)}</li>`).join('')}</ul>`;
}

function photosPage(c) {
  const mine = ui.mine || {};
  return `<main><section class="block"><a class="link" href="#with/${c.id}">‹ Back to ${esc(c.label)}</a>
    <h2 class="page-title">Photos ${esc(c.label)} sees</h2>
    <p class="quiet">Choose the photo that appears on ${esc(c.label)}’s side for each of your statuses. Nobody else sees these.</p></section>
    <div class="grid">${STATUSES.map((s) => `<button data-act="photo" data-status="${s}" aria-label="${cap(s)}: ${mine[s] ? 'change photo' : 'add photo'}"><span class="photo">${
      mine[s] ? `<img src="${mine[s]}" alt="">` : '+'}</span><span>${cap(s)}</span></button>`).join('')}</div>
    <input type="file" id="pick" accept="image/*" hidden></main>`;
}

function addPage() {
  const link = (t) => { const u = new URL(location.pathname, location.origin); u.searchParams.set('invite', t); return u.href; };
  return `<main class="two"><div class="col"><h2 class="page-title">Add someone</h2>
      <form class="form" data-form="invite">
        ${field('Their name on your page', 'label', 'required maxlength="24"')}
        ${field('Their email', 'their_email', 'type="email" required')}
        ${closenessChoices()}
        <p class="problem" role="alert"></p><button class="pill solid">Create invite</button></form></div>
    <div class="col">
      ${answers()}
      ${hub.invites.length ? `<section class="block"><h3>Invites to send</h3><p class="quiet">Send each person their link. If they already use Phatic, they will also see your request on their Home page.</p>
        ${hub.invites.map((i) => `<div class="person"><span>${esc(i.label)}<br><span class="quiet small">${esc(i.email)}</span></span><span class="row">
          <button class="link" data-act="share" data-link="${esc(link(i.token))}">Share link</button><button class="link" data-act="cancel-invite" data-id="${i.id}">Cancel</button></span></div>`).join('')}</section>` : ''}
      ${hub.connections.length ? `<section class="block"><h3>Your people</h3>${hub.connections.map((c) => ui.person === c.id
    ? `<form class="form" data-form="person" data-id="${c.id}">${field('Name on your page', 'label', `required maxlength="24" value="${esc(c.label)}"`)}${closenessChoices(c.closeness)}
          <p class="problem" role="alert"></p><div class="row"><button class="pill">Save</button><button type="button" class="link" data-act="remove-person" data-id="${c.id}">Remove connection</button></div></form>`
    : `<div class="person"><span>${esc(c.label)}<br><span class="quiet small">${CLOSENESS[c.closeness]}</span></span><button class="link" data-act="edit-person" data-id="${c.id}">Edit</button></div>`).join('')}</section>` : ''}
    </div></main>`;
}

function widgetPage() {
  const people = hub.connections.map((c) => `<b>${esc(c.label)}</b>`).join(' or ');
  return `<main><section class="block"><a class="link" href="#home">‹ Back to Home</a>
    <h2 class="page-title">iPhone widget</h2>
    <p class="quiet">Do this on your iPhone. It takes a few minutes, once.</p></section>
    <section class="block"><ol class="lines steps">
      <li><span>Install <a href="https://apps.apple.com/us/app/scriptable/id1405459188">Scriptable</a>, a free app.</span></li>
      <li><span>Copy your script. It holds your private key, so don’t share it.<br>
        <button class="pill solid" data-act="copy-script" ${ui.script ? '' : 'disabled'}>Copy my script</button></span></li>
      <li><span>In Scriptable, tap +, paste, and tap the title at the top to name it Phatic. Press the play button to see a preview.</span></li>
      <li><span>On your Home Screen, hold an empty spot, tap Edit, then Add Widget. Choose Scriptable and the medium size.</span></li>
      <li><span>Hold the new widget and tap Edit Widget. For Script, choose Phatic. For Parameter, type the person’s name as it appears on your page${people ? `: ${people}` : ''}.</span></li>
    </ol></section>
    <section class="block"><h3>Good to know</h3>
      <p>For another person, add another widget with their name. Drag same-size widgets onto each other to swipe between them.</p>
      <p>The Lock Screen widget shows only a name and status, never a message.</p>
      <p>Tapping the widget opens Phatic in Safari, so sign in there once too.</p>
      ${ui.oldScript ? `<label class="field"><span>Select all of this and copy it</span><textarea readonly>${esc(ui.script)}</textarea></label>` : ''}
      <button class="link" data-act="new-key">Lost your phone? Turn off old widgets</button></section></main>`;
}

async function prepareScript(fresh = false) {
  const [key, code] = await Promise.all([call('widget_key', { fresh }),
    fetch('widget/phatic-widget.js').then((r) => { if (!r.ok) throw new Error('No connection. Please try again.'); return r.text(); })]);
  const values = { KEY: key, API: SUPABASE_URL, API_KEY: SUPABASE_KEY, SITE: location.origin + location.pathname,
    WAVES: Object.fromEntries(Object.entries(WAVES).map(([k, v]) => [k, v.map(([, words]) => words)])) };
  ui.script = code.replace(/"__([A-Z_]+)__"/g, (_, k) => JSON.stringify(values[k]));
}

function draw(slide = false) {
  if (!hub?.profile) return;
  const r = route(), waiting = hub.approvals.length + hub.requests.length;
  const tab = (href, text, on) => `<a href="${href}" ${on ? 'aria-current="page"' : ''}>${text}</a>`;
  const page = r.page === 'add' ? addPage() : r.page === 'widget' ? widgetPage() : r.page === 'home' ? homePage()
    : r.sub === 'message' ? messagePage(r.c) : r.sub === 'photos' ? photosPage(r.c) : personPage(r.c);
  app.innerHTML = `<div class="${slide ? 'slide-in' : ''}"><header class="top"><h1>Hey ${esc(hub.profile.first_name)}!</h1><time>${longDate()}</time></header>
    <nav class="tabs" aria-label="Your people">${tab('#home', `Home${waiting ? ` (${waiting})` : ''}`, r.page === 'home' || r.page === 'widget')}${
      hub.connections.map((c) => tab(`#with/${c.id}`, esc(c.label), r.c === c)).join('')}${tab('#add', '+ add', r.page === 'add')}</nav>${page}</div>`;
  shown = JSON.stringify(hub);
  $('.edit')?.focus();
  $('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (r.page === 'with' && !r.sub && r.c.photo && !photos.has(r.c.photo)) loadPhoto(r.c.photo);
}

async function loadPhoto(id) {
  try { const image = await call('get_photo', { photo: id }); if (image) { photos.set(id, image); if (!busy()) draw(); } } catch { /* next refresh tries again */ }
}

async function openPage() {
  ui = {};
  draw(); scrollTo(0, 0);
  const r = route();
  try {
    if (r.sub === 'message') { await fillThread(r.c); hub = await call('hub'); shown = JSON.stringify(hub); }
    if (r.page === 'widget') { await prepareScript(); draw(); }
    if (r.sub === 'photos') { ui.mine = await call('my_photos', { conn: r.c.id }); draw(); }
  } catch (e) { toast(e.message); }
}

// Don't redraw under someone's fingers.
const busy = () => dialog.open || ui.menu || ui.edit || ui.plan || ui.person || route().sub || route().page === 'widget'
  || !!document.activeElement?.closest?.('form') || [...document.querySelectorAll('form input:not([type=radio]), textarea')].some((i) => i.value !== i.defaultValue);

async function refresh(force) {
  if (!session || !hub?.profile || (!force && document.hidden)) return;
  hub = await call('hub');
  if (force || (!busy() && JSON.stringify(hub) !== shown)) draw();
}

// ------------------------------------------------------------------ actions

let lastTap = { key: '', at: 0 };

const actions = {
  'new-user': () => { gate.open = gate.open === 'new' ? null : 'new'; drawGate(); },
  'sign-in': () => { gate.open = gate.open === 'old' ? null : 'old'; drawGate(); },
  restart: () => { gate = { from: gate.from, step: 'start' }; drawGate(); },
  'sign-out': async () => { await sb.auth.signOut({ scope: 'local' }); },
  'status-menu': () => { ui.menu = !ui.menu; draw(); if (ui.menu) ($('.menu input:checked') || $('.menu input')).focus(); },
  edit: (el, e) => {                       // two taps or clicks, or Enter from a keyboard
    const key = el.dataset.key, now = Date.now();
    if (e.detail === 0 || (lastTap.key === key && now - lastTap.at < 450)) { ui.edit = key; draw(); $('.edit').select(); }
    lastTap = { key, at: now };
  },
  'add-mind': () => { ui.edit = `mind-${hub.profile.mind.length}`; draw(); },
  'add-plan': () => { ui.plan = true; draw(); $('[data-form=plan] input').focus(); },
  'remove-plan': async (el) => { await call('remove_plan', { plan: +el.dataset.id }); await refresh(true); },
  wave: async (el) => {
    const got = await call('send_wave', { conn: el.dataset.id, words: el.textContent });
    toast(got ? 'Sent. +1 point' : 'Sent. You’ve reached today’s 8 points.'); await refresh(true);
  },
  approve: async (el) => { await call('approve', { conn: el.dataset.id, yes: true }); await refresh(true); },
  refuse: async (el) => { await call('approve', { conn: el.dataset.id, yes: false }); await refresh(true); },
  decline: async (el) => { await call('answer_request', { invite: el.dataset.id, yes: false, label: '', closeness: '' }); await refresh(true); },
  share: async (el) => {
    const url = el.dataset.link;
    if (navigator.share) { try { await navigator.share({ title: 'Phatic', text: 'Join me on Phatic', url }); } catch { /* closed */ } return; }
    try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch { prompt('Copy this link:', url); }
  },
  'copy-script': async () => {
    try { await navigator.clipboard.writeText(ui.script); toast('Script copied'); } catch { ui.oldScript = true; draw(); $('textarea').select(); }
  },
  'new-key': async () => { await prepareScript(true); draw(); toast('Old widgets are off. Copy your new script.'); },
  'cancel-invite': async (el) => { await call('cancel_invite', { invite: el.dataset.id }); await refresh(true); },
  'edit-person': (el) => { ui.person = el.dataset.id; draw(); },
  'remove-person': (el) => {
    const c = hub.connections.find((x) => x.id === el.dataset.id);
    dialog.innerHTML = `<div class="inside"><p>Remove ${esc(c.label)}? Your messages, points, plans and photos together are deleted for both of you. This can’t be undone.</p>
      <div class="row"><button class="pill solid" data-act="remove-person-yes" data-id="${c.id}">Remove</button><button class="link" data-act="close">Keep</button></div></div>`;
    dialog.showModal();
  },
  'remove-person-yes': async (el) => { await call('remove_connection', { conn: el.dataset.id }); dialog.close(); ui = {}; await refresh(true); },
  close: () => dialog.close(),
  photo: (el) => {
    ui.status = el.dataset.status;
    const now = ui.mine?.[ui.status];
    if (!now) return $('#pick').click();
    dialog.innerHTML = `<div class="inside"><h3>${cap(ui.status)}</h3><img class="preview" src="${now}" alt="Your current photo">
      <div class="row"><button class="pill" data-act="pick">Choose another</button><button class="link" data-act="remove-photo">Remove</button><button class="link" data-act="close">Close</button></div></div>`;
    dialog.showModal();
  },
  pick: () => { dialog.close(); $('#pick').click(); },
  'remove-photo': async () => {
    await call('remove_photo', { conn: route().c.id, for_status: ui.status });
    delete ui.mine[ui.status]; dialog.close(); draw();
  },
  'save-photo': async () => {
    const { image, thumb } = ui.crop.result();
    await call('set_photo', { conn: route().c.id, for_status: ui.status, image, thumb });
    ui.mine[ui.status] = thumb; dialog.close(); draw(); toast('Photo saved');
  },
};

const forms = {
  start: async (f) => sendCode({ email: f.get('email').trim(), first_name: f.get('first_name')?.trim(), phone: f.get('phone')?.trim() }),
  code: async (f) => {
    const { data, error } = await sb.auth.verifyOtp({ email: gate.email, token: f.get('code').replace(/\s/g, ''), type: 'email' });
    if (error) throw new Error(friendly(error));
    session = data.session; await enter();
  },
  name: async (f) => { gate.first_name = f.get('first_name').trim(); gate.phone = f.get('phone').trim(); slideTo('mottos'); },
  mottos: async (f) => { gate.mottos = f.getAll('item'); slideTo('mind'); },
  mind: async (f) => {
    await call('join_phatic', { first_name: gate.first_name, phone: gate.phone || '', mottos: gate.mottos,
      mind: f.getAll('item'), invite_token: saved.get('invite') });
    saved.set('invite', null); location.hash = 'home'; await enter();
  },
  invite: async (f) => { await call('create_invite', Object.fromEntries(f)); ui = {}; await refresh(true); toast('Invite ready. Share the link with them.'); },
  answer: async (f, el) => { await call('answer_request', { invite: el.dataset.id, yes: true, label: f.get('label'), closeness: f.get('closeness') }); await refresh(true); },
  person: async (f, el) => { await call('edit_connection', { conn: el.dataset.id, label: f.get('label'), closeness: f.get('closeness') }); ui = {}; await refresh(true); },
  plan: async (f, el) => { await call('add_plan', { conn: el.dataset.id, body: f.get('body') }); ui.plan = false; await refresh(true); },
  message: async (f, el) => {
    const got = await call('send_message', { conn: el.dataset.id, subject: f.get('subject'), body: f.get('body') });
    toast(got ? `Sent. +${got} points` : 'Sent'); hub = await call('hub'); location.hash = `with/${el.dataset.id}`;
  },
};

async function run(el, work) {
  if (el?.disabled) return;
  if (el) el.disabled = true;
  try { await work(); } finally { if (el) el.disabled = false; }
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (el) run(el, () => actions[el.dataset.act](el, e)).catch((err) => toast(err.message));
});

document.addEventListener('submit', (e) => {
  const form = e.target.closest('[data-form]');
  if (!form) return;
  e.preventDefault();
  const problem = $('.problem', form), data = new FormData(form);
  problem.textContent = '';
  run($('button:not([type=button])', form), () => forms[form.dataset.form](data, form)).catch((err) => { problem.textContent = err.message; });
});

document.addEventListener('change', async (e) => {
  if (e.target.id === 'pick' && e.target.files[0]) {
    const file = e.target.files[0]; e.target.value = '';
    dialog.innerHTML = `<div class="inside"><h3>${cap(ui.status)}</h3><canvas id="crop" width="810" height="1080" aria-label="Drag to position the photo"></canvas>
      <label class="field"><span>Zoom</span><input type="range" id="zoom" min="1" max="4" step="0.01" value="1"></label>
      <div class="row"><button class="pill solid" data-act="save-photo">Save</button><button class="link" data-act="close">Cancel</button></div></div>`;
    try { ui.crop = await cropper(file, $('#crop'), $('#zoom')); dialog.showModal(); } catch { toast('That photo could not be opened. Please try another one.'); }
  }
});

// Choosing a status closes the menu. Arrow keys only move; Space or Enter chooses.
document.addEventListener('click', (e) => { if (e.target.name === 'status' && e.detail > 0) chooseStatus(e.target.value); });
document.addEventListener('keydown', (e) => {
  if (e.target.name === 'status') {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); chooseStatus(e.target.value); }
    if (e.key === 'Escape') { ui.menu = false; draw(); $('[data-act=status-menu]').focus(); }
  }
  if (e.target.dataset?.edit) {
    if (e.key === 'Enter') e.target.blur();
    if (e.key === 'Escape') { ui.edit = null; draw(); }
  }
});

async function chooseStatus(s) {
  try { ui.menu = false; await call('set_status', { new_status: s }); await refresh(true); $('[data-act=status-menu]')?.focus(); } catch (err) { toast(err.message); draw(); }
}

document.addEventListener('focusout', async (e) => {
  const key = e.target.dataset?.edit;
  if (!key || ui.edit !== key) return;
  const [kind, i] = key.split('-'), items = [...hub.profile[kind]], value = e.target.value.trim();
  ui.edit = null;
  if (value !== (items[i] ?? '')) {
    if (value) items[i] = value; else items.splice(i, 1);
    try { await call(`set_${kind}`, { items }); hub.profile[kind] = items; } catch (err) { toast(err.message); }
  }
  draw();
});

// -------------------------------------------------------------------- start

async function start() {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    app.innerHTML = '<div class="gate"><section><h1>Phatic</h1><p>Almost there. This site isn’t connected to its database yet.</p></section></div>';
    return;
  }
  sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
  const url = new URL(location.href), token = url.searchParams.get('invite');
  if (/error_description|error_code/.test(url.hash)) { toast('That sign-in link has expired. Please ask for a new code.'); }
  if (token) saved.set('invite', token);
  gate = { step: 'start' };

  ({ data: { session } } = await sb.auth.getSession());
  if (token || url.search) history.replaceState(null, '', location.pathname + (/access_token|error/.test(location.hash) ? '' : location.hash));

  sb.auth.onAuthStateChange((event, s) => {
    const was = session; session = s;
    if (event === 'SIGNED_OUT' && was) { hub = null; photos.clear(); gate = { step: 'start' }; history.replaceState(null, '', location.pathname); drawGate(); }
  });

  if (session) {
    try { return await enter(); } catch (e) { toast(e.message); }
  }
  const invite = saved.get('invite');
  if (invite) {
    try { gate.from = await call('peek_invite', { invite_token: invite }); } catch { /* still show sign-up */ }
    if (gate.from) gate.open = 'new';
  }
  drawGate();
}

addEventListener('hashchange', () => { if (hub?.profile) openPage(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh().catch(() => {}); });
setInterval(() => refresh().catch(() => {}), REFRESH_MS);
start().then(() => { if (hub?.profile && (route().sub || route().page === 'widget')) openPage(); });
