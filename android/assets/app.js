'use strict';
const $ = (id) => document.getElementById(id);
const video = $('video');

const call = async (name, params = {}) => {
  try {
    return await (await fetch(`api/${name}`, { method: 'POST', body: new URLSearchParams(params) })).json();
  } catch {
    return { error: { code: 'APP', message: 'The player stopped responding. Slide down to reload it.' } };
  }
};

const KINDS = {
  video: ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'ogv', 'avi', 'wmv', 'flv', 'ts', 'm2ts', 'mts', 'mpg', 'mpeg', '3gp', 'rmvb', 'vob'],
  audio: ['mp3', 'm4a', 'aac', 'flac', 'wav', 'ogg', 'opus', 'wma'],
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'],
};
const extOf = (name) => name.slice(name.lastIndexOf('.') + 1).toLowerCase();
const kindOf = (f) => (f.isDir ? 'folder' : Object.keys(KINDS).find((k) => KINDS[k].includes(extOf(f.name))));
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
let mediaUrl = (path) => `media?path=${encodeURIComponent(path)}`;

let view = 'all';
let type = '';          // kind shown in All media, or '' for every kind
let sources = [];      // [{ id, name }]; id is a share link's id, or a folder path in the user's own TeraBox
let hidden = [];       // folders inside the sources that All media and Music leave out
let library = {};      // source id -> its files, kept between visits
const progress = {};   // source id -> { busy, error }
let signedInNow = false;
let playlists = [];    // [{ name, files }]
let openList = null;   // the playlist being shown
let favourites = [], recent = []; // files, newest first
let saved = new Map(); // path -> file, for those kept on this phone
let waiting = new Map(); // the same, for those still to be saved
let saving = { now: '', percent: 0, error: '' };
let groupBy = localStorage.getItem('groupBy') || 'album'; // or 'artist' or 'language'
let openAlbum = '';    // key of the album, artist or language being shown
let langs = {};        // audio file path -> language the user chose
try { langs = JSON.parse(localStorage.getItem('langs')) || {}; } catch {}
let tags = {};         // audio file path -> { size, title, album, artist, track, cover }, kept between visits
let trail = [];        // open folders, outermost first: [{ label, path }]
let entries = [];      // files in the open folder
let shown = [];        // after search and sort
let loadId = 0;        // ignores replies for folders already left
try { library = JSON.parse(localStorage.getItem('library')) || {}; } catch {}
try { tags = JSON.parse(localStorage.getItem('tags')) || {}; } catch {}

let upNext = [];       // chosen with Play next; these are in the queue too
let queue = [];        // what next/previous walks through
let siblings = [];     // all files beside the queue, for subtitles
let current = null;
let playId = 0;        // ignores failures from items already left
let hls = null;
let attempts = [];     // ways left to play the current item
let repeat = 'off';
let shuffle = false;
let history = [];
let subtitleUrl = null;

// ---------- small helpers ----------
function clock(s) {
  if (!Number.isFinite(s)) return '0:00';
  s = Math.floor(s);
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}
function bytes(n) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i && n < 10 ? 1 : 0)} ${u[i]}`;
}
function say(text, action, run) {
  $('message-text').textContent = text || '';
  $('message').hidden = !text;
  $('message-action').hidden = !action;
  $('message-action').textContent = action || '';
  $('message-action').onclick = run || null;
  syncMini();
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.append(document.createElementNS('http://www.w3.org/2000/svg', 'use'));
  svg.firstChild.setAttribute('href', `#i-${name}`);
  return svg;
}
const setIcon = (id, name) => $(id).querySelector('use').setAttribute('href', `#i-${name}`);
let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 2500);
}
const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

const positions = JSON.parse(localStorage.getItem('positions') || '{}');
function rememberPosition() {
  if (!current || current.kind === 'image' || !video.duration) return;
  const { path } = current;
  delete positions[path]; // re-adding moves it to the end, so the oldest are dropped first
  if (video.currentTime > 15 && video.currentTime < video.duration - 15) positions[path] = Math.floor(video.currentTime);
  const keys = Object.keys(positions);
  for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete positions[k];
  localStorage.setItem('positions', JSON.stringify(positions));
}

