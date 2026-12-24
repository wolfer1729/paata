'use strict';
const $ = (id) => document.getElementById(id);
const video = $('video');

const call = async (name, params = {}) => {
  try {
    return await (await fetch(`api/${name}`, { method: 'POST', body: new URLSearchParams(params) })).json();
  } catch {
    return { error: { code: 'APP', message: 'The player stopped responding. Close the app and open it again.' } };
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
const mediaUrl = (path) => `media?path=${encodeURIComponent(path)}`;

let view = 'all';
let sources = [];      // [{ id, name }]
let library = {};      // source id -> its files, kept between visits
const progress = {};   // source id -> { busy, error }
let signedInNow = false;
let playlists = [];    // [{ name, files }]
let openList = null;   // the playlist being shown
let trail = [];        // open folders, outermost first: [{ label, path }]
let entries = [];      // files in the open folder
let shown = [];        // after search and sort
let loadId = 0;        // ignores replies for folders already left
try { library = JSON.parse(localStorage.getItem('library')) || {}; } catch {}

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
}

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
  $('media-view').hidden = name === 'sources';
  $('sources-view').hidden = name !== 'sources';
  $('crumbs').hidden = name !== 'folders' && name !== 'playlists';
  $('filter').value = '';
  if (name === 'sources') drawSources();
  else if (name === 'folders') openFolder([]);
  else if (name === 'playlists') openPlaylist(null);
  else render();
}
$('tabs').onclick = (e) => { if (e.target.dataset.view) show(e.target.dataset.view); };

// ---------- sources ----------
const root = (id) => `share:${id}:/`;
const saveSources = () => call('sources', { list: JSON.stringify(sources) });
const saveLibrary = () => { try { localStorage.setItem('library', JSON.stringify(library)); } catch {} }; // too big: rebuilt next time

