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

const PART = process.env.TEST_PART; // the parts do not depend on each other, so they run side by side
const WORK = path.join(__dirname, '..', 'build', `test-${PART}`);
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
const seen = { ranges: 0, segments: 0, expired: 0, down: false, cut: 0, drop: 0, sick: 0, asked: 0, slow: false, starts: [], release: '1.9.0' };

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (seen.down && !url.pathname.startsWith('/releases')) return req.socket.destroy(); // no internet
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
      seen.asked++;
      if (seen.drop) { seen.drop--; return req.socket.destroy(); }
      if (seen.sick) { seen.sick--; res.statusCode = 503; return res.end(); }
      if (p.includes('words')) { res.setHeader('Content-Type', 'audio/mpeg'); return res.end('These are only words. '.repeat(500)); }
      if (p.includes('one.mp3') && !seen.expired) { seen.expired++; res.statusCode = 403; return res.end(); }
      if (p.includes('broken')) { res.setHeader('Content-Type', 'application/json'); res.statusCode = 403; return res.end('{"error_code":31326}'); }
      const data = fs.readFileSync(path.join(MEDIA, /one\.mp3|two\.mp3|tagged/.test(p) ? path.basename(p) : p.endsWith('.mp3') ? 'clip.mp3' : p.endsWith('.png') ? 'pic.png' : 'clip.mp4'));
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', 'attachment');
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
      if (!m) { res.setHeader('Content-Length', data.length); return res.end(data); }
      seen.ranges++;
      if (!m[2]) seen.starts.push(`${path.basename(p)}@${m[1]}`);
      const end = Math.min(m[2] ? Number(m[2]) : Infinity, data.length - 1);
      seen.bytes += end - m[1] + 1;
      res.writeHead(206, { 'Content-Range': `bytes ${m[1]}-${end}/${data.length}`, 'Content-Length': end - m[1] + 1 });
      const part = data.subarray(Number(m[1]), end + 1);
      if (seen.cut && !m[2]) { // the connection is lost halfway
        seen.cut--;
        return res.write(part.subarray(0, part.length >> 1), () => setTimeout(() => req.socket.destroy(), 50));
      }
      if (seen.slow && !m[2]) { res.write(part.subarray(0, 1000)); return; } // never finishes
      return res.end(part);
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
  async function listsAndSaving() {
    // Favourites and recently played
    const back = () => js('goBack()');
    await tab('all');
    await more('Film.mp4'); await pick('Add to Favourites');
    await until('marks a favourite', `document.querySelectorAll('#files .mark .heart').length === 1`);
    await click('one.mp3');
    await js(`recent = []; document.getElementById('heart').click()`);
    await until('heart in the player adds the song', `document.getElementById('heart').getAttribute('aria-pressed') === 'true' && favourites.map((f) => f.name).join() === 'one.mp3,Film.mp4'`);
    await until('playing', `video.currentTime > 0.5`);
    assert.notEqual(await js('recent[0]?.path'), await js('current.path'), 'not played for long yet');
    await until('lists it as recently played after five seconds', `recent[0].path === current.path`);
    await click('two.mp3');
    await until('newest comes first', `recent[0].name === 'two.mp3' && recent[1].name === 'one.mp3' && new Set(recent.map((f) => f.path)).size === recent.length`, 20000);
    await tab('playlists'); await shot('lists'); await fits('Lists');
    await click('Recently played'); await until('shows recently played in order', `${names}.startsWith('two.mp3|one.mp3')`);
    await js(`document.getElementById('more').click()`);
    assert.equal(await js(`/Rename|Delete/.test(document.getElementById('menu-items').innerText)`), false, 'own lists cannot be deleted');
    await js(`document.getElementById('menu').close()`);
    await back(); await click('Favourites');
    await until('shows favourites', `${names} === 'one.mp3|Film.mp4'`);
    await more('Film.mp4'); await pick('Remove from Favourites');
    await until('removes a favourite', `${names} === 'one.mp3'`);

    // Saving on the phone
    const folder = path.join(WORK, 'saved');
    const idle = `!waiting.size && !following`;
    assert.deepEqual(fs.readdirSync(folder), []);
    await js('video.pause(); release(); 0');
    await tab('all');
    Object.assign(seen, { cut: 2, starts: [] });
    await more('one.mp3'); await pick('Save on this phone');
    await until('saves a song', `saved.size === 1 && ${idle}`);
    assert.match(seen.starts.join(), /^one\.mp3@0,one\.mp3@[1-9]\d+,one\.mp3@[1-9]\d+$/, 'goes on where the connection was lost');
    assert.equal(fs.readdirSync(folder).length, 1);
    assert.ok(fs.readFileSync(path.join(folder, fs.readdirSync(folder)[0])).equals(fs.readFileSync(path.join(MEDIA, 'one.mp3'))), 'the copy is identical');
    console.log('ok   continues a broken download, and the copy is identical');
    await until('marks a saved song', `document.querySelectorAll('#files .mark svg:not(.heart)').length === 1`);
    await shot('marks'); await fits('Marked rows');

    await tab('playlists'); await click('Saved files');
    await until('lists saved files with their size', `${names} === 'one.mp3' && document.getElementById('status').textContent.startsWith('1 file · ')`);
    seen.down = true;
    await click('one.mp3');
    await until('plays a saved song without internet', `current.name === 'one.mp3' && video.currentTime > 0.5`);
    await js('video.currentTime = 40'); await until('seeks in it', 'video.currentTime > 40.3 && !video.seeking');
    const mine = await js(`location.href + mediaUrl(saved.keys().next().value)`), whole = fs.readFileSync(path.join(MEDIA, 'one.mp3'));
    for (const [range, status, expected] of [['bytes=10-19', 206, whole.subarray(10, 20)], ['bytes=100-', 206, whole.subarray(100)], [`bytes=0-${whole.length * 2}`, 206, whole], [`bytes=${whole.length}-`, 416, Buffer.alloc(0)], ['', 200, whole]]) {
      const res = await fetch(mine, range ? { headers: { Range: range } } : {});
      assert.equal(res.status, status, range);
      assert.ok(Buffer.from(await res.arrayBuffer()).equals(expected), range);
    }
    await js(`{ const by = (n) => Object.values(library).flat().find((f) => f.name === n); queue = [by('two.mp3'), by('Film.mp4'), by('one.mp3')]; play(queue[0]); }`);
    await until('says when a song needs internet', `/goes on by itself/.test(document.getElementById('message-text').textContent)`);
    await js('step(1)');
    await until('without internet, goes on to the next saved song', `current.name === 'one.mp3' && video.currentTime > 0.3`);

    await tab('all'); await more('two.mp3'); await pick('Save on this phone');
    await until('says when saving stops', `waiting.size === 1 && /connection was lost/.test(saving.error) && !following`);
    await tab('playlists'); await click('Saved files');
    await until('offers to try again', `document.getElementById('saving-go').textContent === 'Try again' && !document.getElementById('saving-go').hidden`);
    await shot('saving-stopped'); await fits('Saved files');
    win.webContents.reload(); await quiet();
    await until('remembers what is saved and what is left', `saved.size === 1 && waiting.size === 1 && favourites.length === 1 && recent.map((f) => f.name).sort().join() === 'one.mp3,two.mp3'`);
    await until('still offline', `saving.error && !following`);
    seen.down = false;
    await js('appShown()');
    await until('goes on by itself when the app is opened with internet', `saved.size === 2 && ${idle}`);

    seen.slow = true;
    await tab('all'); await more('Film.mp4'); await pick('Save on this phone');
    await until('shows that a video is being saved', `saving.now.endsWith('Film.mp4') && /Saving \\d+%/.test(document.getElementById('files').innerText)`);
    await tab('playlists'); await click('Saved files'); await shot('saving');
    await js(`document.getElementById('saving-go').click()`);
    await until('stops saving', idle);
    seen.slow = false;
    await tab('all'); await js(`document.getElementById('more').click()`); await pick('Save on this phone…');
    await until('asks before saving many', `/^Save 1 file \\(.*B\\) on this phone\\?$/.test(document.getElementById('menu-title').textContent)`);
    await fits('Save question'); await pick('Save');
    await until('saves a video', `saved.size === 3 && ${idle}`, 45000);
    seen.down = true;
    await click('Film.mp4');
    await until('plays a saved video without internet', `current.name === 'Film.mp4' && video.currentTime > 0.5 && video.videoWidth > 0 && !hls`);
    seen.down = false;
    await js('goBack(); video.pause(); release(); 0');
    await more('two.mp3'); await pick('Remove from this phone');
    await until('removes a saved song', `saved.size === 2`);
    for (let i = 0; i < 50 && fs.readdirSync(folder).length !== 2; i++) await wait(100);
    assert.equal(fs.readdirSync(folder).length, 2, 'no leftovers');

    // The widget's play button, with Paata closed and then open
    win.webContents.reload(); await quiet();
    await until('started again', `started && !current && recent.length > 1`);
    await js(`Android.playAsked = () => { const was = window.asked; window.asked = false; return was; }; appShown()`);
    assert.equal(await js('current'), null, 'opening Paata normally plays nothing');
    await js('asked = true; appShown()');
    await until('widget plays the last song again', `current?.path === recent[0].path && queue.length === recent.length && video.currentTime > 0.3`);
    await js('video.pause(); window.was = playId; asked = true; appShown()');
    await until('widget goes on with a paused song', 'playId === was && !video.paused');
  }

  await js(`window.calls = []; window.Android = { inFront: () => Boolean(window.front), keepScreenOn() {}, nowPlaying: (...a) => calls.push(a), stopped: () => calls.push('stopped') }; 0`);

  /** Starts signed in with these links added; the main part checks those steps themselves. */
  const begin = async (links, signIn = true) => {
    await until('ready', `document.getElementById('host').options.length > 1`);
    await js(`document.getElementById('links').value = '${links.map((id) => `https://x.com/s/1${id}`).join(' ')}'; document.querySelector('#add-form button').click()`);
    await until('sources added', `sources.length === ${links.length} && !Object.values(progress).some((p) => p.busy)`);
    if (signIn) await js(`call('login', { host: document.getElementById('host').value }).then(signedIn)`);
    await until('song details read', `signedInNow === ${signIn} && Object.keys(tags).length === 2 && !readingTags && !Object.values(progress).some((p) => p.busy)`);
  };
  if (PART === 'main') await mainPart();
  const four = ['songsAAAA', 'filmsBBBB', 'lockedCCC', 'goneDDDDD'];
  if (PART === 'playing') {
    await begin(four, false);
    await js(`for (const f of allAudio()) langs[f.path] = 'Telugu'; localStorage.setItem('langs', JSON.stringify(langs)); localStorage.setItem('lastLanguage', 'Telugu'); updateAlbumInfo()`);
    await playing();
  }
  if (PART === 'sliding') { await begin(four); await sliding(); }
  if (PART === 'trouble') { await begin(four); await trouble(); }
  if (PART === 'themes') { await begin(['songsAAAA']); await themes(); }
  if (PART === 'folders') { await begin(four); await leavingOut(); }
  if (PART === 'own') { await begin(four); await ownFiles(); }
  if (PART === 'lists') { await begin(['songsAAAA', 'filmsBBBB']); await listsAndSaving(); }
  console.log('All checks passed');

  async function sliding() {
    win.webContents.debugger.attach();
    const touch = (type, x, y) => win.webContents.debugger.sendCommand('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    /** Moves a real finger from one point to another. */
    const slide = async (x1, y1, x2, y2, hold, quick) => { // a quick finger does not wait for the page to draw
      await touch('touchStart', x1, y1);
      for (let i = 1; i <= 10; i++) { const sent = touch('touchMove', x1 + (x2 - x1) * i / 10, y1 + (y2 - y1) * i / 10); if (!quick) await sent; await wait(quick ? 1 : 16); }
      if (hold) await hold();
      await touch('touchEnd');
    };
    const down = (hold) => slide(180, 330, 180, 520, hold);
    const calm = `!reloading && document.getElementById('pull').hidden && !Object.values(progress).some((p) => p.busy) && !readingTags`;
    await js(`window.reloads = 0; { const was = toast; toast = (t) => { if (t.startsWith('Reloaded')) reloads++; was(t); }; } 0`);
    await tab('all');
    await slide(180, 330, 180, 400); await wait(200);
    await slide(60, 330, 300, 380); await wait(200);
    assert.deepEqual(await js(`[reloads, reloading, document.getElementById('pull').hidden]`), [0, false, true], 'short and sideways slides do nothing');
    win.setContentSize(360, 420); await wait(300);
    await js(`document.getElementById('scroll').scrollTop = 60`);
    await slide(180, 200, 180, 390); await wait(200);
    assert.equal(await js('reloads'), 0, 'scrolling back up does not reload');
    win.setContentSize(360, 792); await wait(300);
    console.log('ok   ordinary scrolling does not reload');

    SHARES.songsAAAA['/Album'].push(f('/Album/two.mp3'));
    await down(async () => { assert.equal(await js(`document.getElementById('pull').className`), 'ready'); await shot('pull'); });
    await until('sliding down finds new files', `reloads === 1 && library.songsAAAA.length === 3 && ${calm}`);
    SHARES.songsAAAA['/Album'].pop();
    await js(`for (const x of sources) progress[x.id] = { busy: true }; readingTags = true; reading = 7; following = true; 0`);
    await down();
    await until('clears stuck loading', `reloads === 2 && library.songsAAAA.length === 2 && !reading && !following && ${calm}`);

    await click('one.mp3');
    await until('music plays', 'video.currentTime > 0.5');
    await js('window.was = [playId, video.currentTime]; 0');
    await down();
    await until('reloads during music', `reloads === 3 && ${calm}`);
    await until('music goes on without a break', `playId === was[0] && !video.paused && video.currentTime > was[1] + 0.5`);
    // Sliding the full player down
    const open = `document.getElementById('stage').classList.contains('open')`, still = `!document.getElementById('stage').style.transform`;
    await js(`document.getElementById('mini-open').click()`); await until('player opens', open); await wait(300);
    await slide(180, 300, 180, 370, () => wait(200)); await wait(300);
    assert.equal(await js(`${open} && ${still} && !video.paused`), true, 'a short slide springs back');
    await slide(180, 300, 180, 410, () => wait(250), true); await wait(300);
    assert.equal(await js(`${open} && ${still}`), true, 'a quick slide that stops before letting go springs back');
    await slide(60, 300, 320, 380); await wait(300);
    assert.equal(await js(`${open} && ${still}`), true, 'a sideways slide does nothing');
    const [sx, sy] = await js(`(() => { const r = document.getElementById('seek').getBoundingClientRect(); return [r.x + 40, r.y + r.height / 2]; })()`);
    await slide(sx, sy, sx + 30, sy + 200); await wait(300);
    assert.equal(await js(open), true, 'moving the time slider does not close the player');
    console.log('ok   small and sideways slides leave the player open');
    await slide(180, 250, 180, 520, async () => { assert.match(await js(`document.getElementById('stage').style.transform`), /translateY\((2[67]\d)/); await shot('sliding'); });
    await until('sliding the player down closes it, and music goes on', `!${open} && ${still} && playId === was[0] && !video.paused && !document.getElementById('shell').inert`);
    const [px, py] = await js(`(() => { document.getElementById('mini-open').click(); return new Promise((r) => setTimeout(() => { const b = document.getElementById('play').getBoundingClientRect(); r([b.x + b.width / 2, b.y + b.height / 2]); }, 400)); })()`);
    await slide(px, py, px, py + 100, null, true); await until('a quick flick closes it too, without pressing the button under the finger', `!${open} && !video.paused`);
    await wait(300);
    seen.slow = true;
    await click('two.mp3'); await wait(1000);
    assert.equal(await js('video.readyState < 3 && !video.paused'), true, 'the song is stuck');
    seen.slow = false;
    await down();
    await until('starts a stuck song again', `reloads === 4 && current.name === 'two.mp3' && video.currentTime > 0.5 && ${calm}`);
    for (const [name, ready] of [['folders', `${names}.includes('Album')`], ['playlists', `${names}.includes('Favourites')`], ['sources', 'true'], ['albums', `${names} === 'Road Movie'`]]) {
      await tab(name); await js('reloads = 0');
      await (name === 'sources' ? slide(180, 480, 180, 700) : down());
      await until(`reloads and stays in ${name}`, `reloads === 1 && view === '${name}' && ${ready} && ${calm}`);
    }
    await js(`window.realFetch = fetch; window.fetch = () => Promise.reject(new Error('gone')); window.Android.restart = () => { window.restarted = true; }; 0`);
    await down();
    await until('restarts the app when it no longer answers', 'window.restarted');
    await js('window.fetch = realFetch; video.pause(); release(); 0');
    await until('ready for the next checks', calm);
    win.webContents.debugger.detach();
  }

  /** Songs must start in spite of a bad connection, without the user having to do anything. */
  async function trouble() {
    await js(`window.said = []; window.toasts = []; { const a = say, b = toast; say = (text, ...more) => { if (text) said.push(text); a(text, ...more); }; toast = (text) => { toasts.push(text); b(text); }; } 0`);
    const playing = (name, from = 0) => `current.name === '${name}' && !video.paused && video.currentTime > ${from + 0.4} && document.getElementById('message').hidden`;
    const quietly = async (label) => { assert.deepEqual(await js('said.splice(0)'), [], label); };
    seen.expired = 1;
    await tab('all');
    seen.drop = 2; await click('two.mp3');
    await until('starts although the connection dropped twice', playing('two.mp3')); await quietly('says nothing about it');
    seen.drop = 7; await click('one.mp3');
    await until('starts although the connection dropped seven times', playing('one.mp3')); await quietly('says nothing about that');
    assert.equal(seen.drop, 0);
    seen.sick = 5; await click('two.mp3');
    await until('starts although TeraBox refused five times', playing('two.mp3')); await quietly('says nothing about refusals');
    assert.equal(seen.sick, 0);

    // In the middle of a song: only half of it arrives, and then the internet is gone for a while
    seen.expired = 1; seen.cut = 1; await click('one.mp3');
    await until('plays the first half', playing('one.mp3'));
    seen.down = true;
    await js('video.currentTime = 50; 0');
    await until('shows that it is loading when the internet is gone in the middle of a song', `document.body.classList.contains('busy') && document.getElementById('mini-meta').textContent === 'Loading…'`);
    await wait(2500);
    seen.down = false;
    await until('and goes on by itself, at the same moment', playing('one.mp3', 49.5)); await quietly('says nothing about a short gap');
    await js('{ const was = mediaUrl; mediaUrl = (path) => `${was(path)}&n=${Math.random()}`; } 0'); // or the web view plays what it still has in memory
    seen.down = true;
    await js('release(); recover(playId, 30); 0'); // what follows when the player itself gives up
    await until('says that it waits when the gap is long', `/goes on by itself/.test(document.getElementById('message-text').textContent) && !document.getElementById('message').hidden`);
    await shot('waiting');
    seen.down = false;
    await until('and still goes on at the same moment', playing('one.mp3', 29.5)); await js('said = []');

    seen.down = true; await click('two.mp3');
    await until('says so when there is no internet', `said.some((s) => /goes on by itself/.test(s))`);
    assert.equal(await js(`document.getElementById('play').getAttribute('aria-label')`), 'Pause', 'still counts as playing');
    await js(`document.getElementById('play').click()`);
    assert.equal(await js(`document.getElementById('play').getAttribute('aria-label')`), 'Play');
    seen.down = false;
    await until('does not start by itself once paused', `video.readyState > 2 && video.paused && document.getElementById('play').getAttribute('aria-label') === 'Play'`);
    await js(`document.getElementById('play').click()`); await until('and plays when asked to', playing('two.mp3'));

    // Files that are no music at all
    await js(`said = []; { const by = (n) => Object.values(library).flat().find((f) => f.name === n), odd = (name) => ({ ...by('one.mp3'), path: '/Shows/' + name, name, source: '/Shows' });
      queue = [by('two.mp3'), odd('words.mp3'), odd('broken.mp3'), by('one.mp3')]; play(queue[0]); } 0`);
    await until('plays the first of four', playing('two.mp3'));
    seen.asked = 0;
    await js('step(1)');
    await until('goes on past files that cannot be played', playing('one.mp3'), 25000);
    assert.deepEqual(await js('toasts.filter((s) => s.startsWith("Skipped")).map((s) => s.split(",")[0])'), ['Skipped words.mp3', 'Skipped broken.mp3']);
    await quietly('without a message in the way');
    await js('play(queue[1])');
    await until('says why when such a file was chosen', `current.name === 'words.mp3' && /Could not play this file.*DEMUXER/s.test(document.getElementById('message-text').textContent)`);
    await js(`queue = [queue[1]]; play(queue[0]); steppedOn = true; 0`);
    await until('stops after the last file', `/Could not play this file/.test(document.getElementById('message-text').textContent)`);
    await js('video.pause(); release(); 0');
  }

  /** Every theme: words that can be read, whatever the cover, and a layout that fits. */
  async function themes() {
    const white = 'e'.repeat(40), black = 'd'.repeat(40);
    for (const [id, colour] of [[white, '#fff'], [black, '#000']]) {
      const file = Buffer.from((await js(`(() => { const c = document.createElement('canvas'); c.width = c.height = 176; const g = c.getContext('2d'); g.fillStyle = '${colour}'; g.fillRect(0, 0, 176, 176); return c.toDataURL('image/png'); })()`)).split(',')[1], 'base64');
      for (const n of [id, `${id}.small`]) fs.writeFileSync(path.join(WORK, 'covers', n), file);
    }
    await js(`setInsets(36, 16); window.light = null; Android.lightTheme = (on) => { light = on; }; 0`);
    await tab('all');
    await click('one.mp3'); await until('plays', 'video.currentTime > 0.3');
    await js(`setShuffle(true); video.pause(); favourites = []; 0`);
    const dress = async (id) => {
      await js(`tags[current.path].cover = '${id}'; showCurrent(); render(); 0`);
      await until('cover shown', `document.documentElement.dataset.art === '${id}' && document.getElementById('stage').classList.contains('pictured') && document.querySelector('#placeholder img')?.naturalWidth`);
    };
    /** The lowest contrast between words and the picture behind them, with the words themselves made invisible. */
    const lowest = async (selectors) => {
      const words = await js(`(() => {
        const g = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
        return ${JSON.stringify(selectors)}.flatMap((s) => [...document.querySelectorAll(s)].slice(0, 6)).map((e) => {
          const range = document.createRange(); range.selectNodeContents(e);
          const r = range.getBoundingClientRect(), box = e.getBoundingClientRect(), style = getComputedStyle(e);
          g.clearRect(0, 0, 1, 1); g.fillStyle = style.color; g.fillRect(0, 0, 1, 1);
          return { name: e.id || e.className || e.textContent.trim().slice(0, 20), colour: [...g.getImageData(0, 0, 1, 1).data].slice(0, 3), x: Math.max(r.x, box.x), y: Math.max(r.y, box.y), right: Math.min(r.right, box.right), bottom: Math.min(r.bottom, box.bottom), seen: e.checkVisibility({ visibilityProperty: true }) && document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('body *') && (e.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)) || document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2).contains(e)) };
        }).filter((w) => w.seen && w.right > w.x + 2 && w.bottom > w.y + 2);
      })()`);
      const bare = await win.webContents.insertCSS('* { color: transparent !important; caret-color: transparent; transition: none !important; } #seek { opacity: 0; }');
      await wait(130);
      const image = await win.webContents.capturePage(), real = image.getSize(), map = image.toBitmap(), scale = real.width / 360;
      await win.webContents.removeInsertedCSS(bare);
      const light = ([r, g, b]) => { const f = (v) => ((v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
      let worst = { ratio: 99 };
      for (const w of words) {
        const own = light(w.colour);
        for (let y = Math.ceil(w.y * scale); y < Math.min(real.height, w.bottom * scale); y += 2) for (let x = Math.ceil(w.x * scale); x < Math.min(real.width, w.right * scale); x += 3) {
          const at = 4 * (y * real.width + x), back = light([map[at + 2], map[at + 1], map[at]]);
          const ratio = (Math.max(own, back) + .05) / (Math.min(own, back) + .05);
          if (ratio < worst.ratio) worst = { ratio: Math.round(ratio * 10) / 10, name: w.name };
        }
      }
      return { ...worst, count: words.length };
    };
    const ids = await js('THEMES.map(([id]) => id)'), low = [];
    assert.ok(ids.length === 15 && new Set(ids).size === 15);
    const look = async (where, selectors, atLeast) => {
      const found = await lowest(selectors);
      assert.ok(found.count >= atLeast, `${where}: only ${found.count} words measured`);
      if (found.ratio < 4.5) low.push(`${where}: ${found.name} ${found.ratio}`);
      return found.ratio;
    };
    const player = ['#now', '#album', '#elapsed', '#total', '#options button span', '#back', '#ahead'];
    const all = {};
    for (const cover of [white, black]) {
      await dress(cover);
      for (const id of ids) {
        if (cover === black && !['poster', 'glass', 'midnight', 'chroma'].includes(id)) continue; // the others do not show it behind words
        await js(`setTheme('${id}'); openPlayer(true)`); await wait(260);
        const ratios = [await look(`${id} player`, player, 8)];
        await js('openPlayer(false)'); await tab('all'); await wait(240);
        ratios.push(await look(`${id} list`, ['#title', '#files .name', '#files .meta', '#status', '#tabs button', '#mini-name', '#mini-meta', '#play-row button', '.chips button'], 14));
        if (cover === white) {
          await js("show('settings')"); await wait(60);
          ratios.push(await look(`${id} settings`, ['#title', '#settings-view h2', '#themes .label', '.card p', '.card button'], 5));
          await js("document.getElementById('settings-view').scrollTop = 9999; 0"); await wait(60);
          ratios.push(await look(`${id} settings, lower`, ['#settings-view h2', '.card p', '.card button', '.card label'], 3));
          await js("document.getElementById('settings-view').scrollTop = 0; 0");
        }
        all[id] = Math.min(all[id] || 99, ...ratios);
      }
    }
    for (let hue = 0; hue < 360; hue += 40) { // the theme that takes its colour from the cover
      await js(`setTheme('chroma'); document.documentElement.style.setProperty('--hue', ${hue}); openPlayer(true)`); await wait(240);
      await look(`chroma ${hue} player`, player, 8);
    }
    await js('openPlayer(false)');
    assert.deepEqual(low, []);
    console.log('ok   words can be read in every theme, on a white cover and a black one', JSON.stringify(all));

    await js("show('settings')");
    await shot('themes'); await fits('Theme chooser');
    await js(`document.querySelector('#themes [data-pick=paper]').click()`);
    assert.deepEqual(await js(`[document.documentElement.dataset.theme, light, localStorage.theme, document.querySelector('#themes [aria-checked=true]').textContent, getComputedStyle(document.documentElement).colorScheme]`), ['paper', true, 'paper', 'Paper', 'light']);
    for (const id of ['midnight', 'vinyl', 'retro']) { await js(`setTheme('${id}'); openPlayer(true)`); await fits(`Player, ${id}`); await js('openPlayer(false)'); }
    assert.equal(await js('light'), true);
    await js("setTheme('poster')"); assert.equal(await js('light'), false);
    // Nothing to press may lie under the phone's own bars
    for (const open of [false, true]) {
      await js(`openPlayer(${open})`); await wait(300);
      assert.deepEqual(await js(`[...document.querySelectorAll('${open ? '#stage' : '#shell'} button')].filter((b) => b.checkVisibility({ visibilityProperty: true })).map((b) => [b, b.getBoundingClientRect()]).filter(([b, r]) => r.width && !b.closest('#scroll, #settings-view') && (r.top < 36 || r.bottom > innerHeight - 16)).map(([b]) => b.id || b.textContent)`), []);
    }
    console.log('ok   buttons stay clear of the phone\'s own bars');
    await js("setTheme('royal')");
    win.webContents.reload(); await quiet();
    await until('remembers the theme', `document.documentElement.dataset.theme === 'royal' && document.documentElement.dataset.look === 'tile'`);
    await js("setTheme('nothing')"); assert.equal(await js('document.documentElement.dataset.theme'), 'poster');
  }

  /** Taking folders out of All media, and putting them back. */
  async function leavingOut() {
    const press = (id) => js(`document.getElementById('${id}').click()`);
    const offers = (id) => `!document.getElementById('${id}').hidden && document.getElementById('${id === 'add-folder' ? 'remove-folder' : 'add-folder'}').hidden`;
    const media = (list) => `(show('all'), ${names} === '${list}')`;
    const calm = `!Object.values(progress).some((p) => p.busy) && !readingTags`;
    const openCd = async () => { await tab('folders'); await click('Album'); await until('link opens', `${names} === 'Album'`); await click('Album'); await until('folder opens', `${names} === 'CD2|one.mp3'`); };
    await until('all media at first', media('Film.mp4|one.mp3|two.mp3'));
    await openCd(); await click('CD2');
    await until('offers to remove a folder inside a link', `${names} === 'two.mp3' && ${offers('remove-folder')}`);
    await shot('remove-folder'); await fits('Folder in All media');
    await press('remove-folder');
    await until('stays in the folder and offers to put it back', `view === 'folders' && ${names} === 'two.mp3' && ${offers('add-folder')}`);
    await until('All media leaves the folder out', media('Film.mp4|one.mp3'));
    await tab('albums'); await until('Music leaves it out too', `document.querySelector('#files .meta').textContent === '1 song'`);
    await openCd();
    await until('marks the folder', `document.querySelector('#files .meta').textContent === 'Folder · not in All media' && ${offers('remove-folder')}`);
    await tab('sources'); await until('Sources tell how much is left out', `/2 files · 1 not in All media/.test(document.getElementById('sources').innerText)`);
    win.webContents.reload(); await quiet();
    await until('remembers it after a restart', `started && hidden.length === 1 && ${calm} && ${media('Film.mp4|one.mp3')}`);
    await openCd(); await click('CD2'); await until('opened', offers('add-folder')); await press('add-folder');
    await until('puts it back', `view === 'all' && !hidden.length && ${names} === 'Film.mp4|one.mp3|two.mp3'`);

    await tab('folders'); await click('Album'); await until('whole link opens', `${names} === 'Album' && ${offers('remove-folder')}`);
    await press('remove-folder');
    await until('removes a whole link, but keeps it in Sources', `${media('Film.mp4')} && sources.length === 4`);
    await tab('folders'); await click('Album'); await until('link still opens', `${names} === 'Album'`); await click('Album');
    await until('no way to show part of a removed link', `${names} === 'CD2|one.mp3' && document.getElementById('add-folder').hidden && document.getElementById('remove-folder').hidden`);
    await tab('sources'); await until('says so in Sources', `/2 files · not in All media/.test(document.getElementById('sources').innerText)`);
    await more('Album'); await pick('Show in All media');
    await until('puts a link back from Sources', `view === 'all' && ${names} === 'Film.mp4|one.mp3|two.mp3'`);

    const openShows = async () => { await tab('folders'); await click('My TeraBox'); await until('own folder', `${names} === 'Shows'`); await click('Shows'); await until('own files', `${names}.includes('song.mp3')`); };
    await openShows(); await press('add-folder');
    await until('adds an own folder', `sources.length === 5 && ${calm} && ${names}.includes('song.mp3')`);
    await openShows(); await press('remove-folder');
    await until('removes it again', `${media('Film.mp4|one.mp3|two.mp3')} && sources.length === 4`);
    await tab('folders'); await click('My TeraBox'); await until('top folder', `${names} === 'Shows' && ${offers('add-folder')}`); await press('add-folder');
    await until('adds everything', `sources.length === 5 && ${calm} && ${names}.includes('song.mp3')`);
    await openShows(); await press('remove-folder');
    await until('leaves out a folder of an added folder', `${media('Film.mp4|one.mp3|two.mp3')} && sources.length === 5 && hidden.join() === '/Shows'`);
    await tab('sources'); await more('My TeraBox'); await pick('Remove');
    await until('forgets it with its source', `sources.length === 4 && !hidden.length`);
    assert.deepEqual((await js(`call('state')`)).value.hidden, []);
  }

  async function mainPart() {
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
    await js(`document.getElementById('widget-go').click()`); await shot('widget'); await fits('Widget sizes');
    await js(`Android.addWidget = (size) => { calls.push(size); return size === 'bar'; }; 0`);
    await pick('Bar: cover, song and buttons');
    assert.deepEqual(await js(`[calls.pop(), document.getElementById('widget-info').textContent.includes('does not let')]`), ['bar', false]);
    await js(`document.getElementById('widget-go').click()`); await pick('Small: song and buttons');
    await until('says how to add a widget when the phone does not let apps do it', `calls.pop() === 'small' && /tap Widgets/.test(document.getElementById('widget-info').textContent)`);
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
    await until('album covers become sharp', `document.querySelectorAll('#files .thumb img').length === 1 && document.querySelector('#files .thumb img').naturalWidth === 600`);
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
  }

  async function playing() {
    await tab('all');
    await until('rows use the small cover', `[...document.querySelectorAll('#files .thumb img')].filter((i) => i.naturalWidth === 176).length === 2`);
    assert.deepEqual(await js(`render(); [...document.querySelectorAll('#files .thumb')].map((t) => t.children.length + t.firstChild.tagName).sort()`), ['1IMG', '1IMG', '1svg'], 'redrawn rows have their picture at once');
    const covers = path.join(WORK, 'covers'), month = new Date(Date.now() - 31 * 864e5);
    fs.writeFileSync(path.join(covers, 'e'.repeat(40)), 'old'); fs.utimesSync(path.join(covers, 'e'.repeat(40)), month, month);
    for (const n of fs.readdirSync(covers)) if (n.endsWith('.small')) fs.utimesSync(path.join(covers, n), month, month);
    await js(`tidyTags()`);
    assert.ok(!fs.existsSync(path.join(covers, 'e'.repeat(40))), 'covers unused for a month go');
    await js(`call('covers', { keep: '[]' })`);
    assert.equal(fs.readdirSync(path.join(WORK, 'covers')).filter((n) => n.endsWith('.small')).length, 1, 'small covers are kept');
    assert.equal(await js(`(async () => { const box = document.createElement('span'); fillThumb(box, 'f'.repeat(40), 'album', true); document.body.append(box); await new Promise((r) => setTimeout(r, 500)); box.remove(); return box.children.length + box.firstChild.tagName; })()`), '1svg', 'a missing cover leaves the icon');
    for (const n of fs.readdirSync(covers)) fs.rmSync(path.join(covers, n));
    await js('thumbs.clear(); reload()');
    await until('fetches lost covers again', `!reloading && !readingTags && !Object.values(progress).some((p) => p.busy) && [...document.querySelectorAll('#files .thumb img')].filter((i) => i.naturalWidth === 176).length === 2`);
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
    // Android puts a grey picture on a video element that has none. The album cover must still be what is seen.
    const middle = async () => {
      await wait(500);
      const size = await js('[innerWidth, innerHeight]'), [x, y] = await js(`(() => { const r = document.getElementById('screen').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
      const image = await win.webContents.capturePage(), real = image.getSize(), at = 4 * (Math.round(y * real.height / size[1]) * real.width + Math.round(x * real.width / size[0]));
      return [...image.toBitmap().subarray(at, at + 3)];
    };
    const cover = await middle();
    await until('puts a blurred cover behind the player', `document.documentElement.style.getPropertyValue('--art').startsWith('url("data:image/png') || document.documentElement.style.getPropertyValue('--art').startsWith('url(data:image/png')`);
    await js(`{ const c = document.createElement('canvas'); c.width = c.height = 300; const g = c.getContext('2d'); g.fillStyle = '#888'; g.fillRect(0, 0, 300, 300); video.poster = c.toDataURL(); } 0`);
    assert.deepEqual(await middle(), cover, 'the album cover is not covered');
    await js(`document.getElementById('stage').dataset.kind = 'video'; 0`);
    assert.notDeepEqual(await middle(), cover, 'the check above can see such a picture');
    await js(`document.getElementById('stage').dataset.kind = 'audio'; video.removeAttribute('poster'); 0`);
    console.log('ok   shows the album cover in the full player');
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

  }

  async function ownFiles() {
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
    // Each of the 8 workers can start with a song no batch has covered yet, then 3 batches cover the rest.
    assert.ok(seen.metas <= 11, `links are asked for in batches, not ${seen.metas} times`);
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
    await until('creates a playlist', `${names} === 'Favourites|Recently played|Saved files|Road trip' && playlists[0].files.length === 2`);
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
    await until('deletes a playlist', `playlists.length === 0 && ${names} === 'Favourites|Recently played|Saved files'`);

    await tab('sources');
    await more('Album'); await pick('Remove');
    await tab('all');
    await until('removing a source removes its media', `sources.length === 3 && ${names} === 'Film.mp4'`);
    await js(`document.getElementById('logout').click()`); await pick('Sign out');
    await until('signs out', `!signedInNow`);
    assert.equal((await js(`call('list', { dir: '/' })`)).error.code, 'LOGIN');
    assert.equal((await fetch(new URL('/', url))).status, 404, 'no access without the secret path');
    assert.equal((await fetch(new URL('/wrong/api/state', url))).status, 404);
  }
}

const root = path.join(__dirname, '..');
const jdk = process.env.JAVA_HOME || 'C:/Program Files/Android/Android Studio/jbr';

function runPart() {
  fs.rmSync(WORK, { recursive: true, force: true });
  server.listen(0, '127.0.0.1', () => {
    const java = spawn(path.join(jdk, 'bin', 'java'), ['-cp', ['build/test', 'test/lib/json.jar'].join(path.delimiter),
      'app.teraplayer.DevServer', `http://127.0.0.1:${server.address().port}`, 'android/assets', WORK], { cwd: root });
    const finish = (code) => { java.kill(); app.exit(code); };
    java.stderr.pipe(process.stderr);
    java.on('error', (e) => { console.error(e); finish(1); });
    java.stdout.once('data', (d) => run(String(d).trim()).then(() => finish(0), (e) => { console.error(e); finish(1); }));
  });
}

/** Compiles once, then runs every part; fails if any part does. */
async function runAll() {
  const src = 'android/java/app/teraplayer';
  execFileSync(path.join(jdk, 'bin', 'javac'), ['-nowarn', '-XDignore.symbol.file', '-cp', 'test/lib/json.jar', '-d', 'build/test',
    ...['Platform', 'Tags', 'TeraBox', 'Saver', 'LocalServer'].map((c) => `${src}/${c}.java`), 'test/java/DevServer.java'], { cwd: root, stdio: 'ignore' });
  const begun = Date.now();
  const codes = await Promise.all(['main', 'playing', 'sliding', 'trouble', 'themes', 'folders', 'own', 'lists'].map((part) => new Promise((resolve) => {
    const child = spawn(process.execPath, [__filename], { cwd: root, env: { ...process.env, TEST_PART: part } });
    for (const from of [child.stdout, child.stderr]) {
      require('node:readline').createInterface({ input: from }).on('line', (line) => console.log(`${part}: ${line}`));
    }
    child.on('close', (code) => { console.log(`${part}: ${Math.round((Date.now() - begun) / 1000)} seconds`); resolve(code ?? 1); });
  })));
  const ok = codes.every((c) => c === 0);
  console.log(ok ? 'All parts passed' : 'FAILED');
  app.exit(ok ? 0 : 1);
}
if (PART) runPart(); else runAll().catch((e) => { console.error(e); app.exit(1); });