// ---------- sections ----------
function show(name) {
  view = name;
  for (const b of $('tabs').children) b.setAttribute('aria-current', b.dataset.view === name);
  $('media-view').hidden = name === 'sources' || name === 'settings';
  $('sources-view').hidden = name !== 'sources';
  $('settings-view').hidden = name !== 'settings';
  $('settings-go').hidden = name === 'settings';
  $('more').hidden = name === 'sources' || name === 'settings';
  $('refresh').hidden = !sources.length || (name !== 'sources' && name !== 'all');
  $('filter').value = '';
  $('scroll').scrollTop = 0;
  if (name === 'sources') { setTitle('Sources'); drawSources(); }
  else if (name === 'settings') { setTitle('Settings', true); drawSources(); }
  else if (name === 'folders') openFolder([]);
  else if (name === 'playlists') openPlaylist(null);
  else if (name === 'albums') showAlbum('');
  else { setTitle('All media'); render(); }
}
function setTitle(text, inside = false) {
  $('title').textContent = text;
  $('up').hidden = !inside;
}
$('up').onclick = () => goBack();
$('settings-go').onclick = $('signin-hint').onclick = () => show('settings');
$('tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) show(b.dataset.view); };
$('types').onclick = (e) => { const b = e.target.closest('button'); if (b) { type = b.dataset.type; $('scroll').scrollTop = 0; render(); } };
$('empty-go').onclick = () => show('sources');

// ---------- sources ----------
const isOwn = (id) => id.startsWith('/');
const root = (id) => (isOwn(id) ? id : `share:${id}:/`);
const inside = (path, folder) => path === folder || path.startsWith(folder.endsWith('/') ? folder : `${folder}/`);
/** Whether a folder of this source is left out. One added by itself inside a left-out folder still counts, as its own source. */
const leftOut = (folder, source) => hidden.some((h) => inside(h, root(source.id)) && inside(folder, h));
const inAllMedia = (folder) => sources.some((x) => inside(folder, root(x.id)) && !leftOut(folder, x));
const filesOf = (x) => (library[x.id] || []).filter((f) => !leftOut(f.folder, x));
/** Everything in All media. Sources can overlap, such as a folder and one inside it, so each file comes once. */
const allMedia = () => [...new Map(sources.flatMap(filesOf).map((f) => [f.path, f])).values()];
function saveHidden() {
  hidden = hidden.filter((h) => sources.some((x) => inside(h, root(x.id))));
  return call('hidden', { list: JSON.stringify(hidden) });
}
function dropSource(x) {
  sources = sources.filter((o) => o !== x);
  delete library[x.id];
  delete progress[x.id];
  saveSources();
  saveHidden();
  saveLibrary();
}
const saveSources = () => call('sources', { list: JSON.stringify(sources) });
const saveLibrary = () => { try { localStorage.setItem('library', JSON.stringify(library)); } catch {} }; // too big: rebuilt next time

$('add-form').onsubmit = async (e) => {
  e.preventDefault();
  const added = [], bad = [];
  for (const link of $('links').value.split(/\s+/).filter((w) => /[/=]/.test(w))) {
    const { value: id } = await call('id', { link });
    if (!id || id === 'null') bad.push(link);
    else if (!sources.some((x) => x.id === id)) { const x = { id, name: 'TeraBox folder' }; sources.push(x); added.push(x); }
  }
  $('add-error').textContent = bad.length ? `Not a TeraBox share link: ${bad.join(', ')}`
    : added.length ? '' : 'Paste a link that is not in the list yet.';
  $('links').value = bad.join('\n');
  if (!added.length) return;
  await saveSources();
  drawSources();
  for (const x of added) await scan(x);
  readTags();
};

/** Walks every folder of a source, showing files as they are found. */
async function scan(source) {
  const { id } = source;
  if (progress[id]?.busy) return;
  const state = progress[id] = { busy: true };
  const found = [], pending = [root(id)], visited = new Set(pending);
  drawSources();
  while (pending.length) {
    const at = pending.shift();
    const { value, error } = await call('list', { dir: at });
    if (!sources.includes(source) || progress[id] !== state) return; // removed or reloaded meanwhile
    if (error) { state.error = error; break; }
    if (at === root(id) && value.length && !isOwn(id)) {
      source.name = value.length === 1 ? value[0].name : `${value[0].name} and ${value.length - 1} more`;
      saveSources();
    }
    for (const f of value) {
      if (f.isDir) { if (!visited.has(f.path)) { visited.add(f.path); pending.push(f.path); } }
      else if (kindOf(f) || isSubtitle(f)) found.push({ ...f, kind: kindOf(f), folder: at, source: id });
    }
    // After an error the earlier, complete list is better than half a new one.
    if (!library[id]?.length || !pending.length) { library[id] = [...found]; if (view === 'all') render(); }
    drawSources();
  }
  state.busy = false;
  saveLibrary();
  drawSources();
  if (view === 'all') render();
}
let refreshRun = 0;
async function refreshAll() {
  const run = ++refreshRun;
  for (const x of [...sources]) { await scan(x); if (run !== refreshRun) return; }
  readTags();
}

function drawSources() {
  $('no-sources').hidden = sources.length > 0;
  if (view === 'sources') $('refresh').hidden = !sources.length;
  $('sources').replaceChildren(...sources.map((x) => {
    const li = document.createElement('li');
    li.className = 'source';
    const thumb = document.createElement('span');
    thumb.className = 'thumb folder';
    thumb.append(icon('folder'));
    const text = document.createElement('div');
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = x.name;
    const meta = document.createElement('span');
    const { busy, error } = progress[x.id] || {};
    const files = (library[x.id] || []).filter((f) => f.kind).length, out = files - filesOf(x).filter((f) => f.kind).length;
    const allOut = leftOut(root(x.id), x);
    meta.className = error ? 'error' : 'meta';
    meta.textContent = error ? error.message : `${busy ? 'Looking for media… ' : ''}${count(files, 'file')}${allOut ? ' · not in All media' : out ? ` · ${out} not in All media` : ''}`;
    text.append(name, meta);
    const remove = ['Remove', () => { dropSource(x); drawSources(); }];
    const more = button('', () => menu(x.name, [['Refresh', () => scan(x)], ...(allOut ? [['Show in All media', () => { showFolder(root(x.id), x.name); }]] : []), remove]));
    more.className = 'icon';
    more.setAttribute('aria-label', `Options for ${x.name}`);
    more.append(icon('more'));
    li.append(thumb, text, more);
    const fix = error?.code === 'VERIFY' && !isOwn(x.id) ? button('Open on TeraBox', () => call('verify', { id: x.id }))
      : error?.code === 'LOGIN' ? button('Sign in', signIn)
      : error && error.code !== 'GONE' ? button('Try again', () => scan(x)) : null;
    if (fix) { fix.className = 'fix'; li.append(fix); }
    return li;
  }));
  $('account').textContent = signedInNow ? 'You are signed in.'
    : 'TeraBox often plays files only for people who are signed in. Use your TeraBox email or phone number and password. Google sign-in usually does not work inside apps.';
  $('signed-out').hidden = signedInNow;
  $('signin-hint').hidden = signedInNow;
  $('own-go').hidden = !signedInNow;
  $('logout').hidden = !signedInNow;
}
function button(label, run) {
  const b = document.createElement('button');
  b.textContent = label;
  b.onclick = run;
  return b;
}

const MINE = { label: 'My TeraBox', path: '/' };
$('own-go').onclick = () => { show('folders'); openFolder([MINE]); };
/** Puts a folder in All media: one that was left out, or else a new source. */
function showFolder(path, name) {
  hidden = hidden.filter((h) => h !== path);
  if (inAllMedia(path)) {
    saveHidden();
    show('all');
    readTags();
    return;
  }
  const x = { id: path, name };
  sources.push(x);
  saveSources();
  show('all');
  scan(x).then(readTags);
}
/** Takes a folder out of All media. A link stays in Sources, so that it can be put back. */
function removeFolder(path) {
  const own = sources.find((x) => x.id === path);
  if (own) dropSource(own);
  if (inAllMedia(path)) { hidden.push(path); saveHidden(); }
  toast('Removed from All media. It is still on TeraBox.');
  render();
}
$('add-folder').onclick = () => { const { label, path } = trail.at(-1); showFolder(path, label); };
$('remove-folder').onclick = () => removeFolder(trail.at(-1).path);

// ---------- upload, on TeraBox's own page: it refuses uploads from anything else ----------
let uploadTo = '';
$('upload').onclick = async () => {
  uploadTo = trail.at(-1).path;
  const { error } = await call('upload', { dir: uploadTo });
  if (error) toast(error.message);
};
/** The app calls this when that page closes. */
async function uploadEnded() {
  if (view === 'folders' && trail.length) openFolder(trail);
  for (const x of sources.filter((o) => isOwn(o.id) && (inside(uploadTo, o.id) || inside(o.id, uploadTo)))) await scan(x);
  readTags();
}

// ---------- optional sign-in ----------
async function signIn() {
  $('signin-error').textContent = '';
  const { error } = await call('login', { host: $('host').value });
  if (error) loginEnded(error.message);
}
$('signin-go').onclick = signIn;
// The app calls these two when TeraBox's page closes.
function loginEnded(message) { $('signin-error').textContent = message; if (message) show('settings'); }
function signedIn() {
  signedInNow = true;
  if (waiting.size) save([]);
  drawSources();
  if (current && !$('message').hidden) play(current);
  refreshAll();
}
$('logout').onclick = () => menu('Sign out of TeraBox?', [['Sign out', signOut]]);
const signOut = async () => { await call('logout'); signedInNow = false; drawSources(); };

// ---------- home screen widget ----------
$('widget-go').onclick = () => menu('Widget size', [['Small: song and buttons', 'small'], ['Bar: cover, song and buttons', 'bar'], ['Square: big cover, song and buttons', 'square'], ['Large: the same, wider', 'large']].map(([label, size]) => [label, () => {
  if (!window.Android?.addWidget?.(size)) $('widget-info').textContent = 'Your home screen does not let apps add widgets. Touch and hold an empty place on the home screen, tap Widgets, and look for Paata.';
}]));
/** The widget's play button opened the app: goes on with the last song, then the ones played before it. */
function playAsked() {
  if (!window.Android?.playAsked?.()) return;
  if (current && current.kind !== 'image') { setPlaying(true); return; }
  const list = recent.filter(isPlayable);
  if (!list.length) return toast('Choose a song first. Next time the widget plays it again.');
  queue = list;
  upNext = [];
  history = [];
  siblings = (library[list[0].source] || []).filter((x) => x.folder === list[0].folder);
  play(list[0]);
}

// ---------- app update ----------
let latest = null; // the newer version, once found
async function updateApp() {
  const step = (text, label, busy) => { $('update-info').textContent = text; $('update-go').textContent = label; $('update-go').disabled = Boolean(busy); };
  if (latest) {
    step('Downloading…', 'Update now', true);
    const { error } = await call('install', { version: latest });
    return step(error ? error.message : 'Tap Update when Android asks. If it asks to allow installs from Paata, allow it.', error ? 'Try again' : 'Update now');
  }
  step('Checking…', 'Check for updates', true);
  const { value, error } = await call('update');
  if (error) return step(error.message, 'Try again');
  if (!value.newer) return step('You have the newest version.', 'Check again');
  latest = value.latest;
  step(`Version ${latest} is available. Your folders and playlists stay.`, 'Update now');
}
$('update-go').onclick = updateApp;
// The app calls this when Android does not install the update.
function updateEnded(message) { $('update-info').textContent = message; }

// ---------- folders ----------
async function openFolder(to) {
  const id = ++loadId;
  trail = to;
  entries = [];
  $('filter').value = '';
  $('scroll').scrollTop = 0;
  setTitle(trail.at(-1)?.label || 'Folders', trail.length > 0);
  if (!trail.length) {
    entries = sources.map((x) => ({ name: x.name, path: root(x.id), isDir: true, kind: 'folder' }));
    if (signedInNow) entries.push({ name: MINE.label, path: MINE.path, isDir: true, kind: 'folder' });
    return render();
  }
  render();
  $('status').textContent = 'Loading…';
  $('empty-go').hidden = true;
  const { value, error } = await call('list', { dir: trail.at(-1).path });
  if (id !== loadId) return;
  if (error) { $('status').textContent = error.message; return; }
  entries = value.map((f) => ({ ...f, kind: kindOf(f) }));
  render();
}
// ---------- albums, from the details inside each song ----------
const allAudio = () => allMedia().filter((f) => f.kind === 'audio');
/** Music sites often add their address to titles and albums. */
function clean(text) {
  const site = /[\s\-–|~:_([{]*\b(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+\.(?:com|co\.in|co|in|info|net|org|me|fm|mobi|io|cc|pro|biz|online|site|live|xyz|ws|pk|guru|link|club)\b\/?[\s)\]}]*/gi;
  return text.replace(site, ' ').replace(/\s+/g, ' ').trim() || text;
}
function cleanAlbum(text) {
  const name = clean(text);
  return name.replace(/[\s\-–:]*[([]?\s*(?:(?:the )?original (?:motion picture |movie |film )?(?:soundtrack|score)|motion picture soundtrack|\bOST)\s*[)\]]?\s*$/i, '').trim() || name;
}
const titleOf = (f) => tags[f.path]?.title || f.name;
/** The album named in the file, or else the folder it is in. */
function albumOf(f) {
  const named = tags[f.path]?.album;
  if (named) return named;
  const folder = (f.folder || '').replace(/^share:[^:]*:/, '').split('/').pop();
  return folder || sources.find((x) => x.id === f.source)?.name || 'Other songs';
}
const plain = (name) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '') || name;
const artistsOf = (f) => {
  const names = (tags[f.path]?.artist || '').split(/\s*(?:[,;&/|]|\b(?:feat|ft)\b\.?)\s*/i).filter(Boolean);
  return names.length ? names : [UNKNOWN_ARTIST];
};
const UNKNOWN_ARTIST = 'Unknown artist', UNKNOWN_LANGUAGE = 'Language not known';
const LANGUAGES = [ // name, code in files, letters, words used in names, genres and by music sites
  ['Telugu', 'tel|te', /[\u0c00-\u0c7f]/, /telugu|tollywood|sensongs|naa ?songs/i],
  ['Hindi', 'hin|hi', /[\u0900-\u097f]/, /hindi|bollywood|pagalworld/i],
  ['Tamil', 'tam|ta', /[\u0b80-\u0bff]/, /tamil|kollywood|isaimini/i],
  ['Kannada', 'kan|kn', /[\u0c80-\u0cff]/, /kannada/i],
  ['Malayalam', 'mal|ml', /[\u0d00-\u0d7f]/, /malayalam|mollywood/i],
  ['Punjabi', 'pan|pa', /[\u0a00-\u0a7f]/, /punjabi/i],
  ['Bengali', 'ben|bn', /[\u0980-\u09ff]/, /bengali|bangla/i],
  ['Gujarati', 'guj|gu', /[\u0a80-\u0aff]/, /gujarati/i],
  ['Marathi', 'mar|mr', null, /marathi/i],
  ['Urdu', 'urd|ur', /[\u0600-\u06ff]/, /\burdu/i],
  ['English', '', null, /english|hollywood/i], // many programs write "eng" into every file
];
/** The language a song's details point to, or ''. */
function languageIn(text, code) {
  return ((code && LANGUAGES.find((l) => l[1].split('|').includes(code.toLowerCase()))) || LANGUAGES.find((l) => l[3].test(text)) || LANGUAGES.find((l) => l[2]?.test(text)) || [''])[0];
}
let albumInfo = new Map(); // album -> { cover, lang }, for the songs in it that lack their own
function updateAlbumInfo() {
  albumInfo = new Map();
  for (const f of allAudio()) {
    const t = tags[f.path];
    if (!t?.album) continue;
    const key = plain(t.album), info = albumInfo.get(key) || { cover: '', lang: '' };
    info.cover ||= t.cover;
    info.lang = langs[f.path] || info.lang || t.lang;
    albumInfo.set(key, info);
  }
}
const infoOf = (f) => (tags[f.path]?.album ? albumInfo.get(plain(tags[f.path].album)) : null);
const languageOf = (f) => langs[f.path] || tags[f.path]?.lang || infoOf(f)?.lang || UNKNOWN_LANGUAGE;
const coverOf = (f) => tags[f.path]?.cover || infoOf(f)?.cover;
/** All songs by album, artist or language: key -> { key, name, files, cover, artists }. */
function groups(by = groupBy) {
  updateAlbumInfo();
  const all = new Map();
  const namesOf = { album: (f) => [albumOf(f)], artist: artistsOf, language: (f) => [languageOf(f)] }[by];
  for (const f of allAudio()) {
    for (const name of namesOf(f)) {
      const key = plain(name);
      if (!all.has(key)) all.set(key, { key, name, files: [], cover: '', artists: new Set() });
      const g = all.get(key);
      if (g.files.at(-1) !== f) g.files.push(f);
      g.cover ||= coverOf(f) || '';
      if (tags[f.path]?.artist) g.artists.add(tags[f.path].artist);
    }
  }
  return all;
}
function chooseLanguage(files) {
  const now = files.length === 1 && languageOf(files[0]), last = localStorage.getItem('lastLanguage');
  const names = [...LANGUAGES.map((l) => l[0]), 'Other'].sort((a, b) => (b === last) - (a === last)); // the last choice first
  menu(files.length === 1 ? `Language of ${titleOf(files[0])}` : `Language of these ${files.length} songs`, names.map((name) => [name, () => {
    for (const f of files) langs[f.path] = name;
    localStorage.setItem('langs', JSON.stringify(langs));
    localStorage.setItem('lastLanguage', name);
    updateAlbumInfo();
    toast(`Language set to ${name}`);
    render();
  }, name === now]));
}
let askedFor = 0; // the playId already dealt with
/** Asks for the language of the song that has started, if nothing tells it and the user can see the question. */
window.askLanguage = async () => {
  const f = current, id = playId;
  if (f?.kind !== 'audio' || askedFor === id || video.paused || video.readyState < 3) return;
  if (window.Android?.inFront && !Android.inFront()) return; // asked when the app is opened again
  if ($('menu').open) return; // asked when it closes
  if (tags[f.path]?.v !== 2) { // not read yet, or from a folder that is not a source
    askedFor = id;
    const { value } = await call('details', { path: f.path, size: f.size });
    if (!value) return;
    keepTag({ ...value, path: f.path, size: f.size });
    tagsChanged(true);
    if (id !== playId) return;
    askedFor = 0;
    return askLanguage();
  }
  askedFor = id;
  if (languageOf(f) === UNKNOWN_LANGUAGE) chooseLanguage([f]);
};
video.addEventListener('playing', () => askLanguage());
$('menu').addEventListener('close', () => askLanguage());
$('groups').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  groupBy = b.dataset.by;
  localStorage.setItem('groupBy', groupBy);
  showAlbum('');
};
const thumbs = new Map(); // cover id -> its small picture, kept in memory so that rows show it at once
function thumbOf(id) {
  if (!thumbs.has(id)) {
    const img = new Image();
    img.onerror = () => thumbs.delete(id); // tried again next time
    img.src = `cover?id=${id}&small=1`;
    thumbs.set(id, img);
  }
  return thumbs.get(id);
}
/** A cover over an icon, which stays if there is none. Large places show the small version until the full one is there. */
function fillThumb(box, cover, name, large = false) {
  const shows = `${name} ${cover || ''}`;
  if (box.dataset.shows === shows) return; // drawing it again would only flicker
  box.dataset.shows = shows;
  box.replaceChildren(icon(name));
  if (!cover) return;
  const add = (src, lazy) => {
    const img = new Image(), under = [...box.children];
    img.alt = '';
    img.decoding = lazy ? 'async' : 'sync';
    if (lazy) img.loading = 'lazy';
    const done = () => { for (const e of under) e.remove(); };
    img.onload = done;
    img.onerror = () => { img.remove(); delete box.dataset.shows; };
    img.src = src;
    box.append(img);
    if (img.complete && img.naturalWidth) done();
  };
  add(thumbOf(cover).src, false);
  if (large) add(`cover?id=${cover}`, true);
}
function showAlbum(key) {
  openAlbum = key;
  $('filter').value = '';
  $('scroll').scrollTop = 0;
  render();
}

