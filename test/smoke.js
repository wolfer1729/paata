'use strict';
// End-to-end check: the app's real screen and Java server against a fake TeraBox.
// Only the thin Android layer (MainActivity, LoginActivity) is not covered. See README.
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { app, BrowserWindow } = require('electron');

const MEDIA = process.env.TEST_MEDIA || path.join(__dirname, 'media');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'tbx-test-')));
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const f = (p, extra) => ({ path: p, server_filename: path.posix.basename(p), isdir: 0, size: 5e6, server_mtime: 1, ...extra });
const TREE = {
  '/': [f('/Shows', { isdir: 1 }), f('/notes.pdf')],
  '/Shows': [f('/Shows/Ep 10.mp4'), f('/Shows/Ep 2 & #1.mp4'), f('/Shows/Ep 2 & #1.srt'), f('/Shows/song.mp3'), f('/Shows/pic.png'), f('/Shows/broken.mp4')],
};
const SHARES = {
  songsAAAA: { '': [f('/Album', { isdir: 1 })], '/Album': [f('/Album/one.mp3'), f('/Album/CD2', { isdir: 1 })], '/Album/CD2': [f('/Album/CD2/two.mp3')] },
  filmsBBBB: { '': [f('/Film.mp4'), f('/Film.srt'), f('/readme.txt')] },
  lockedCCC: null,
};
const SRT = '1\n00:00:00,000 --> 00:00:09,000\nHello subtitle\n';
const seen = { ranges: 0, segments: 0, expired: 0, release: '1.9.0' };

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let body = '';
  req.on('data', (d) => { body += d; }).on('end', () => {
    const form = new URLSearchParams(body);
    const json = (o) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    if (url.pathname === '/login') {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<script>setTimeout(()=>{document.cookie="ndus=ok; path=/; max-age=999";location="/main"},300)</script>');
    }
    if (url.pathname === '/main') return res.end('home');
    if (url.pathname === '/releases/latest') { res.writeHead(302, { Location: `/releases/tag/v${seen.release}` }); return res.end(); }
    if (url.pathname === '/releases/download/v1.11.0/Paata.apk') return res.end('new app');
    if (url.pathname.startsWith('/releases/')) { res.statusCode = 404; return res.end('Not Found'); }
    const dlink = (p) => `http://${req.headers.host}/dl?p=${encodeURIComponent(p)}&n=${Math.random()}`;
    const signedIn = /ndus=ok/.test(req.headers.cookie || '');
    if (url.pathname === '/share/list') {
      const q = url.searchParams, share = SHARES[q.get('shorturl')];
      if (share === undefined) return json({ errno: 140 });
      if (!share) return json({ errno: -9 });
      const all = share[q.get('root') ? '' : q.get('dir')];
      if (!all) return json({ errno: 2 });
      // Two per page, to prove paging works. Films only get links for signed-in visitors.
      const at = (q.get('page') - 1) * 2;
      return json({ errno: 0, list: all.slice(at, at + 2).map((x) => (x.isdir || (!signedIn && q.get('shorturl') === 'filmsBBBB') ? x : { ...x, dlink: dlink(x.path) })) });
    }
    if (url.pathname === '/dl' && !signedIn) { /* links work by themselves */ } else
    if (!/ndus=ok/.test(req.headers.cookie || '')) return json({ errno: -6 });
    if (url.pathname === '/api/list') {
      const list = TREE[url.searchParams.get('dir')];
      return json(list ? { errno: 0, list } : { errno: -9 });
    }
    if (url.pathname === '/api/filemetas') {
      seen.metas = (seen.metas || 0) + 1;
      return json({ errno: 0, info: JSON.parse(form.get('target')).map((p) => ({ path: p, fs_id: 1, dlink: dlink(p) })) });
    }
    if (url.pathname === '/api/streaming') {
      // Only Ep 2 has a converted stream, and only at 480p.
      if (!url.searchParams.get('path').includes('Ep 2') || url.searchParams.get('type') !== 'M3U8_AUTO_480') return json({ errno: 31341 });
      return res.end(fs.readFileSync(path.join(MEDIA, 'hls.m3u8'), 'utf8').replace(/^(?=[^#\s])/gm, '/seg/'));
    }
    if (url.pathname.startsWith('/seg/')) { seen.segments++; return res.end(fs.readFileSync(path.join(MEDIA, path.basename(url.pathname)))); }
    if (url.pathname === '/dl') {
      const p = url.searchParams.get('p');
      if (p.endsWith('.srt')) return res.end(SRT);
      if (p.includes('one.mp3') && !seen.expired) { seen.expired++; res.statusCode = 403; return res.end(); }
      if (p.includes('broken')) { res.setHeader('Content-Type', 'application/json'); res.statusCode = 403; return res.end('{"error_code":31326}'); }
      const data = fs.readFileSync(path.join(MEDIA, /one\.mp3|two\.mp3|tagged/.test(p) ? path.basename(p) : p.endsWith('.mp3') ? 'clip.mp3' : p.endsWith('.png') ? 'pic.png' : 'clip.mp4'));
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', 'attachment');
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
      if (!m) { res.setHeader('Content-Length', data.length); return res.end(data); }
      seen.ranges++;
      const end = Math.min(m[2] ? Number(m[2]) : Infinity, data.length - 1);
      seen.bytes += end - m[1] + 1;
      res.writeHead(206, { 'Content-Range': `bytes ${m[1]}-${end}/${data.length}`, 'Content-Length': end - m[1] + 1 });
      return res.end(data.subarray(Number(m[1]), end + 1));
    }
    res.statusCode = 404; res.end();
  });
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function run(url) {
  await app.whenReady();
  const win = new BrowserWindow({ width: 360, height: 792, useContentSize: true, show: false, webPreferences: { offscreen: true, backgroundThrottling: false } }); // works with the screen locked
  win.webContents.setAudioMuted(true);
  await win.loadURL(url);
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const until = async (label, code, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await js(code).catch(() => false)) return console.log('ok  ', label);
    throw new Error(`Timed out: ${label}\n${await js('document.body.innerText')}`);
  };
  const click = (name) => js(`[...document.querySelectorAll('#files .file')].find(b=>b.querySelector('.name').textContent===${JSON.stringify(name)}).click()`);
  const shot = async (name) => { // optional, and never a reason to fail
    if (!process.env.TEST_SHOTS) return;
    await wait(500);
    try {
      fs.writeFileSync(path.join(process.env.TEST_SHOTS, `${name}.png`), (await win.webContents.capturePage()).toPNG());
    } catch (e) { console.log('no screenshot:', e.message); }
  };

  const names = `[...document.querySelectorAll('#files .name')].map((n) => n.textContent).join('|')`;
  const tab = (name) => js(`document.querySelector('[data-view=${name}]').click()`);
  const more = (name) => js(`document.querySelector('[aria-label="Options for ${name}"]').click()`);
  const pick = (label) => js(`[...document.querySelectorAll('#menu-items button')].find((b) => b.textContent === '${label}').click()`);
  /** Nothing may stick out of the screen or be cut off inside a button. */
  const fits = async (label) => {
    for (const [w, text] of [[360, 100], [320, 100], [360, 130], [792, 100]]) {
      win.setContentSize(w, w > 700 ? 360 : 700);
      await js(`document.documentElement.style.fontSize = '${text}%'; 0`);
      for (let i = 0; i < 50 && await js('innerWidth') !== w; i++) await wait(100);
      await wait(350);
      if (w > 700) await shot(`wide-${label}`);
      const bad = await js(`[...document.querySelectorAll('body *')].filter((e) => {
        const r = e.getBoundingClientRect();
        if (e.closest('svg') || !r.width || !e.checkVisibility({ visibilityProperty: true })) return false;
        return r.left < -1 || r.right > innerWidth + 1 || (e.closest('#controls, #tabs, #mini') && r.bottom > innerHeight + 1) || (e.matches('button, nav, #scroll, #sources-view, #settings-view, #controls, #menu') && e.scrollWidth > e.clientWidth + 1);
      }).map((e) => (e.id || e.className || e.tagName) + ':' + e.textContent.trim().slice(0, 30))`);
      assert.equal(await js('innerWidth'), w);
      assert.deepEqual(bad, [], `${label} does not fit ${w}px at ${text}% text`);
    }
    await js(`document.documentElement.style.fontSize = ''; 0`);
    win.setContentSize(360, 792);
    console.log('ok  ', label, 'fits small screens and large text');
  };

  const quiet = async () => { await until('page loaded', `document.readyState === 'complete' && typeof askLanguage === 'function'`); await js(`window.Android = { inFront: () => false, keepScreenOn() {}, nowPlaying() {}, stopped() {} }; 0`); };
  await js(`window.calls = []; window.Android = { inFront: () => Boolean(window.front), keepScreenOn() {}, nowPlaying: (...a) => calls.push(a), stopped: () => calls.push('stopped') }; 0`);

  await until('opens on Sources, no sign-in needed', `!document.getElementById('sources-view').hidden && document.getElementById('host').options.length > 1`);
  await js(`document.getElementById('links').value = 'https://www.1024terabox.com/s/1songsAAAA https://terabox.app/wap/share/filelist?surl=filmsBBBB hello/world'; document.querySelector('#add-form button').click()`);
  await until('adds two links, refuses a wrong one', `sources.length === 2 && document.getElementById('add-error').textContent.includes('hello/world') && !Object.values(progress).some((p) => p.busy) && sources[0].name === 'Album'`);
  await js(`document.getElementById('links').value = 'https://x.com/s/1lockedCCC https://x.com/s/1goneDDDDD'; document.querySelector('#add-form button').click()`);
  await until('explains password and dead links', `/needs a password.*Open on TeraBox.*expired/s.test(document.getElementById('sources').innerText)`);
  await shot('sources');
  await fits('Sources');
  await js(`document.getElementById('settings-go').click()`);
  const update = () => js(`document.getElementById('update-go').click()`);
  const says = (text) => `document.getElementById('update-info').textContent.includes('${text}') && !document.getElementById('update-go').disabled`;
  await update(); await until('says when there is no update', says('newest version'));
  seen.release = '1.12.0';
  await update(); await until('finds an update', says('1.12.0 is available'));
  await shot('settings'); await fits('Settings');
  await update(); await until('explains a failed download', says('could not be downloaded'));
  seen.release = '1.11.0';
  await js(`latest = null; 0`);
  await update(); await until('finds another update', says('1.11.0 is available'));
  await update(); await until('downloads it and hands it to Android', says('Tap Update'));
  await until('back leaves Settings', `goBack() && view === 'all'`);
  await tab('all');
  await until('shows all media from every link and subfolder', `${names} === 'Film.mp4|one.mp3|two.mp3'`);

  await js(`window.was = library.songsAAAA[0].name; library.songsAAAA[0].name = 'A_very_long_name_without_any_spaces_that_goes_on_and_on_and_on_'.repeat(3) + '.mp3'; render()`);
  await fits('All media');
  await js(`library.songsAAAA[0].name = was; render(); document.querySelector('[data-type=video]').click()`);
  await until('shows only videos', `${names} === 'Film.mp4'`);
  await js(`document.querySelector('[data-type=""]').click()`);
  await until('reads song details', `!reading && Object.keys(tags).length === 2 && !readingTags`);
  await tab('albums');
  await until('groups songs by movie, ignoring site names and soundtrack endings', `${names} === 'Road Movie' && document.querySelector('#files .meta').textContent === '2 songs'`);
  await until('shows the album cover', `document.querySelector('#files .thumb img')?.naturalWidth > 0 && !document.querySelector('#files .thumb svg')`);
  await shot('albums'); await fits('Albums');
  const by = (name) => js(`document.querySelector('[data-by=${name}]').click()`);
  await by('artist');
  await until('groups songs without a singer', `${names} === 'Unknown artist'`);
  await js(`window.was = tags; tags = structuredClone(tags); const [a, b] = Object.values(tags); a.artist = 'Asha, Balu'; b.artist = 'Balu feat. Chitra'; render()`);
  await until('lists a duet under both singers', `${names} === 'Asha|Balu|Chitra' && [...document.querySelectorAll('#files .meta')].map((m) => m.textContent).join() === '1 song,2 songs,1 song'`);
  await shot('artists'); await fits('Artists');
  await js(`tags = was; 0`);
  await by('language');
  await until('groups songs of unknown language', `${names} === 'Language not known'`);
  await click('Language not known');
  await js(`document.getElementById('more').click()`); await fits('Languages');
  await js(`[...document.querySelectorAll('#menu-items button')].find((b) => b.textContent === 'Set language of all…').click()`);
  await js(`[...document.querySelectorAll('#menu-items button')].find((b) => b.textContent === 'Telugu').click()`);
  await js(`showAlbum('')`);
  await until('remembers a chosen language', `${names} === 'Telugu' && Object.keys(JSON.parse(localStorage.langs)).length === 2`);
  assert.deepEqual(await js(`[languageIn('పాట', ''), languageIn('Best Hindi hits', ''), languageIn('x', 'tam'), languageIn('Song', 'eng')]`), ['Telugu', 'Hindi', 'Tamil', '']);
  await by('album');
  await click('Road Movie');
  await until('album lists songs in track order', `${names} === 'two.mp3|one.mp3' && document.getElementById('title').textContent === 'Road Movie'`);
  await shot('album'); await fits('Album');
  await until('back returns to the albums', `goBack() && ${names} === 'Road Movie'`);
  await tab('all');
  await click('one.mp3');
  await until('plays a shared file, renewing an expired link', `video.currentTime > 0.5`);
  assert.equal(seen.expired, 1);
  await until('reports play to the lock screen', `calls.at(-1)?.[0] === 'one.mp3' && calls.at(-1)[1] === true && calls.at(-1)[5] === 'Road Movie' && calls.at(-1)[6].length === 40`);
  await js(`window.ask = () => document.getElementById('menu').open && document.getElementById('menu-title').textContent; 0`);
  await wait(300);
  assert.equal(await js(`ask()`), false, 'known language, or app not on screen: no question');
  await js(`window.savedLangs = localStorage.langs; langs = {}; updateAlbumInfo(); front = true; askLanguage()`);
  await until('asks the language of a playing song when the app is on screen', `ask() === 'Language of one.mp3' && !video.paused`);
  assert.equal(await js(`document.querySelector('#menu-items button').textContent`), 'Telugu', 'last choice comes first');
  await shot('ask'); await fits('Language question');
  await js(`document.getElementById('menu').close(); askLanguage()`); await wait(300);
  assert.equal(await js(`ask()`), false, 'asks once each time a song is played');
  await js(`play(current)`);
  await until('asks again the next time it is played', `ask() === 'Language of one.mp3'`);
  await js(`[...document.querySelectorAll('#menu-items button')].find((b) => b.textContent === 'Tamil').click(); 0`);
  await js(`play(library.songsAAAA.find((f) => f.name === 'two.mp3'))`);
  await until('plays another song of that album', `current.name === 'two.mp3' && video.currentTime > 0.5`);
  assert.equal(await js(`ask()`), false, 'the album has a language now');
  assert.equal(await js(`languageOf(current)`), 'Tamil');
  await js(`front = false; play(library.songsAAAA.find((f) => f.name === 'one.mp3'))`);
  await until('goes back to the first song', `current.name === 'one.mp3' && video.currentTime > 0.5`);
  await shot('all');
  await js(`document.getElementById('mini-open').click()`);
  await until('small player opens the full one', `document.getElementById('stage').classList.contains('open')`);
  await shot('player-audio');
  await fits('Player');
  await js(`video.currentTime = 40`);
  await until('seeks', `video.currentTime > 40.3 && !video.seeking`);
  assert.ok(seen.ranges > 0, 'range requests reach TeraBox');
  await js(`video.pause()`);
  await until('reports pause to the lock screen', `calls.at(-1)[1] === false && calls.at(-1)[3] > 50`);
  await js(`video.play(); video.currentTime = video.duration - 0.5`);
  await until('moves on to the next file', `current.name === 'two.mp3' && video.currentTime > 0.3`);
  await js(`video.currentTime = 25`);
  await until('at 25s', `video.currentTime > 25.2`);

  await click('Film.mp4');
  await until('offers sign-in when TeraBox gives visitors no link', `document.getElementById('message-action').textContent === 'Sign in' && !document.getElementById('message-action').hidden`);
  await js(`document.getElementById('message-action').click()`);
  await wait(500);
  await js(`signedIn()`); // MainActivity does this after a successful sign-in
  await until('plays it after sign-in', `current.name === 'Film.mp4' && video.currentTime > 0.5 && video.videoWidth > 0`);
  await until('shows matching subtitle', `video.textTracks[0]?.mode === 'showing' && video.textTracks[0].activeCues?.[0]?.text === 'Hello subtitle'`);
  await shot('playing');
  await fits('Video player');
  await until('back closes the player', `goBack() && !document.getElementById('stage').classList.contains('open')`);

  win.webContents.reload();
  await quiet();
  await until('remembers sources and library', `sources.length === 4 && ${names} === 'Film.mp4|one.mp3|two.mp3'`);
  await click('two.mp3');
  await until('resumes where it stopped', `video.currentTime > 24`);
  await tab('folders');
  await until('folders start at the sources', `${names}.includes('My TeraBox') && ${names}.includes('Album')`);
  await click('Album'); await until('opens a source', `${names} === 'Album'`);
  await click('Album'); await until('opens a subfolder', `${names} === 'CD2|one.mp3'`);
  await until('back button goes up, then to All media', `goBack() && trail.length === 1 && goBack() && goBack() && view === 'all' && goBack() === false`);

  await tab('folders');
  await click('My TeraBox'); await until('lists own files', `${names} === 'Shows'`);
  const read = async (list, covers = 1) => {
    await js(`call('tags', { list: ${JSON.stringify(JSON.stringify(list))}, covers: ${covers} })`);
    for (const done = []; ; await wait(50)) {
      const { value } = await js(`call('tagged')`);
      done.push(...value.done);
      if (!value.left) return done;
    }
  };
  const songs = ['mp3', 'flac', 'm4a'].map((ext) => ({ path: `/${ext}/tagged.${ext}`, size: fs.statSync(path.join(MEDIA, 'tagged.' + ext)).size }));
  for (const t of await read(songs)) {
    assert.deepEqual([t.title, t.album, t.artist, parseInt(t.track, 10)], ['పాట Song', 'Movie', 'Singer', 7], t.path);
    assert.match(t.cover, /^[0-9a-f]{40}$/, `${t.path} cover`);
  }
  seen.metas = 0;
  const many = await read(Array.from({ length: 120 }, (_, i) => ({ ...songs[0], path: `/mp3/${i}/../tagged.mp3` })).concat(songs));
  assert.equal(many.length, 123);
  assert.ok(many.every((t) => t.title === 'పాట Song' && t.cover.length === 40), 'every song read');
  assert.ok(seen.metas <= 4, `links are asked for in batches, not ${seen.metas} times`);
  seen.bytes = 0;
  for (const t of await read(songs, 0)) assert.deepEqual([t.title, t.album, t.cover, t.pic > 1000], ['పాట Song', 'Movie', '', true], t.path);
  assert.ok(seen.bytes <= 60000, `names need little data, not ${seen.bytes} bytes`);
  console.log('ok   reads details and covers from MP3, FLAC and M4A');
  await click('Shows'); await until('natural order', `${names} === 'broken.mp4|Ep 2 & #1.mp4|Ep 10.mp4|pic.png|song.mp3'`);
  await until('offers upload in an own folder', `!document.getElementById('upload').hidden`);
  await shot('upload'); await fits('Own folder');
  assert.deepEqual(await js(`call('upload', { dir: '/Shows' })`), { value: true });
  TREE['/Shows'].push(f('/Shows/new.mp3'));
  await js(`uploadTo = '/Shows'; uploadEnded()`);
  await until('shows new files after an upload', `${names}.includes('new.mp3')`);
  TREE['/Shows'].pop();
  await js(`openFolder(trail)`);
  await until('folder is up to date', `${names}.includes('song.mp3') && !${names}.includes('new.mp3')`);
  await js(`document.getElementById('add-folder').click()`);
  await until('shows an own folder in All media', `view === 'all' && sources.at(-1).name === 'Shows' && ${names} === 'broken.mp4|Ep 2 & #1.mp4|Ep 10.mp4|Film.mp4|one.mp3|pic.png|song.mp3|two.mp3'`);
  TREE['/Shows'].push(f('/Shows/new.mp3'));
  await js(`uploadEnded()`);
  await until('adds uploaded files to All media', `${names}.includes('new.mp3')`);
  TREE['/Shows'].pop();
  await js(`uploadEnded()`);
  await until('All media is up to date', `!${names}.includes('new.mp3') && !Object.values(progress).some((p) => p.busy)`);
  await click('song.mp3');
  await until('plays an own file from All media', `current.source === '/Shows' && video.currentTime > 0.3`);
  await tab('sources'); await shot('own-source');
  await js(`document.getElementById('own-go').click()`);
  await until('opens My TeraBox from Sources', `view === 'folders' && ${names} === 'Shows'`);
  await js(`document.getElementById('add-folder').click()`);
  await until('lists files of overlapping sources once', `sources.length === 6 && !Object.values(progress).some((p) => p.busy) && library['/'].length === 6 && ${names}.split('song.mp3').length === 2`);
  await tab('sources');
  for (const name of ['My TeraBox', 'Shows']) { await more(name); await pick('Remove'); }
  await js(`document.getElementById('own-go').click()`);
  await until('back in My TeraBox', `sources.length === 4 && ${names} === 'Shows'`);
  await click('Shows'); await until('folder can be added again', `${names}.includes('Ep 10.mp4') && !document.getElementById('add-folder').hidden`);
  await click('broken.mp4');
  await until('says why a file fails', `/720p: error 31341.*original: 127.0.0.1 .signed in., HTTP 403.*error 31326.*player: 4/s.test(document.getElementById('message-text').textContent)`);
  assert.match((await js(`call('diagnose', { path: '/Shows/Ep 10.mp4', kind: 'video' })`)).value, /HTTP 206.*MP4 H\.264/);
  await click('Ep 2 & #1.mp4');
  await until('plays HLS after falling back to 480p', `video.currentTime > 0.5 && !!hls && video.videoWidth > 0`);
  assert.ok(seen.segments > 0);
  await js(`document.getElementById('next').click()`);
  await until('falls back to the original file', `current.name === 'Ep 10.mp4' && !hls && video.currentTime > 0.3`);
  await js(`window.calls = []; window.Android = { inFront: () => false, keepScreenOn() {}, nowPlaying() {}, stopped: () => calls.push('stopped') }; 0`);
  await click('pic.png');
  await until('shows a picture', `document.getElementById('image').naturalWidth > 0 && calls.at(-1) === 'stopped'`);

  // Playlists
  const typeName = (name) => js(`document.getElementById('menu-name').value = '${name}'; document.querySelector('#menu-items .primary').click()`);
  await tab('all');
  await more('two.mp3'); await pick('Add to playlist…'); await shot('menu'); await fits('Menu'); await pick('New playlist…'); await typeName('Road trip');
  await more('one.mp3'); await pick('Add to playlist…'); await pick('Road trip');
  await more('one.mp3'); await pick('Add to playlist…'); await pick('Road trip');
  await tab('playlists');
  await until('creates a playlist', `${names} === 'Road trip' && playlists[0].files.length === 2`);
  await click('Road trip');
  await until('keeps the order files were added in', `${names} === 'two.mp3|one.mp3'`);
  await shot('playlist');
  await more('one.mp3'); await pick('Move up');
  await until('reorders', `${names} === 'one.mp3|two.mp3'`);
  await js(`document.getElementById('play-all').click()`);
  await until('plays a playlist in order', `current.name === 'one.mp3' && queue.length === 2 && video.currentTime > 0.3`);
  await tab('all'); await more('Film.mp4'); await pick('Play next');
  await js(`step(1)`); await until('Play next comes first', `current.name === 'Film.mp4'`);
  await js(`step(1)`); await until('then the playlist goes on', `current.name === 'two.mp3'`);
  await tab('playlists'); await click('Road trip');
  const options = () => js(`document.getElementById('more').click()`);
  await options(); await fits('Playlist'); await pick('Rename'); await typeName('Drive');
  await more('one.mp3'); await pick('Remove from this playlist');
  await js(`addTo(playlists[0], Array.from({ length: 2000 }, (_, i) => ({ path: 'share:x:/long folder name/' + i, name: 'n' + i, kind: 'audio' })))`);
  await wait(500);
  win.webContents.reload();
  await quiet();
  await until('saves playlists, even long ones', `playlists[0]?.name === 'Drive' && playlists[0].files.length === 2001`);
  await tab('playlists'); await click('Drive');
  await options(); await pick('Delete'); await pick('Delete playlist');
  await until('deletes a playlist', `playlists.length === 0 && ${names} === ''`);

  await tab('sources');
  await more('Album'); await pick('Remove');
  await tab('all');
  await until('removing a source removes its media', `sources.length === 3 && ${names} === 'Film.mp4'`);
  await js(`document.getElementById('logout').click()`); await pick('Sign out');
  await until('signs out', `!signedInNow`);
  assert.equal((await js(`call('list', { dir: '/' })`)).error.code, 'LOGIN');
  assert.equal((await fetch(new URL('/', url))).status, 404, 'no access without the secret path');
  assert.equal((await fetch(new URL('/wrong/api/state', url))).status, 404);
  console.log('All checks passed');
}

server.listen(0, '127.0.0.1', () => {
  const jdk = process.env.JAVA_HOME || 'C:/Program Files/Android/Android Studio/jbr';
  const root = path.join(__dirname, '..');
  const src = 'android/java/app/teraplayer';
  execFileSync(path.join(jdk, 'bin', 'javac'), ['-nowarn', '-XDignore.symbol.file', '-cp', 'test/lib/json.jar', '-d', 'build/test',
    ...['Platform', 'Tags', 'TeraBox', 'LocalServer'].map((c) => `${src}/${c}.java`), 'test/java/DevServer.java'], { cwd: root, stdio: 'ignore' });
  const java = spawn(path.join(jdk, 'bin', 'java'), ['-cp', ['build/test', 'test/lib/json.jar'].join(path.delimiter),
    'app.teraplayer.DevServer', `http://127.0.0.1:${server.address().port}`, 'android/assets'], { cwd: root });
  const finish = (code) => { java.kill(); app.exit(code); };
  java.stderr.pipe(process.stderr);
  java.on('error', (e) => { console.error(e); finish(1); });
  java.stdout.once('data', (d) => run(String(d).trim()).then(() => finish(0), (e) => { console.error(e); finish(1); }));
});
