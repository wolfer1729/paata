'use strict';
// Builds and signs dist/Paata.apk with the Android SDK tools directly.
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const win = process.platform === 'win32';
const exe = (p) => (win ? `${p}.exe` : p);
const sdk = process.env.ANDROID_HOME || path.join(os.homedir(), ...(win ? ['AppData', 'Local', 'Android', 'Sdk'] : ['Android', 'Sdk']));
const jdk = [process.env.JAVA_HOME, 'C:/Program Files/Android/Android Studio/jbr', '/opt/android-studio/jbr']
  .find((d) => d && fs.existsSync(path.join(d, 'bin', exe('javac'))));
if (!jdk || !fs.existsSync(sdk)) throw new Error('Install Android Studio, or set JAVA_HOME and ANDROID_HOME.');
const newest = (dir) => path.join(dir, fs.readdirSync(dir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop());
const tools = newest(path.join(sdk, 'build-tools'));
const androidJar = path.join(newest(path.join(sdk, 'platforms')), 'android.jar');
const java = (tool) => path.join(jdk, 'bin', exe(tool));
const tool = (name) => path.join(tools, exe(name));
const run = (cmd, args, cwd = __dirname) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'inherit', 'inherit'] });
const version = require('./package.json').version;
const [major, minor, patch] = version.split('.').map(Number);

const out = path.join(__dirname, 'build');
const dist = path.join(__dirname, 'dist');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'classes'), { recursive: true });
fs.mkdirSync(dist, { recursive: true });
const raw = path.join(out, 'raw.apk'), aligned = path.join(out, 'aligned.apk'), apk = path.join(dist, 'Paata.apk');

run(tool('aapt2'), ['compile', '--dir', 'android/res', '-o', path.join(out, 'res.zip')]);
run(tool('aapt2'), ['link', '-o', raw, '-I', androidJar, '--manifest', 'android/AndroidManifest.xml', '-A', 'android/assets',
  '--min-sdk-version', '26', '--target-sdk-version', '34', '--version-name', version,
  '--version-code', String(major * 10000 + minor * 100 + patch), '--java', path.join(out, 'gen'), path.join(out, 'res.zip')]);
const src = 'android/java/app/teraplayer';
run(java('javac'), ['--release', '8', '-Xlint:-options', '-encoding', 'UTF-8', '-classpath', androidJar, '-d', path.join(out, 'classes'),
  ...fs.readdirSync(path.join(__dirname, src)).map((f) => `${src}/${f}`), path.join(out, 'gen', 'app', 'teraplayer', 'R.java')]);
const classes = path.join(out, 'classes', 'app', 'teraplayer');
run(java('java'), ['-cp', path.join(tools, 'lib', 'd8.jar'), 'com.android.tools.r8.D8', '--release', '--min-api', '26',
  '--lib', androidJar, '--output', out, ...fs.readdirSync(classes).map((f) => path.join(classes, f))]);
run(tool('aapt'), ['add', raw, 'classes.dex'], out);
run(tool('zipalign'), ['-f', '4', raw, aligned]);

// Android only accepts updates signed with the same key, so it is made once and kept.
const keyDir = path.join(__dirname, 'signing');
const store = path.join(keyDir, 'release.keystore'), pass = path.join(keyDir, 'password.txt');
if (!fs.existsSync(store)) {
  fs.mkdirSync(keyDir, { recursive: true });
  fs.writeFileSync(pass, crypto.randomBytes(18).toString('hex'));
  run(java('keytool'), ['-genkeypair', '-keystore', store, '-storetype', 'PKCS12', '-alias', 'app', '-keyalg', 'RSA', '-keysize', '3072',
    '-validity', '10950', '-dname', 'CN=Tera Player', '-storepass:file', pass]);
}
run(java('java'), ['-jar', path.join(tools, 'lib', 'apksigner.jar'), 'sign', '--ks', store, '--ks-pass', `file:${pass}`, '--out', apk, aligned]);
run(java('java'), ['-jar', path.join(tools, 'lib', 'apksigner.jar'), 'verify', apk]);
console.log(`Built ${apk} (${(fs.statSync(apk).size / 1024).toFixed(0)} KB)`);