let reading = 0; // songs still to look at
let tagsDrawn = 0;
function tagsChanged(last) {
  updateAlbumInfo();
  if (!last && Date.now() - tagsDrawn < 1500) return;
  tagsDrawn = Date.now();
  try { localStorage.setItem('tags', JSON.stringify(tags)); } catch {}
  if (!$('menu').open && (view === 'albums' || view === 'all')) render();
}
function keepTag(t) {
  if (t.title === undefined) return; // failed; tried again next time
  const old = tags[t.path];
  tags[t.path] = {
    v: 2, size: t.size, title: clean(t.title), album: cleanAlbum(t.album), artist: clean(t.artist),
    track: parseInt(t.track, 10) || 0, pic: t.pic, cover: t.cover || (old?.size === t.size && old.cover) || '',
    lang: languageIn([t.title, t.album, t.artist, t.genre, t.path].join(' '), t.language),
  };
  if (current?.path === t.path) { showCurrent(); report(); }
}
let tagRun = 0; // a reload starts a new one, and the old one then stops
async function readAll(list, covers) {
  const run = tagRun;
  reading = list.length;
  let { error } = await call('tags', { list: JSON.stringify(list), covers: covers ? 1 : 0 });
  while (!error && reading) {
    await new Promise((r) => setTimeout(r, 400));
    if (run !== tagRun) return;
    const reply = await call('tagged');
    if (run !== tagRun) return;
    error = reply.error;
    if (error) break;
    reading = reply.value.left;
    reply.value.done.forEach(keepTag);
    if (reply.value.done.length) tagsChanged(false);
  }
  reading = 0;
  tagsChanged(true);
}
let readingTags = false, readingCovers = false;
/** Reads each new song's details once, in the background: first all names, then one cover for each album. */
async function readTags() {
  if (readingTags) return;
  readingTags = true;
  const run = tagRun;
  const need = (f) => ({ path: f.path, size: f.size });
  const songs = allAudio().filter((f) => tags[f.path]?.size !== f.size || tags[f.path].v !== 2).map(need);
  if (songs.length) await readAll(songs, false);
  if (run !== tagRun) return;
  const place = (g) => (shown.findIndex((f) => f.album?.key === g.key || g.files.includes(f)) + 1) || Infinity; // what is on screen comes first
  const covers = [...groups('album').values()].filter((g) => !g.cover).map((g) => [place(g), g]).sort((a, b) => (a[0] === b[0] ? 0 : a[0] - b[0])).map(([, g]) => g)
    .map((g) => g.files.filter((f) => tags[f.path]?.pic > 0).sort((a, b) => tags[a.path].pic - tags[b.path].pic)[0]).filter(Boolean).map(need);
  readingCovers = true;
  if (covers.length) await readAll(covers, true);
  if (run !== tagRun) return;
  readingTags = readingCovers = false;
  if (!songs.length && !covers.length) return;
  const known = Object.values(tags);
  console.log(`Paata song details: ${known.length} read, ${known.filter((t) => t.album).length} with album, ${known.filter((t) => t.cover).length} with cover`);
}
/** Forgets songs and covers that are no longer used anywhere, and notices lost covers, so that they are read again. */
async function tidyTags() {
  const used = new Set([...Object.values(library).flat(), ...[...playlists, ...BUILT_IN].flatMap((p) => p.files)].map((f) => f.path));
  for (const path of Object.keys(tags)) if (!used.has(path)) delete tags[path];
  const { value } = await call('covers', { keep: JSON.stringify([...new Set(Object.values(tags).map((t) => t.cover).filter(Boolean))]) });
  if (!value?.length) return;
  const missing = new Set(value);
  for (const t of Object.values(tags)) if (missing.has(t.cover)) t.cover = '';
  tagsChanged(true);
}

