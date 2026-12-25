// Phatic widget, for the free Scriptable app.
// Get your own copy from Phatic > Home > iPhone widget. It has your private key
// filled in, so don't share your copy with anyone.

const KEY = "__KEY__";
const API = "__API__";
const API_KEY = "__API_KEY__";
const SITE = "__SITE__";
const WAVES = "__WAVES__";

// The name typed into the widget's Parameter box picks the person.
const person = String(args.widgetParameter || "").trim();

const BG = new Color("#060203"), INK = new Color("#F4ECEC"), QUIET = new Color("#B9A5A8");
const NAME = new Color("#D23E57"), VELVET = new Color("#86152B"), TILE = new Color("#1C0B10");
const light = (size) => new Font("HelveticaNeue-Light", size);
const plain = (size) => new Font("HelveticaNeue", size);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const DAY = 24 * 60 * 60 * 1000;

// ------------------------------------------------------------------- data

const fm = FileManager.local();
const file = fm.joinPath(fm.libraryDirectory(), "phatic-" + encodeURIComponent(person.toLowerCase()) + ".json");

function lastSaved() {
  try { return fm.fileExists(file) ? JSON.parse(fm.readString(file)) : null; } catch (e) { return null; }
}

async function load() {
  const old = lastSaved();
  try {
    const req = new Request(API + "/rest/v1/rpc/widget_feed");
    req.method = "POST";
    req.headers = { "apikey": API_KEY, "Content-Type": "application/json" };
    req.body = JSON.stringify({ key: KEY, person, have_photo: (old && old.photo) || null });
    req.timeoutInterval = 15;
    const now = await req.loadJSON();
    if (now.problem) return now;
    if (!now.id) throw new Error("No answer");
    if (now.photo && !now.image && old) now.image = old.image;   // same photo as before
    fm.writeString(file, JSON.stringify(now));
    return now;
  } catch (e) {
    return old || { problem: "offline" };                         // keep showing the last one
  }
}

function photoOf(d) {
  if (!d.photo || !d.image) return null;
  try { return Image.fromData(Data.fromBase64String(d.image.split(",")[1])); } catch (e) { return null; }
}

function since(iso) {
  const at = new Date(iso), f = new DateFormatter();
  f.dateFormat = at.toDateString() === new Date().toDateString() ? "h:mm a" : "MMM d";
  return "since " + f.string(at);
}

const wave = (d) => WAVES[d.closeness][d.status_seq % 3];
const freshMessage = (d) => d.message && Date.now() - new Date(d.message_at) < DAY ? d.message : null;

// ------------------------------------------------------------------ pieces

function text(box, words, font, color, lines) {
  const t = box.addText(words);
  t.font = font; t.textColor = color; t.lineLimit = lines || 1;
  return t;
}

function photoTile(box, d, width, height) {
  const tile = box.addStack();
  tile.size = new Size(width, height);
  tile.cornerRadius = 10;
  tile.backgroundColor = TILE;
  tile.centerAlignContent();
  const img = photoOf(d);
  if (img) {
    const i = tile.addImage(img);
    i.imageSize = new Size(width, height);
    i.applyFillingContentMode();
  } else {
    const t = text(tile, d.status ? cap(d.status) : "No status yet", light(13), QUIET, 2);
    t.centerAlignText();
  }
}

function nameAndStatus(box, d, big) {
  const n = text(box, d.label.toUpperCase(), light(big ? 24 : 19), NAME);
  n.minimumScaleFactor = 0.6;
  if (!d.status) return;
  box.addSpacer(2);
  text(box, cap(d.status), plain(big ? 14 : 13), INK).minimumScaleFactor = 0.8;
  text(box, since(d.status_at), plain(11), QUIET);
}

function waveButton(box, d) {
  if (!d.can_wave) return;
  const b = box.addStack();
  b.backgroundColor = VELVET;
  b.cornerRadius = 13;
  b.setPadding(5, 12, 5, 12);
  text(b, "+ " + wave(d), plain(12), INK);
}

// ----------------------------------------------------------------- layouts

function medium(w, d, large) {
  w.setPadding(14, 14, 14, 14);
  const row = w.addStack();
  row.layoutHorizontally();
  row.topAlignContent();
  if (large) photoTile(row, d, 150, 200); else photoTile(row, d, 96, 128);
  row.addSpacer(14);
  const col = row.addStack();
  col.layoutVertically();
  col.size = new Size(0, large ? 200 : 128);
  nameAndStatus(col, d, true);
  const m = freshMessage(d);
  if (m) { col.addSpacer(7); text(col, m, plain(13), INK, large ? 5 : 2); }
  col.addSpacer();
  waveButton(col, d);
  row.addSpacer();
}

function small(w, d) {
  w.setPadding(12, 12, 12, 12);
  const row = w.addStack();
  photoTile(row, d, 54, 72);
  row.addSpacer();
  w.addSpacer();
  nameAndStatus(w, d, false);
}

// Lock Screen: only the name and status, never the message.
function lockScreen(w, d, family) {
  const status = d.status ? cap(d.status) : "No status yet";
  if (family === "accessoryInline") { w.addText(d.label + ": " + status); return; }
  if (family === "accessoryCircular") {
    w.addAccessoryWidgetBackground = true;
    const a = w.addText(d.label); a.font = Font.semiboldSystemFont(11); a.centerAlignText(); a.minimumScaleFactor = 0.5; a.lineLimit = 1;
    const b = w.addText(status); b.font = Font.systemFont(10); b.centerAlignText(); b.minimumScaleFactor = 0.5; b.lineLimit = 1;
    return;
  }
  const a = w.addText(d.label); a.font = Font.semiboldSystemFont(16); a.lineLimit = 1;
  const b = w.addText(status); b.font = Font.systemFont(14); b.lineLimit = 1;
  if (d.status) { const c = w.addText(since(d.status_at)); c.font = Font.systemFont(12); c.textOpacity = 0.7; c.lineLimit = 1; }
}

const PROBLEMS = {
  key: "This key was replaced. Copy your script from Phatic again.",
  person: person ? "Nobody on your page is named “" + person + "”." : "Connect with someone on Phatic first.",
  offline: "No connection yet. This will try again soon.",
};

async function build(family) {
  const w = new ListWidget(), d = await load(), lock = family.startsWith("accessory");
  w.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000);      // iOS decides the real time
  w.url = d.id ? SITE + "#with/" + d.id : SITE;
  if (!lock) w.backgroundColor = BG;
  if (d.problem) {
    const t = w.addText(lock ? "Open Phatic" : PROBLEMS[d.problem]);
    t.font = plain(13);
    if (!lock) t.textColor = INK;
  } else if (lock) lockScreen(w, d, family);
  else if (family === "small") small(w, d);
  else medium(w, d, family === "large");
  return w;
}

if (config.runsInWidget || config.runsInAccessoryWidget) {
  Script.setWidget(await build(config.widgetFamily || "medium"));
} else {
  await (await build("medium")).presentMedium();                  // the play button shows a preview
}
Script.complete();