$('add-form').onsubmit = async (e) => {
  e.preventDefault();
  const added = [], bad = [];
  for (const link of $('links').value.split(/\s+/).filter((w) => /[/=]/.test(w))) {
    const { value: id } = await call('id', { link });
    if (!id || id === 'null') bad.push(link);
    else if (!sources.some((x) => x.id === id)) { const x = { id, name: 'New folder' }; sources.push(x); added.push(x); }
  }
  $('add-error').textContent = bad.length ? `Not a TeraBox share link: ${bad.join(', ')}`
    : added.length ? '' : 'Paste a link that is not in the list yet.';
  $('links').value = bad.join('\n');
  if (!added.length) return;
  await saveSources();
  drawSources();
  for (const x of added) await scan(x);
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
    if (!sources.includes(source)) return; // removed meanwhile
    if (error) { state.error = error; break; }
    if (at === root(id) && value.length) {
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
async function refreshAll() { for (const x of [...sources]) await scan(x); }
$('refresh').onclick = refreshAll;

function drawSources() {
  $('no-sources').hidden = sources.length > 0;
  $('refresh').hidden = !sources.length;
  $('sources').replaceChildren(...sources.map((x) => {
    const li = document.createElement('li');
    const text = document.createElement('div');
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = x.name;
    const meta = document.createElement('span');
    const { busy, error } = progress[x.id] || {};
    const count = (library[x.id] || []).filter((f) => f.kind).length;
    meta.className = error ? 'error' : 'meta';
    meta.textContent = error ? error.message : `${busy ? 'Looking for media… ' : ''}${count} media file${count === 1 ? '' : 's'}`;
    text.append(name, meta);
    li.append(text);
    if (error?.code === 'VERIFY') li.append(button('Open on TeraBox', () => call('verify', { id: x.id })));
    else if (error && error.code !== 'GONE') li.append(button('Try again', () => scan(x)));
    li.append(button('Remove', () => {
      sources = sources.filter((o) => o !== x);
      delete library[x.id];
      delete progress[x.id];
      saveSources();
      saveLibrary();
      drawSources();
    }));
    return li;
  }));
  $('account').textContent = signedInNow ? 'Signed in. Shared files play as this account.'
    : 'TeraBox may only play files for signed-in visitors. Being signed in to the TeraBox app does not count: sign in here too, with your TeraBox email or phone number and password. Google sign-in usually does not work inside apps.';
  $('signed-out').hidden = signedInNow;
  $('logout').hidden = !signedInNow;
}
function button(label, run) {
  const b = document.createElement('button');
  b.textContent = label;
  b.onclick = run;
  return b;
}

// ---------- optional sign-in ----------
async function signIn() {
  $('signin-error').textContent = '';
  const { error } = await call('login', { host: $('host').value });
  if (error) loginEnded(error.message);
}
$('signin-go').onclick = signIn;
// The app calls these two when TeraBox's page closes.
function loginEnded(message) { $('signin-error').textContent = message; if (message) show('sources'); }
function signedIn() {
  signedInNow = true;
  drawSources();
  if (current && !$('message').hidden) play(current);
  refreshAll();
}
$('logout').onclick = async () => { await call('logout'); signedInNow = false; drawSources(); };

// ---------- folders ----------
async function openFolder(to) {
  const id = ++loadId;
  trail = to;
  entries = [];
  $('filter').value = '';
  drawCrumbs();
  if (!trail.length) {
    entries = sources.map((x) => ({ name: x.name, path: root(x.id), isDir: true, kind: 'folder' }));
    if (signedInNow) entries.push({ name: 'My TeraBox', path: '/', isDir: true, kind: 'folder' });
    return render();
  }
  render();
  $('status').textContent = 'Loading…';
  const { value, error } = await call('list', { dir: trail.at(-1).path });
  if (id !== loadId) return;
  if (error) { $('status').textContent = error.message; return; }
  entries = value.map((f) => ({ ...f, kind: kindOf(f) }));
  render();
}
function drawCrumbs() {
  $('crumbs').replaceChildren(...[{ label: 'Sources' }, ...trail].flatMap((t, i) => {
    const b = button(t.label, () => openFolder(trail.slice(0, i)));
    if (!i) return [b];
    const sep = document.createElement('span');
    sep.textContent = '/';
    return [sep, b];
  }));
}

// ---------- menu ----------
/** Shows choices: [[label, run], ...]. Every choice closes the menu first. */
function menu(title, items) {
  $('menu-title').textContent = title;
  $('menu-name').hidden = true;
  $('menu-items').replaceChildren(...items.map(([label, run]) => {
    const b = button(label, () => { $('menu').close(); run(); });
    b.type = 'button';
    return b;
  }));
  $('menu-form').onsubmit = (e) => e.preventDefault();
  if (!$('menu').open) $('menu').showModal();
}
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
  if (view === 'playlists') openPlaylist(openList);
  if (error) $('status').textContent = `Could not save the playlist. ${error.message}`;
}
function openPlaylist(list) {
  openList = list;
  $('filter').value = '';
  const home = button('Playlists', () => openPlaylist(null));
  const sep = document.createElement('span');
  sep.textContent = '/';
  $('crumbs').replaceChildren(home, ...(list ? [sep, button(list.name, () => {})] : []));
  if (list) {
    // Prefer the latest details, but keep files whose source was removed.
    const latest = new Map(sources.flatMap((x) => library[x.id] || []).map((f) => [f.path, f]));
    entries = list.files.map((f) => latest.get(f.path) || f);
  } else {
    entries = playlists.map((p) => ({ name: p.name, path: '', isDir: true, kind: 'list', list: p }));
  }
  render();
}
function newPlaylist(files = []) {
  askName('New playlist', '', (name) => {
    playlists.push({ name, files: [] });
    addTo(playlists.at(-1), files);
  });
}
function addTo(list, files) {
  const have = new Set(list.files.map((f) => f.path));
  list.files.push(...files.filter((f) => !have.has(f.path)));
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
  const items = [['Play next', () => playNext(f)], ['Add to playlist…', () => choosePlaylist([f])]];
  if (view === 'playlists' && openList) {
    const list = openList, i = list.files.findIndex((x) => x.path === f.path);
    const move = (to) => { list.files.splice(to, 0, ...list.files.splice(i, 1)); savePlaylists(); };
    if (i > 0) items.push(['Move up', () => move(i - 1)]);
    if (i < list.files.length - 1) items.push(['Move down', () => move(i + 1)]);
    items.push(['Remove from this playlist', () => { list.files.splice(i, 1); savePlaylists(); }]);
  }
  menu(f.name, items);
}
$('new-list').onclick = () => newPlaylist();
$('add-all').onclick = () => choosePlaylist(shown.filter(isPlayable));
$('rename-list').onclick = () => {
  const list = openList;
  askName('Rename playlist', list.name, (name) => { list.name = name; savePlaylists(); });
};
$('delete-list').onclick = () => {
  const list = openList;
  menu(`Delete "${list.name}"?`, [['Delete playlist', () => {
    playlists = playlists.filter((p) => p !== list);
    openList = null;
    savePlaylists();
  }]]);
};

// ---------- media list ----------
function render() {
  const term = $('filter').value.trim().toLowerCase();
  const order = {
    name: (a, b) => byName(a.name, b.name),
    newest: (a, b) => b.modified - a.modified,
    largest: (a, b) => b.size - a.size,
  }[$('sort').value];
  const files = view === 'all' ? sources.flatMap((x) => library[x.id] || []) : entries;
  shown = files.filter((f) => f.kind && f.name.toLowerCase().includes(term))
    .sort((a, b) => (view === 'playlists' ? 0 : Boolean(b.isDir) - Boolean(a.isDir) || order(a, b)));
  $('files').replaceChildren(...shown.map(row));
  const media = shown.filter((f) => !f.isDir).length;
  $('play-all').disabled = !shown.some(isPlayable);
  $('add-all').hidden = view === 'playlists' || !shown.some(isPlayable);
  $('sort').hidden = view === 'playlists'; // these keep the order you give them
  $('new-list').hidden = view !== 'playlists' || Boolean(openList);
  $('rename-list').hidden = $('delete-list').hidden = view !== 'playlists' || !openList;
  $('status').textContent = shown.length && !media ? ''
    : shown.length ? `${media} media file${media === 1 ? '' : 's'}`
    : term ? 'Nothing matches that search.'
      : view === 'playlists' ? (openList ? 'Empty. Use the ⋮ button beside any song or video to add it here.' : 'No playlists yet.')
      : !sources.length ? 'Add a TeraBox folder link in Sources to begin.'
      : view === 'all' && sources.some((x) => progress[x.id]?.busy) ? 'Looking for media…' : 'No media here.';
}
function row(f) {
  const li = document.createElement('li');
  const b = document.createElement('button');
  b.className = 'file';
  b.dataset.path = f.path;
  b.classList.toggle('current', f.path === current?.path);
  const thumb = document.createElement('span');
  thumb.className = 'thumb';
  thumb.textContent = f.kind;
  if (f.thumb && !f.isDir) {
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
  name.textContent = f.name;
  const meta = document.createElement('span');
  meta.className = 'meta';
  meta.textContent = f.list ? `${f.list.files.length} file${f.list.files.length === 1 ? '' : 's'}` : f.isDir ? 'Folder' : [f.duration && clock(f.duration), bytes(f.size), view === 'all' && sources.length > 1 && sources.find((x) => x.id === f.source)?.name].filter(Boolean).join(' · ');
  text.append(name, meta);
  b.append(thumb, text);
  b.onclick = () => (f.list ? openPlaylist(f.list) : f.isDir ? openFolder([...trail, { label: f.name, path: f.path }]) : playFrom(f));
  li.append(b);
  if (isPlayable(f)) {
    const more = button('⋮', () => fileMenu(f));
    more.className = 'more';
    more.setAttribute('aria-label', `Options for ${f.name}`);
    li.append(more);
  }
  return li;
}
$('filter').addEventListener('input', render);
$('sort').addEventListener('change', render);
$('play-all').addEventListener('click', () => {
  const list = shown.filter(isPlayable);
  playFrom(shuffle ? list[Math.floor(Math.random() * list.length)] : list[0]);
});

// ---------- queue ----------
const isSubtitle = (f) => ['srt', 'vtt'].includes(extOf(f.name));
const isPlayable = (f) => f.kind === 'video' || f.kind === 'audio';

function playFrom(f) {
  queue = shown.filter(f.kind === 'image' ? (x) => x.kind === 'image' : isPlayable);
  upNext = [];
  siblings = f.source ? (library[f.source] || []).filter((x) => x.folder === f.folder) : entries;
  history = [];
  play(f);
}
function step(delta, automatic = false) {
  if (!current) return;
  if (automatic && repeat === 'one') { video.currentTime = 0; video.play(); return; }
  if (delta < 0 && shuffle && history.length) return play(history.pop(), false);
  let target;
  if (delta > 0 && upNext.length) return play(upNext.shift());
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
  if (target) play(target);
}

// ---------- playback ----------
function release() {
  hls?.destroy();
  hls = null;
  video.pause();
  video.removeAttribute('src');
  video.load();
}
function play(f, addToHistory = true) {
  rememberPosition();
  if (current && current !== f && addToHistory) history.push(current);
  current = f;
  $('shell').classList.remove('empty');
  playId++;
  release();
  clearSubtitles();
  say('');
  $('now').textContent = f.name;
  document.title = `${f.name} – Paata`;
  for (const b of $('files').querySelectorAll('.file')) b.classList.toggle('current', b.dataset.path === f.path);
  $('image').hidden = f.kind !== 'image';
  $('image').removeAttribute('src');
  $('placeholder').hidden = f.kind === 'video' || f.kind === 'image';
  $('placeholder').textContent = f.name;
  if (f.kind === 'image') window.Android?.stopped();
  if (f.kind === 'image') { $('image').alt = f.name; $('image').src = mediaUrl(f.path); return; }
  if (f.kind === 'video') loadSubtitles(f);
  start(positions[f.path] || 0);
}
function start(at) {
  const q = $('quality').value;
  const streams = ['1080', '720', '480', '360'];
  if (current.kind === 'audio' || current.path.startsWith('share:')) attempts = ['original'];
  else if (q === 'original') attempts = ['original'];
  // Auto prefers TeraBox's converted stream: it plays formats Chromium cannot decode.
  else if (q === 'auto') attempts = ['720', '480', '360', 'original'];
  else attempts = [...streams.slice(streams.indexOf(q)), 'original'];
  tryNext(at);
}
/** Nothing worked, so find out why and offer the way on. */
async function explain(id) {
  const item = current;
  say('Could not play this file. Checking why…');
  const { error } = await call('check', { path: item.path });
  if (id !== playId) return;
  if (!error) say(`${item.name} is available, but this phone cannot play its format, or the connection failed.`, 'Try again', () => play(item));
  else if (error.code === 'LOGIN') say(error.message, 'Sign in', signIn);
  else if (error.code === 'VERIFY' && item.source) say(error.message, 'Open on TeraBox', () => call('verify', { id: item.source }));
  else say(error.message, 'Try again', () => play(item));
}
function tryNext(at) {
  const source = attempts.shift();
  const id = playId;
  release();
  if (!source) return explain(id);
  let failed = false;
  const fail = () => {
    if (failed || id !== playId) return;
    failed = true;
    tryNext(video.currentTime || at);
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
  video.play().catch(() => {}); // failures arrive through the error events
}
$('image').addEventListener('error', () => { if (current?.kind === 'image') explain(playId); });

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
const toggle = () => {
  if (!current || current.kind === 'image') return;
  if (video.paused) video.play().catch(() => {}); else video.pause();
};
const toggleFull = () => (document.fullscreenElement ? document.exitFullscreen() : $('stage').requestFullscreen());
const setVolume = (v) => { video.volume = Math.min(1, Math.max(0, v)); video.muted = false; };
const nudge = (s) => { if (video.duration) video.currentTime = Math.min(video.duration, Math.max(0, video.currentTime + s)); };

$('play').onclick = toggle;
video.onclick = () => {
  // In full screen the first tap brings the controls back.
  if (document.fullscreenElement && wasIdle) return;
  toggle();
};
$('back').onclick = () => nudge(-10);
$('ahead').onclick = () => nudge(10);
$('prev').onclick = () => step(-1);
$('next').onclick = () => step(1);
$('full').onclick = toggleFull;
$('subs').onclick = () => showSubtitles($('subs').getAttribute('aria-pressed') !== 'true');
$('shuffle').onclick = () => { shuffle = !shuffle; history = []; $('shuffle').setAttribute('aria-pressed', shuffle); };
$('repeat').onclick = () => {
  repeat = { off: 'all', all: 'one', one: 'off' }[repeat];
  $('repeat').textContent = `Repeat: ${repeat}`;
};
$('speed').onchange = () => { video.defaultPlaybackRate = video.playbackRate = Number($('speed').value); };
$('quality').onchange = () => {
  localStorage.setItem('quality', $('quality').value);
  if (current?.kind === 'video') { playId++; say(''); start(video.currentTime); }
};
$('seek').oninput = () => { if (video.duration) video.currentTime = ($('seek').value / 1000) * video.duration; };

const syncPlay = () => {
  $('play').textContent = video.paused ? '▶\ufe0e' : '⏸\ufe0e';
  $('play').setAttribute('aria-label', video.paused ? 'Play' : 'Pause');
};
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
  $('seek').value = video.duration ? (video.currentTime / video.duration) * 1000 : 0;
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

// ---------- Android ----------
const keepScreenOn = () => window.Android?.keepScreenOn(!video.paused && current?.kind === 'video');
for (const e of ['playing', 'pause', 'ended', 'emptied']) video.addEventListener(e, keepScreenOn);
// Keeps playback going with the screen off, and feeds the lock screen controls.
function report() {
  if (current && current.kind !== 'image' && video.readyState > 0) {
    window.Android?.nowPlaying(current.name, !video.paused, video.currentTime, video.duration || 0, video.playbackRate);
  }
}
for (const e of ['loadedmetadata', 'durationchange', 'playing', 'pause', 'seeked', 'ratechange']) video.addEventListener(e, report);
// The back button goes up a folder, then to All media; false sends the app to the background.
window.goBack = () => {
  if ($('menu').open) { $('menu').close(); return true; }
  if (view === 'all') return false;
  if (view === 'playlists' && openList) { openPlaylist(null); return true; }
  if (view === 'folders' && trail.length) openFolder(trail.slice(0, -1)); else show('all');
  return true;
};

// ---------- start ----------
(async () => {
  video.volume = Number(localStorage.getItem('volume') ?? 1);
  $('quality').value = localStorage.getItem('quality') || 'auto';
  const { value, error } = await call('state');
  if (error) return say(error.message);
  sources = value.sources;
  playlists = value.playlists;
  signedInNow = value.signedIn;
  $('host').replaceChildren(...value.hosts.map((h) => new Option(new URL(h).host, h)));
  show(sources.length ? 'all' : 'sources');
  refreshAll();
})();