// ---------- menu ----------
/** Shows choices: [[label, run, chosen], ...]. Every choice closes the menu first. */
function menu(title, items) {
  $('menu-title').textContent = title;
  $('menu-name').hidden = true;
  $('menu-items').replaceChildren(...items.map(([label, run, chosen]) => {
    const b = button(label, () => { $('menu').close(); run(); });
    b.type = 'button';
    if (chosen) b.setAttribute('aria-pressed', true);
    return b;
  }));
  $('menu-form').onsubmit = (e) => e.preventDefault();
  if (!$('menu').open) $('menu').showModal();
}
/** A button that offers the options of a hidden select. */
function picker(id, select, title) {
  $(id).onclick = () => menu(title, [...$(select).options].map((o) => [o.text, () => {
    $(select).value = o.value;
    $(select).dispatchEvent(new Event('change'));
  }, o.selected]));
}
picker('sort-go', 'sort', 'Sort by');
picker('speed-go', 'speed', 'Speed');
picker('quality-go', 'quality', 'Video quality');
function askName(title, value, done) {
  menu(title, []);
  $('menu-name').hidden = false;
  $('menu-name').value = value;
  const save = button('Save', null);
  save.className = 'primary';
  $('menu-items').replaceChildren(save);
  $('menu-form').onsubmit = (e) => {
    e.preventDefault();
    const name = $('menu-name').value.trim();
    if (!name) return;
    $('menu').close();
    done(name);
  };
  $('menu-name').focus();
}
$('menu-cancel').onclick = () => $('menu').close();
$('menu').onclick = (e) => { if (e.target === $('menu')) $('menu').close(); }; // tapped outside

// ---------- playlists ----------
async function savePlaylists() {
  const { error } = await call('playlists', { list: JSON.stringify(playlists) });
  if (view === 'playlists') { fillPlaylist(); render(); }
  if (error) toast(`Could not save the playlist. ${error.message}`);
}
function openPlaylist(list) {
  openList = list;
  $('filter').value = '';
  $('scroll').scrollTop = 0;
  fillPlaylist();
  render();
}
function fillPlaylist() {
  const list = openList;
  setTitle(list ? list.name : 'Playlists', Boolean(list));
  if (list) {
    // Prefer the latest details, but keep files whose source was removed.
    const latest = new Map(sources.flatMap((x) => library[x.id] || []).map((f) => [f.path, f]));
    entries = list.files.map((f) => latest.get(f.path) || f);
  } else {
    entries = [...BUILT_IN, ...playlists].map((p) => ({ name: p.name, path: '', isDir: true, kind: p.icon || 'list', list: p }));
  }
}

// ---------- favourites, recently played, and files saved on this phone ----------
const SAVED = { name: 'Saved files', icon: 'save', get files() { return [...saved.values()]; }, hint: 'Nothing saved yet. Tap ⋮ beside a song and choose Save on this phone, or use the ⋮ at the top for a whole album. Saved songs play without internet.' };
const BUILT_IN = [
  { name: 'Favourites', icon: 'heart', get files() { return favourites; }, hint: 'No favourites yet. Tap the heart in the player, or ⋮ beside any song or video.' },
  { name: 'Recently played', icon: 'recent', get files() { return recent; }, hint: 'What you play shows up here.' },
  SAVED,
];
async function keepList(name, list) {
  const { error } = await call(name, { list: JSON.stringify(list) });
  if (error) toast(error.message);
}
/** After a change to one of these lists: marks in rows, and the list itself if it is open. */
function listChanged(list) {
  drawMarks();
  if (view === 'playlists' && (!openList || openList === list)) { fillPlaylist(); render(); }
}
const isFavourite = (f) => favourites.some((x) => x.path === f.path);
function favourite(f) {
  const had = isFavourite(f);
  favourites = had ? favourites.filter((x) => x.path !== f.path) : [f, ...favourites];
  keepList('favourites', favourites);
  toast(had ? 'Removed from Favourites' : 'Added to Favourites');
  showHeart();
  listChanged(BUILT_IN[0]);
}
const showHeart = () => $('heart').setAttribute('aria-pressed', Boolean(current && isFavourite(current)));
let heardId = 0;
/** Something counts as played after five seconds, so skipping past songs does not fill the list. */
function noteHeard() {
  if (!current || current.kind === 'image' || heardId === playId) return;
  let heard = 0;
  for (let i = 0; i < video.played.length; i++) heard += video.played.end(i) - video.played.start(i);
  if (heard < 5 && !video.ended) return;
  heardId = playId;
  recent = [current, ...recent.filter((f) => f.path !== current.path)].slice(0, 100);
  keepList('recent', recent);
}
video.addEventListener('timeupdate', noteHeard);

const isSaved = (f) => saved.has(f.path);
/** Saves files on the phone; with none, tries again what is left. */
async function save(files) {
  const fresh = files.filter((f) => !isSaved(f) && !waiting.has(f.path));
  for (const f of fresh) waiting.set(f.path, f);
  saving.error = '';
  const { error } = await call('save', { list: JSON.stringify(fresh) });
  if (error) { for (const f of fresh) waiting.delete(f.path); toast(error.message); }
  else for (const f of fresh) if (!isSaved(f)) waiting.set(f.path, f); // a reply on its way may have cleared them
  if (!error && fresh.length) toast(`Saving ${count(fresh.length, 'file')} on this phone`);
  drawSaving();
  followSaving();
}
async function unsave(files) {
  for (const f of files) { saved.delete(f.path); waiting.delete(f.path); }
  if (!waiting.size) saving = { now: '', percent: 0, error: '' };
  listChanged(SAVED);
  const { error } = await call('unsave', { paths: JSON.stringify(files.map((f) => f.path)) });
  if (error) toast(error.message);
}
let following = false, followMore = false, followRun = 0;
async function followSaving() {
  followMore = true;
  if (following) return;
  following = true;
  const run = ++followRun;
  while (followMore && run === followRun) {
    followMore = false;
    const { value } = await call('saving');
    if (!value) break;
    const { done, gone, left, error } = value;
    // The user can take a file off the phone just before this reply.
    for (const f of done) if (waiting.delete(f.path)) saved.set(f.path, f);
    for (const path of gone) waiting.delete(path);
    if (!left) waiting.clear();
    if (gone.length) toast(`${count(gone.length, 'file')} no longer on TeraBox`);
    if (error && !saving.error) toast(`Saving stopped. ${error}`);
    else if (done.length && !left) toast('Saved on this phone');
    saving = value;
    if (done.length || gone.length) listChanged(SAVED); else drawSaving();
    if (!left || error) continue;
    followMore = true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (run === followRun) following = false;
}
function useSaved(value) {
  saved = new Map(value.saved.map((f) => [f.path, f]));
  waiting = new Map(value.waiting.map((f) => [f.path, f]));
}
const savingText = () => (!waiting.size ? '' : saving.error ? `${count(waiting.size, 'file')} not saved yet. ${saving.error}` : `Saving ${count(waiting.size, 'file')} · ${saving.percent}%`);
function drawSaving() {
  drawMarks();
  if (view === 'playlists') drawStatus();
}
/** Small signs in front of a row's details: favourite, saved, or on its way. */
function drawMark(mark, path) {
  const signs = [];
  if (isFavourite({ path })) { const heart = icon('heart'); heart.classList.add('heart'); signs.push(heart); }
  if (saved.has(path)) signs.push(icon('save'));
  else if (waiting.has(path)) signs.push(saving.error ? 'Not saved yet · ' : saving.now === path ? `Saving ${saving.percent}% · ` : 'Waiting to save · ');
  mark.replaceChildren(...signs);
}
function drawMarks() { for (const m of $('files').querySelectorAll('.mark')) drawMark(m, m.closest('.file').dataset.path); }
const sizeOf = (files) => bytes(files.reduce((n, f) => n + (f.size || 0), 0));
/** Menu choices for keeping files on the phone. */
function saveChoices(files) {
  const fresh = files.filter((f) => !isSaved(f) && !waiting.has(f.path)), here = files.filter(isSaved), coming = files.filter((f) => waiting.has(f.path));
  const one = files.length === 1;
  return [
    ...(fresh.length ? [[one ? 'Save on this phone' : 'Save on this phone…', () => (one ? save(fresh)
      : menu(`Save ${count(fresh.length, 'file')} (${sizeOf(fresh)}) on this phone?`, [['Save', () => save(fresh)]]))]] : []),
    ...(coming.length ? [['Stop saving', () => unsave(coming)]] : []),
    ...(here.length ? [[one ? 'Remove from this phone' : 'Remove from this phone…', () => (one ? unsave(here)
      : menu(`Remove ${count(here.length, 'saved file')} (${sizeOf(here)}) from this phone? They stay on TeraBox.`, [['Remove', () => unsave(here)]]))]] : []),
  ];
}
$('saving-go').onclick = () => (saving.error ? save([]) : unsave([...waiting.values()]));
$('heart').onclick = () => { if (current) favourite(current); };
/** The app calls this whenever it comes to the front. */
window.appShown = () => { if (started) playAsked(); askLanguage(); if (waiting.size && saving.error) save([]); };

function newPlaylist(files = []) {
  askName('New playlist', '', (name) => {
    playlists.push({ name, files: [] });
    addTo(playlists.at(-1), files);
  });
}
function addTo(list, files) {
  const have = new Set(list.files.map((f) => f.path));
  const fresh = files.filter((f) => !have.has(f.path));
  list.files.push(...fresh);
  if (files.length) toast(fresh.length ? `Added to ${list.name}` : `Already in ${list.name}`);
  savePlaylists();
}
function choosePlaylist(files) {
  menu(files.length === 1 ? files[0].name : `Add ${files.length} files to`, [
    ...playlists.map((p) => [p.name, () => addTo(p, files)]),
    ['New playlist…', () => newPlaylist(files)],
  ]);
}
function playNext(f) {
  if (!current || current.kind === 'image') return playFrom(f);
  if (f.path === current.path) return;
  queue = queue.filter((x) => x.path !== f.path);
  upNext = upNext.filter((x) => x.path !== f.path);
  queue.splice(queue.indexOf(current) + 1 + upNext.length, 0, f);
  upNext.push(f);
}
function fileMenu(f) {
  const items = [['Play next', () => playNext(f)], [isFavourite(f) ? 'Remove from Favourites' : 'Add to Favourites', () => favourite(f)], ['Add to playlist…', () => choosePlaylist([f])],
    ...(f.kind === 'audio' ? [['Set language…', () => chooseLanguage([f])]] : []), ...saveChoices([f])];
  if (view === 'playlists' && openList && !openList.icon) {
    const list = openList, i = list.files.findIndex((x) => x.path === f.path);
    const move = (to) => { list.files.splice(to, 0, ...list.files.splice(i, 1)); savePlaylists(); };
    if (i > 0) items.push(['Move up', () => move(i - 1)]);
    if (i < list.files.length - 1) items.push(['Move down', () => move(i + 1)]);
    items.push(['Remove from this playlist', () => { list.files.splice(i, 1); savePlaylists(); }]);
  }
  menu(titleOf(f), items);
}
$('new-list').onclick = () => newPlaylist();
$('more').onclick = () => {
  const list = view === 'playlists' && openList, files = shown.filter(isPlayable), songs = files.filter((f) => f.kind === 'audio');
  const coming = list === SAVED ? [...waiting.values()] : [];
  menu($('title').textContent, [
    ...(files.length && view !== 'playlists' ? [['Add all to playlist…', () => choosePlaylist(files)]] : []),
    ...(songs.length && view !== 'all' ? [['Set language of all…', () => chooseLanguage(songs)]] : []),
    ...(files.length || coming.length ? saveChoices([...files, ...coming]) : []),
    ...(list === BUILT_IN[1] && files.length ? [['Clear this list', () => { recent = []; keepList('recent', recent); listChanged(list); }]] : []),
    ...(list && !list.icon ? [
      ['Rename', () => askName('Rename playlist', list.name, (name) => { list.name = name; savePlaylists(); })],
      ['Delete', () => menu(`Delete "${list.name}"?`, [['Delete playlist', () => {
        playlists = playlists.filter((p) => p !== list);
        openList = null;
        savePlaylists();
      }]])],
    ] : []),
    ...(list ? [] : [['New playlist…', () => newPlaylist()]]),
  ]);
};

// ---------- media list ----------
function render() {
  const found = view === 'albums' ? groups() : null, album = found?.get(openAlbum);
  if (found) {
    entries = album ? album.files : [...found.values()].map((a) => ({
      name: a.name, path: '', isDir: true, kind: 'album', album: a, modified: Math.max(...a.files.map((f) => f.modified)), size: a.files.length,
    }));
    setTitle(album ? album.name : 'Music', Boolean(album));
    for (const b of $('groups').children) b.setAttribute('aria-pressed', b.dataset.by === groupBy);
    if (album) {
      fillThumb($('album-cover'), album.cover, 'album', true);
      $('album-info').textContent = groupBy === 'album' ? [...album.artists].slice(0, 3).join(', ') : '';
    }
  }
  $('album-head').hidden = !album || groupBy !== 'album';
  $('groups').hidden = !found || Boolean(album) || !found.size;
  $('files').classList.toggle('grid', Boolean(found) && !album);
  const term = $('filter').value.trim().toLowerCase();
  const order = {
    name: (a, b) => (a.name.startsWith(UNKNOWN_LANGUAGE) || a.name === UNKNOWN_ARTIST) - (b.name.startsWith(UNKNOWN_LANGUAGE) || b.name === UNKNOWN_ARTIST) || byName(titleOf(a), titleOf(b)),
    artist: (a, b) => !tags[a.path]?.artist - !tags[b.path]?.artist || byName(tags[a.path]?.artist || '', tags[b.path]?.artist || '') || byName(titleOf(a), titleOf(b)),
    album: (a, b) => byName(albumOf(a), albumOf(b)) || (tags[a.path]?.track || 999) - (tags[b.path]?.track || 999) || byName(titleOf(a), titleOf(b)),
    newest: (a, b) => b.modified - a.modified,
    largest: (a, b) => b.size - a.size,
  }[$('sort').value];
  const files = view === 'all' ? allMedia() : entries;
  const kinds = new Set(files.map((f) => f.kind).filter(Boolean));
  $('types').hidden = view !== 'all' || kinds.size < 2;
  if ($('types').hidden || !kinds.has(type)) type = '';
  for (const b of $('types').children) {
    b.hidden = Boolean(b.dataset.type) && !kinds.has(b.dataset.type);
    b.setAttribute('aria-pressed', b.dataset.type === type);
  }
  shown = files.filter((f) => f.kind && (!type || f.kind === type) && `${f.name} ${titleOf(f)} ${tags[f.path]?.album || ''} ${tags[f.path]?.artist || ''}`.toLowerCase().includes(term))
    .sort((a, b) => (view === 'playlists' ? 0 : album && groupBy === 'album' ? (tags[a.path]?.track || 999) - (tags[b.path]?.track || 999) || byName(a.name, b.name) : Boolean(b.isDir) - Boolean(a.isDir) || order(a, b)));
  $('files').replaceChildren(...shown.map(row));
  $('play-row').hidden = !shown.some(isPlayable);
  $('tools').hidden = !files.length;
  const open = view === 'folders' && trail.at(-1)?.path;
  $('upload').hidden = !open || !isOwn(open);
  $('remove-folder').hidden = !open || !inAllMedia(open);
  $('add-folder').hidden = !open || inAllMedia(open) || !(isOwn(open) || hidden.includes(open)); // part of a link can only be put back
  $('sort-go').hidden = view === 'playlists' || Boolean(album); // these keep the order you give them
  drawStatus();
  $('new-list').hidden = view !== 'playlists' || Boolean(openList);
  $('empty-go').hidden = shown.length > 0 || sources.length > 0 || view === 'playlists';
}
/** The line above the list, which also tells how saving goes. */
function drawStatus() {
  const grouped = $('files').classList.contains('grid'), term = $('filter').value.trim(), media = shown.filter((f) => !f.isDir).length;
  $('saving-go').hidden = openList !== SAVED || view !== 'playlists' || !waiting.size;
  $('saving-go').textContent = saving.error ? 'Try again' : 'Stop saving';
  $('status').classList.toggle('empty', !shown.length);
  $('status').textContent = grouped && shown.length ? `${count(shown.length, groupBy)}${reading ? ` · ${readingCovers ? 'Loading covers' : 'Reading songs'}: ${reading} left` : ''}`
    : view === 'playlists' && (openList === SAVED || !openList) && waiting.size && !term ? savingText()
    : view === 'playlists' && !openList && !playlists.length && !term ? 'Make a playlist, then tap ⋮ beside any song or video to add it.'
    : openList === SAVED && view === 'playlists' && shown.length ? `${count(media, 'file')} · ${sizeOf(shown)}`
    : shown.length && !media ? ''
    : shown.length ? count(media, 'file')
    : term ? 'Nothing matches that search.'
      : view === 'playlists' ? (openList?.hint ? openList.hint : openList ? 'This playlist is empty. Tap ⋮ beside any song or video to add it.' : 'Make a playlist, then tap ⋮ beside any song or video to add it.')
      : !sources.length ? 'Add a TeraBox folder and everything in it shows up here.'
      : view === 'albums' ? 'No songs yet. Songs from your added folders are grouped by movie or album here.'
      : view === 'all' && sources.some((x) => progress[x.id]?.busy) ? 'Looking for media…' : 'No music, videos or pictures here.';
}
function row(f) {
  const li = document.createElement('li');
  const b = document.createElement('button');
  b.className = 'file';
  b.dataset.path = f.path;
  b.classList.toggle('current', f.path === current?.path);
  const thumb = document.createElement('span');
  thumb.className = f.isDir && !f.album ? 'thumb folder' : 'thumb';
  const cover = f.album ? f.album.cover : coverOf(f);
  if (cover || !f.thumb) fillThumb(thumb, cover, f.kind, Boolean(f.album)); else thumb.append(icon(f.kind));
  if (f.thumb && !f.isDir && !cover) {
    const img = new Image();
    img.loading = 'lazy';
    img.alt = '';
    img.onload = () => thumb.replaceChildren(img);
    img.src = f.thumb;
    thumb.append(img); // lazy images only load once they are in the page
  }
  const text = document.createElement('span');
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = titleOf(f);
  const meta = document.createElement('span');
  meta.className = 'meta';
  meta.textContent = f.album ? count(f.album.files.length, 'song') : f.list ? count(f.list.files.length, 'file') : f.isDir ? (sources.some((x) => leftOut(f.path, x)) && !inAllMedia(f.path) ? 'Folder · not in All media' : 'Folder') : [f.duration && clock(f.duration), bytes(f.size), view === 'albums' && groupBy !== 'artist' || view === 'all' && $('sort').value === 'artist' ? tags[f.path]?.artist : tags[f.path]?.album || (view === 'all' && sources.length > 1 && sources.find((x) => x.id === f.source)?.name)].filter(Boolean).join(' · ');
  if (isPlayable(f)) { const mark = document.createElement('span'); mark.className = 'mark'; drawMark(mark, f.path); meta.prepend(mark); }
  text.append(name, meta);
  b.append(thumb, text);
  b.onclick = () => (f.album ? showAlbum(f.album.key) : f.list ? openPlaylist(f.list) : f.isDir ? openFolder([...trail, { label: f.name, path: f.path }]) : playFrom(f));
  li.append(b);
  if (isPlayable(f)) {
    const more = button('', () => fileMenu(f));
    more.append(icon('more'));
    more.className = 'icon more';
    more.setAttribute('aria-label', `Options for ${titleOf(f)}`);
    li.append(more);
  }
  return li;
}
$('filter').addEventListener('input', render);
$('sort').addEventListener('change', render);
$('play-all').onclick = () => { setShuffle(false); playFrom(shown.find(isPlayable)); };
$('shuffle-all').onclick = () => {
  const list = shown.filter(isPlayable);
  setShuffle(true);
  playFrom(list[Math.floor(Math.random() * list.length)]);
};

// ---------- queue ----------
const isSubtitle = (f) => ['srt', 'vtt'].includes(extOf(f.name));
const isPlayable = (f) => f.kind === 'video' || f.kind === 'audio';

function playFrom(f) {
  queue = shown.filter(f.kind === 'image' ? (x) => x.kind === 'image' : isPlayable);
  upNext = [];
  siblings = f.source ? (library[f.source] || []).filter((x) => x.folder === f.folder) : entries;
  history = [];
  play(f);
  if (f.kind !== 'audio') openPlayer(true);
}
function step(delta, automatic = false) {
  if (!current) return;
  if (automatic && repeat === 'one') { video.currentTime = 0; video.play(); return; }
  const go = (f) => { play(f); steppedOn = delta > 0; };
  if (delta < 0 && shuffle && history.length) return play(history.pop(), false);
  let target;
  if (delta > 0 && upNext.length) return go(upNext.shift());
  if (shuffle && delta > 0 && queue.length > 1) {
    let unheard = queue.filter((f) => f !== current && !history.includes(f));
    if (!unheard.length && (repeat === 'all' || !automatic)) {
      history = [];
      unheard = queue.filter((f) => f !== current);
    }
    target = unheard[Math.floor(Math.random() * unheard.length)];
  } else {
    let i = queue.indexOf(current) + delta;
    if (repeat === 'all' || !automatic) i = (i + queue.length) % queue.length;
    target = queue[i];
  }
  if (target) go(target);
}
let steppedOn = false; // the current file was reached with next, or by itself
/** Without internet, moving on goes to the next song that is saved on the phone. */
function nextSaved() {
  if (!steppedOn) return null;
  if (shuffle) { const left = queue.filter((f) => f !== current && isSaved(f) && !history.includes(f)); return left[Math.floor(Math.random() * left.length)]; }
  const i = queue.indexOf(current);
  return [...queue.slice(i + 1), ...(repeat === 'all' ? queue.slice(0, i) : [])].find(isSaved);
}

// ---------- playback ----------
function release() {
  hls?.destroy();
  hls = null;
  video.pause();
  video.removeAttribute('src');
  video.load();
}
/** Puts a blurred, darkened copy of the cover behind the app. Blurred once at a tiny size, so it costs nothing while scrolling. */
function setArt(cover) {
  const root = document.documentElement;
  if ((root.dataset.art || '') === (cover || '')) return;
  root.dataset.art = cover || '';
  const none = () => { root.style.removeProperty('--art'); $('stage').classList.remove('pictured'); };
  if (!cover) return none();
  const from = thumbOf(cover);
  const draw = () => {
    if (root.dataset.art !== cover) return; // another song by now
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.filter = 'blur(5px) saturate(1.7) brightness(.55)';
    g.drawImage(from, -10, -10, 84, 84); // past the edges, where a blur fades out
    root.style.setProperty('--art', `url(${c.toDataURL()})`);
    setSheet(from);
    setHue(g.getImageData(0, 0, 64, 64).data);
    $('stage').classList.add('pictured');
  };
  if (from.complete && from.naturalWidth) draw();
  else {
    from.addEventListener('load', draw, { once: true });
    from.addEventListener('error', () => { if (root.dataset.art === cover) { root.dataset.art = ''; none(); } }, { once: true });
  }
}
/** The main colour of the cover, for the theme that follows it: the direction in which its colours pull most. */
function setHue(data) {
  let x = 0, y = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    x += r - (g + b) / 2;
    y += (g - b) * Math.sqrt(3) / 2;
  }
  document.documentElement.style.setProperty('--hue', Math.round((Math.atan2(y, x) * 180 / Math.PI + 360) % 360));
}
/**
 * What the full player shows around a song's cover: the cover again with its mirror image above and below, all blurred,
 * so that the edges of the sharp one melt into it. Lies exactly behind the cover, three times as high.
 */
function setSheet(from) {
  const size = 96, more = 16, style = $('stage').style;
  const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d', { willReadFrequently: true })]; };
  const [sharp, s] = canvas(size + 2 * more, 3 * size); // wider, as a blur fades out at the edges
  const { naturalWidth: w, naturalHeight: h } = from, side = Math.min(w, h);
  for (const x of [-1, 0, 1]) {
    for (const y of [-1, 0, 1]) {
      s.setTransform(x ? -1 : 1, 0, 0, y ? -1 : 1, more + size * (x ? x + 1 : 0), size * (y ? y + 2 : 1));
      s.drawImage(from, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size);
    }
  }
  const [soft, g] = canvas(size, 3 * size);
  g.filter = 'blur(7px) saturate(1.25)';
  g.drawImage(sharp, -more, 0);
  style.setProperty('--sheet', `url(${soft.toDataURL('image/jpeg', 0.92)})`);
  /** How black the shade must be there for white words to stand out, from the brightest spot. */
  const shade = (y1, y2) => {
    const { data } = g.getImageData(0, y1, size, y2 - y1);
    let most = 0;
    for (let i = 0; i < data.length; i += 4) most = Math.max(most, 0.2126 * data[i] ** 2.2 + 0.7152 * data[i + 1] ** 2.2 + 0.0722 * data[i + 2] ** 2.2);
    return Math.max(0.15, 1 - 0.3 / (most ** (1 / 2.2) / 255 || 1)).toFixed(2);
  };
  style.setProperty('--shade', shade(172, 260));
  style.setProperty('--top-shade', shade(38, 96));
}
/** Name, album and cover of the current file, in both players. */
function showCurrent() {
  const f = current, cover = coverOf(f);
  $('from').textContent = $('album').textContent = tags[f.path]?.album || sources.find((x) => x.id === f.source)?.name || '';
  $('mini-name').textContent = $('now').textContent = titleOf(f);
  fillThumb($('mini-thumb'), cover, f.kind);
  setArt(cover);
  fillThumb($('placeholder'), cover, 'audio', true);
  showHeart();
  document.title = `${titleOf(f)} – Paata`;
  syncMini();
}
/** Songs share their album's cover, but the one playing gets its own. */
async function loadCover(f) {
  const t = tags[f.path];
  if (f.kind !== 'audio' || !t?.pic || t.cover) return;
  const { value } = await call('details', { path: f.path, size: f.size });
  if (value?.cover) { t.cover = value.cover; tagsChanged(true); if (current === f) { showCurrent(); report(); } }
}
function play(f, addToHistory = true) {
  rememberPosition();
  if (current && current !== f && addToHistory) history.push(current);
  current = f;
  $('shell').classList.remove('empty');
  playId++;
  tries = failedAt = 0;
  mending = false;
  steppedOn = false;
  release();
  clearSubtitles();
  $('stage').dataset.kind = f.kind;
  $('mini-play').hidden = f.kind === 'image';
  say('');
  showCurrent();
  loadCover(f);
  for (const b of $('files').querySelectorAll('.file')) b.classList.toggle('current', b.dataset.path === f.path);
  $('image').hidden = f.kind !== 'image';
  $('image').removeAttribute('src');
  $('placeholder').hidden = f.kind !== 'audio';
  if (f.kind === 'image') window.Android?.stopped();
  if (f.kind === 'image') { $('image').alt = f.name; $('image').src = mediaUrl(f.path); return; }
  if (f.kind === 'video') loadSubtitles(f);
  start(positions[f.path] || 0);
}
function start(at, go = true) {
  wanted = go;
  const q = $('quality').value;
  const streams = ['1080', '720', '480', '360'];
  if (isSaved(current)) attempts = current.kind === 'video' && !current.path.startsWith('share:') ? ['original', '720', '480', '360'] : ['original'];
  else if (current.kind === 'audio' || current.path.startsWith('share:')) attempts = ['original'];
  else if (q === 'original') attempts = ['original'];
  // Auto prefers TeraBox's converted stream: it plays formats Chromium cannot decode.
  else if (q === 'auto') attempts = ['720', '480', '360', 'original'];
  else attempts = [...streams.slice(streams.indexOf(q)), 'original'];
  tryNext(at, go);
}
const PAUSES = [400, 1500, 4000]; // before a file is tried again
let tries = 0, failedAt = 0, skipped = 0;
// A player that failed counts as paused, so what the user wants is kept here while Paata tries again (mending).
let wanted = false, mending = false;
const isPlaying = () => (mending ? wanted : !video.paused);
function setPlaying(on) {
  if (!current || current.kind === 'image') return;
  if (mending) { wanted = on; setBusy(on); syncPlay(); report(); }
  else if (on && video.error) play(current);
  else if (on) video.play().catch(() => {});
  else video.pause();
}
video.addEventListener('play', () => { wanted = true; });
video.addEventListener('pause', () => { if (video.paused && !video.error && !mending) wanted = false; });
for (const e of ['loadeddata', 'playing']) video.addEventListener(e, () => { mending = false; syncPlay(); });
/**
 * Every way to play the file failed. Mostly that is a short gap in the connection, so this first tries again quietly,
 * from the same moment. Only then does it say what is wrong, or move on when the file came up by itself.
 */
async function recover(id, at) {
  const item = current, mine = () => id === playId;
  const giveUp = (...message) => { mending = false; say(...message); setBusy(false); syncPlay(); tell(); };
  mending = item.kind !== 'image';
  const why = video.error ? `${video.error.code} ${video.error.message}` : 'no error';
  const unreadable = video.error?.code === 3 || /DEMUXER|DECODE/i.test(why); // the file arrived, so asking again does not help
  if (at > failedAt + 5) tries = 0;
  failedAt = at;
  setTimeout(() => { if (mine() && mending) setBusy(wanted); });
  const { error } = await call('check', { path: item.path });
  if (!mine()) return;
  const offline = error?.code === 'NETWORK';
  if (offline) {
    const next = nextSaved();
    if (next) { toast('No internet. Playing saved files.'); play(next); steppedOn = true; return; }
    if (isSaved(item)) return giveUp('The copy on this phone could not be played. Remove it from this phone, then save it again.');
  }
  if (!unreadable && (offline || ((!error || error.code === 'API') && tries < PAUSES.length))) {
    if (offline && tries) say('No connection to TeraBox. This goes on by itself when the internet is back.', 'Try again', () => play(item));
    await new Promise((r) => { setTimeout(r, PAUSES[Math.min(tries++, PAUSES.length - 1)]); window.addEventListener('online', r, { once: true }); });
    if (!mine()) return;
    if (item.kind === 'image') $('image').src = mediaUrl(item.path); else start(at, wanted);
    return;
  }
  const needsYou = error?.code === 'LOGIN' || error?.code === 'VERIFY'; // and so would the next song
  if (steppedOn && !needsYou && repeat !== 'one' && skipped < 5) {
    step(1, true);
    if (!mine()) { skipped++; toast(`Skipped ${titleOf(item)}, which could not be played.`); return; }
  }
  if (!error) {
    const { value, error: failed } = await call('diagnose', { path: item.path, kind: item.kind });
    if (!mine()) return;
    const details = `${failed ? failed.message : value}; player: ${why}`;
    console.log(`Paata playback: ${details}`);
    giveUp(`Could not play this file.\nDetails: ${details}`, 'Try again', () => play(item));
  }
  else if (error.code === 'LOGIN') giveUp(error.message, 'Sign in', signIn);
  else if (error.code === 'VERIFY' && item.source && !isOwn(item.source)) giveUp(error.message, 'Open on TeraBox', () => call('verify', { id: item.source }));
  else giveUp(error.message, 'Try again', () => play(item));
}
video.addEventListener('playing', () => { skipped = 0; if (!$('message').hidden) say(''); });
/** Tries the next way to play; go is false when the user has paused meanwhile. */
function tryNext(at, go = true) {
  const source = attempts.shift();
  const id = playId;
  if (!source) return recover(id, at); // before release(), which would clear video.error
  release();
  let failed = false;
  const fail = () => {
    if (failed || id !== playId) return;
    failed = true;
    tryNext(video.currentTime || at, wanted);
  };
  if (source === 'original') {
    video.src = mediaUrl(current.path);
    video.onerror = fail;
    video.onloadedmetadata = () => { if (at) video.currentTime = at; };
  } else {
    video.onerror = null;
    video.onloadedmetadata = null;
    hls = new Hls({ startPosition: at || -1 });
    const mine = hls;
    let recoveries = 0;
    hls.on(Hls.Events.ERROR, (_e, d) => {
      if (!d.fatal || mine !== hls) return;
      if (d.type === Hls.ErrorTypes.MEDIA_ERROR && recoveries++ < 2) hls.recoverMediaError();
      else fail();
    });
    hls.loadSource(`hls?path=${encodeURIComponent(current.path)}&q=${source}`);
    hls.attachMedia(video);
  }
  video.defaultPlaybackRate = video.playbackRate = Number($('speed').value);
  if (go) video.play().catch(() => {}); // failures arrive through the error events
}
$('image').addEventListener('load', () => { if (current?.kind === 'image') say(''); });
$('image').addEventListener('error', () => { if (current?.kind === 'image') recover(playId, 0); });

// ---------- subtitles: an .srt or .vtt beside the video ----------
function clearSubtitles() {
  video.querySelectorAll('track').forEach((t) => t.remove());
  if (subtitleUrl) URL.revokeObjectURL(subtitleUrl);
  subtitleUrl = null;
  $('subs').hidden = true;
}
async function loadSubtitles(f) {
  const id = playId;
  const stem = f.name.slice(0, f.name.lastIndexOf('.')).toLowerCase();
  const sub = siblings.find((s) => isSubtitle(s) &&
    s.name.toLowerCase().startsWith(`${stem}.`));
  if (!sub) return;
  try {
    const res = await fetch(mediaUrl(sub.path));
    if (!res.ok) return;
    let text = (await res.text()).replace(/^\uFEFF/, '');
    if (id !== playId) return;
    if (!text.startsWith('WEBVTT')) text = 'WEBVTT\n\n' + text.replace(/(\d+:\d+:\d+),(\d+)/g, '$1.$2');
    subtitleUrl = URL.createObjectURL(new Blob([text], { type: 'text/vtt' }));
    const track = document.createElement('track');
    track.kind = 'subtitles';
    track.label = sub.name;
    track.src = subtitleUrl;
    video.append(track);
    $('subs').hidden = false;
    showSubtitles($('subs').getAttribute('aria-pressed') === 'true');
  } catch {} // the video still plays without them
}
function showSubtitles(on) {
  $('subs').setAttribute('aria-pressed', on);
  const track = video.querySelector('track');
  if (track) track.track.mode = on ? 'showing' : 'hidden';
}

// ---------- controls ----------
const toggle = () => setPlaying(!isPlaying());
const toggleFull = () => (document.fullscreenElement ? document.exitFullscreen() : $('stage').requestFullscreen());
const setVolume = (v) => { video.volume = Math.min(1, Math.max(0, v)); video.muted = false; };
const nudge = (s) => { if (video.duration) video.currentTime = Math.min(video.duration, Math.max(0, video.currentTime + s)); };

$('play').onclick = $('mini-play').onclick = toggle;
video.onclick = () => {
  // In full screen the first tap brings the controls back.
  if (document.fullscreenElement && wasIdle) return;
  toggle();
};
$('back').onclick = () => nudge(-10);
$('ahead').onclick = () => nudge(10);
$('prev').onclick = () => step(-1);
$('next').onclick = $('mini-next').onclick = () => step(1);
$('full').onclick = toggleFull;
$('subs').onclick = () => showSubtitles($('subs').getAttribute('aria-pressed') !== 'true');
function setShuffle(on) { shuffle = on; history = []; $('shuffle').setAttribute('aria-pressed', on); }
$('shuffle').onclick = () => setShuffle(!shuffle);
$('repeat').onclick = () => {
  repeat = { off: 'all', all: 'one', one: 'off' }[repeat];
  $('repeat').lastChild.textContent = { off: 'Repeat', all: 'Repeat all', one: 'Repeat one' }[repeat];
  $('repeat').setAttribute('aria-pressed', repeat !== 'off');
};
$('speed').onchange = () => { showChoices(); video.defaultPlaybackRate = video.playbackRate = Number($('speed').value); };
function showChoices() {
  for (const id of ['speed', 'quality']) $(`${id}-go`).lastChild.textContent = $(id).selectedOptions[0].text;
}
$('quality').onchange = () => {
  showChoices();
  localStorage.setItem('quality', $('quality').value);
  if (current?.kind === 'video') { playId++; say(''); start(video.currentTime); }
};
$('seek').oninput = () => { if (video.duration) video.currentTime = ($('seek').value / 1000) * video.duration; };

const syncPlay = () => {
  for (const id of ['play', 'mini-play']) {
    setIcon(id, isPlaying() ? 'pause' : 'play');
    $(id).setAttribute('aria-label', isPlaying() ? 'Pause' : 'Play');
  }
  $('stage').classList.toggle('playing', !video.paused);
};
/** The small player's second line: trouble, loading, or where the file is from. */
function syncMini() {
  const trouble = !$('message').hidden, busy = document.body.classList.contains('busy');
  $('mini-meta').textContent = trouble ? 'Could not play. Tap for details.' : busy ? 'Loading…' : $('from').textContent || (current?.kind === 'image' ? 'Picture' : 'Tap for controls');
  $('mini-meta').classList.toggle('error', trouble);
}
function setBusy(on) { document.body.classList.toggle('busy', on); syncMini(); }
for (const e of ['loadstart', 'waiting', 'seeking']) video.addEventListener(e, () => setBusy(isPlaying()));
for (const e of ['playing', 'pause', 'seeked', 'emptied', 'error']) video.addEventListener(e, () => setBusy(mending && wanted));
function openPlayer(on) {
  if (!on && document.fullscreenElement) document.exitFullscreen();
  $('stage').classList.toggle('open', on);
  $('shell').inert = on;
}
$('mini-open').onclick = () => openPlayer(true);
$('collapse').onclick = () => openPlayer(false);

// The full player also closes by sliding it down: it follows the finger, and springs back if let go early.
let drag = null; // { x, y, on, path: [[time, how far down]] } while a finger may be sliding it
function endDrag(close) {
  const { on } = drag || {};
  drag = null;
  if (!on) return;
  $('stage').style.transition = $('stage').style.transform = '';
  if (close) openPlayer(false);
}
$('stage').addEventListener('touchstart', (e) => {
  endDrag(false);
  const t = e.touches[0];
  if (e.touches.length > 1 || document.fullscreenElement || e.target.closest('#seek, #message') || $('controls').scrollTop > 0) return;
  drag = { x: t.clientX, y: t.clientY, on: false, path: [[e.timeStamp, 0]] };
}, { passive: true });
$('stage').addEventListener('touchmove', (e) => {
  if (!drag) return;
  const x = e.touches[0].clientX - drag.x, y = e.touches[0].clientY - drag.y;
  if (!drag.on && (!e.cancelable || y <= Math.abs(x))) { if (y || x) drag = null; return; } // sideways or up
  drag.on = true;
  e.preventDefault(); // so that letting go does not press a button
  const by = Math.max(0, y);
  drag.path.push([e.timeStamp, by]);
  $('stage').style.transition = 'none';
  $('stage').style.transform = `translateY(${by}px)`;
}, { passive: false });
$('stage').addEventListener('touchend', (e) => {
  if (!drag) return;
  const [, by] = drag.path.at(-1), [at, from] = drag.path.find(([t]) => e.timeStamp - t < 100) || [0, by];
  const speed = (by - from) / Math.max(1, e.timeStamp - at);
  endDrag(by > 40 && by + speed * 200 > 140); // far enough, or quick enough to get there
});
$('stage').addEventListener('touchcancel', () => endDrag(false));
$('now-more').onclick = () => { if (current && isPlayable(current)) choosePlaylist([current]); };
video.addEventListener('play', syncPlay);
video.addEventListener('emptied', syncPlay);
video.addEventListener('pause', () => { syncPlay(); rememberPosition(); });
video.addEventListener('ended', () => step(1, true));
video.addEventListener('volumechange', () => {
  localStorage.setItem('volume', video.volume);
});
const syncTime = () => {
  $('elapsed').textContent = clock(video.currentTime);
  $('total').textContent = clock(video.duration);
  const done = video.duration ? video.currentTime / video.duration : 0;
  $('seek').value = done * 1000;
  $('seek').style.setProperty('--done', `${done * 100}%`);
  $('mini-bar').style.transform = `scaleX(${done})`;
};
for (const e of ['timeupdate', 'durationchange', 'emptied']) video.addEventListener(e, syncTime);
setInterval(() => { if (!video.paused) rememberPosition(); }, 5000);
window.addEventListener('beforeunload', rememberPosition);
document.addEventListener('visibilitychange', rememberPosition);

let idleTimer;
let wasIdle = false;
function wake() {
  $('stage').classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => $('stage').classList.add('idle'), 3000);
}
$('stage').addEventListener('pointerdown', () => { wasIdle = $('stage').classList.contains('idle'); wake(); });
$('stage').addEventListener('pointermove', wake);
document.addEventListener('fullscreenchange', wake);

// ---------- themes ----------
// Their colours are in style.css. The look is how the full player shows a song: poster, wide, tile or disc.
const THEMES = [
  ['poster', 'Poster', 'poster'], ['glass', 'Golden glass', 'tile'], ['royal', 'Royal gold', 'tile'], ['midnight', 'Pure black', 'wide'], ['aurora', 'Aurora', 'tile'],
  ['vinyl', 'Vinyl', 'disc'], ['emerald', 'Emerald palace', 'tile'], ['rose', 'Rose', 'tile'], ['ocean', 'Deep sea', 'tile'], ['neon', 'Neon night', 'tile'],
  ['chroma', 'Song colours', 'wide'], ['paper', 'Paper', 'tile', true], ['lavender', 'Lavender', 'tile', true], ['clay', 'Soft clay', 'disc', true], ['retro', 'Cassette', 'tile', true],
];
function setTheme(name) {
  const [id, , look, light = false] = THEMES.find(([t]) => t === name) || THEMES[0];
  Object.assign(document.documentElement.dataset, { theme: id, look });
  localStorage.setItem('theme', id);
  window.Android?.lightTheme?.(light); // the phone's own signs must be dark on a light page
  for (const b of $('themes').children) b.setAttribute('aria-checked', b.dataset.pick === id);
}
for (const [id, name, look] of THEMES) {
  const b = document.createElement('button'), sample = document.createElement('span');
  b.dataset.pick = id;
  b.setAttribute('role', 'radio');
  sample.className = 'sample';
  Object.assign(sample.dataset, { theme: id, look });
  for (const part of ['art', 'line', 'bar', 'dot']) { const e = document.createElement('span'); e.className = part; sample.append(e); }
  b.append(sample, Object.assign(document.createElement('span'), { className: 'label', textContent: name }));
  b.onclick = () => setTheme(id);
  $('themes').append(b);
}
setTheme(localStorage.getItem('theme'));

// ---------- Android ----------
/** The page is drawn behind the phone's own bars; this is the room they take at the top and bottom. */
window.setInsets = (top, bottom) => {
  document.documentElement.style.setProperty('--top', `${top}px`);
  document.documentElement.style.setProperty('--bottom', `${bottom}px`);
};
if (window.Android?.insets) setInsets(...Android.insets().split(','));
const keepScreenOn = () => window.Android?.keepScreenOn(!video.paused && current?.kind === 'video');
for (const e of ['playing', 'pause', 'ended', 'emptied']) video.addEventListener(e, keepScreenOn);
// Keeps playback going with the screen off, and feeds the lock screen controls.
function report() { if (current && current.kind !== 'image' && video.readyState > 0) tell(); }
function tell() {
  if (current && current.kind !== 'image') {
    const t = tags[current.path];
    window.Android?.nowPlaying(titleOf(current), isPlaying(), video.currentTime, video.duration || 0, video.playbackRate, t?.album || '', coverOf(current) || '');
  }
}
for (const e of ['loadedmetadata', 'durationchange', 'playing', 'pause', 'seeked', 'ratechange']) video.addEventListener(e, report);
// The back button goes up a folder, then to All media; false sends the app to the background.
window.goBack = () => {
  if ($('menu').open) { $('menu').close(); return true; }
  if ($('stage').classList.contains('open')) { openPlayer(false); return true; }
  if (view === 'all') return false;
  if (view === 'albums' && openAlbum) { showAlbum(''); return true; }
  if (view === 'playlists' && openList) { openPlaylist(null); return true; }
  if (view === 'folders' && trail.length) openFolder(trail.slice(0, -1)); else show('all');
  return true;
};

// ---------- start ----------
let started = false; // everything the user has added is loaded
async function begin() {
  video.volume = Number(localStorage.getItem('volume') ?? 1);
  $('quality').value = localStorage.getItem('quality') || 'auto';
  showChoices();
  const { value, error } = await call('state');
  if (error) { show('all'); $('status').textContent = error.message; return; }
  started = true;
  sources = value.sources;
  playlists = value.playlists;
  ({ favourites, recent, hidden } = value);
  useSaved(value);
  signedInNow = value.signedIn;
  $('version').textContent = `You have Paata ${value.version}.`;
  $('host').replaceChildren(...value.hosts.map((h) => new Option(new URL(h).host, h)));
  show(sources.length ? 'all' : 'sources');
  playAsked();
  if (waiting.size) save([]);
  await tidyTags();
  refreshAll();
}
begin();

// ---------- slide down to reload ----------
let reloading = false;
/** Drops whatever is stuck and starts it again. Music that plays well goes on. */
async function reload() {
  if (reloading) return;
  reloading = true;
  drawPull(PULL, true);
  const shownFor = new Promise((r) => setTimeout(r, 600));
  const { value, error } = await Promise.race([call('state'), new Promise((r) => setTimeout(r, 8000, { error: true }))]);
  if (error) {
    if (window.Android?.restart) Android.restart(); else location.reload();
  } else if (!started) {
    await begin();
  } else {
    signedInNow = value.signedIn;
    useSaved(value);
    followRun++; tagRun++;
    following = readingTags = readingCovers = false;
    reading = 0;
    for (const id of Object.keys(progress)) delete progress[id];
    if (waiting.size) save([]);
    const stuck = current && (!$('message').hidden || (current.kind !== 'image' && isPlaying() && video.readyState < 3));
    if (stuck) play(current);
    await tidyTags();
    refreshAll();
    if (view === 'folders') openFolder(trail);
    else if (view === 'playlists') { fillPlaylist(); render(); }
    else if (view === 'sources' || view === 'settings') drawSources();
    else render();
    toast(sources.length ? 'Reloaded. Looking for new files…' : 'Reloaded');
  }
  await shownFor;
  reloading = false;
  drawPull(0);
}
$('refresh').onclick = reload;

const PULL = 64; // how far the sign must come down; the finger moves twice as far
let pull = null; // { x, y, by, on } while a finger may be sliding down
function drawPull(by, spin = false) {
  $('pull').hidden = !by;
  $('pull').classList.toggle('ready', by >= PULL);
  $('pull').classList.toggle('spin', spin);
  $('pull').style.transform = `translateY(${by}px) rotate(${spin ? 0 : by * 3}deg)`;
}
const endPull = () => { if (pull?.on && !reloading) drawPull(0); pull = null; };
$('shell').addEventListener('touchstart', (e) => {
  endPull();
  const list = $({ sources: 'sources-view', settings: 'settings-view' }[view] || 'scroll');
  if (e.touches.length > 1 || reloading || list.scrollTop > 0 || e.target.closest('input, textarea, select, #mini, #tabs')) return;
  pull = { x: e.touches[0].clientX, y: e.touches[0].clientY, by: 0, on: false };
}, { passive: true });
$('shell').addEventListener('touchmove', (e) => {
  if (!pull) return;
  const x = e.touches[0].clientX - pull.x, y = e.touches[0].clientY - pull.y;
  if (!pull.on && (!e.cancelable || y <= Math.abs(x))) { if (y || x) pull = null; return; } // scrolling, or sideways
  pull.on = true;
  e.preventDefault(); // otherwise the page takes over the gesture
  pull.by = Math.max(0, Math.min(PULL * 1.3, y / 2));
  drawPull(pull.by);
}, { passive: false });
$('shell').addEventListener('touchend', () => {
  const go = pull?.on && pull.by >= PULL;
  if (go) { pull = null; reload(); } else endPull();
});
$('shell').addEventListener('touchcancel', endPull);
