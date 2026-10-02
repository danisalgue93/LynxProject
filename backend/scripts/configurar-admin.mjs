// Da de alta (o cambia) la contraseña y el autenticador de UNA wallet
// administradora para la sección «Administración» de la web.
//
//   cd backend
//   npm run configurar-admin
//
// Pide la dirección de la wallet y una contraseña (no se ve al escribirla),
// crea un secreto nuevo para el autenticador y te enseña el código QR para
// escanearlo con Google Authenticator (o Authy…). Cuando escribes el primer
// código que te da la app, guarda en backend/.env:
//
//   ADMIN_PASSWORD_HASH_<wallet>=<huella bcrypt de la contraseña>
//   ADMIN_TOTP_SECRET_<wallet>=<secreto del autenticador>
//
// La contraseña nunca se guarda tal cual, solo su huella. Hay que reiniciar el
// servidor para que la lea.
import bcrypt from 'bcryptjs';
import bs58 from 'bs58';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(backendDir, '.env');

// --- Preguntas por consola (la contraseña no se muestra) ----------------------
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
let muted = false;
rl._writeToOutput = (s) => rl.output.write(muted && !/^\r?\n$/.test(s) ? '*' : s);
const pending = [];
const waiters = [];
let closed = false;
rl.on('line', (l) => (waiters.length ? waiters.shift()(l) : pending.push(l)));
rl.on('close', () => { closed = true; while (waiters.length) waiters.shift()(null); });
// Con readline activo, Ctrl+C llega a rl y no al proceso: sin esto, el programa
// no se cerraría. Al salir se ejecuta también el borrado de la imagen del QR.
rl.on('SIGINT', () => {
  process.stdout.write('\nCancelado. No se ha guardado nada.\n');
  process.exit(130);
});

function ask(prompt, { hidden = false } = {}) {
  process.stdout.write(prompt);
  muted = hidden;
  return new Promise((resolve) => {
    const done = (l) => {
      if (hidden && process.stdin.isTTY) process.stdout.write('\n');
      muted = false;
      resolve(l === null ? null : l.trim());
    };
    if (pending.length) done(pending.shift());
    else if (closed) done(null);
    else waiters.push(done);
  });
}

function fail(message) {
  console.error('\n' + message + '\nNo se ha guardado nada.');
  rl.close();
  process.exit(1);
}

// --- TOTP (igual que src/totp.ts) ---------------------------------------------
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function newSecret() {
  let s = '';
  for (const b of crypto.randomBytes(20)) s += BASE32[b % 32];
  return s;
}
function codeAt(secret, atMs) {
  let bits = '';
  for (const ch of secret) bits += BASE32.indexOf(ch).toString(2).padStart(5, '0');
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(atMs / 1000 / 30)));
  const h = crypto.createHmac('sha1', Buffer.from(bytes)).update(counter).digest();
  const o = h[h.length - 1] & 0x0f;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return (n % 1_000_000).toString().padStart(6, '0');
}
const codeMatches = (secret, code) => [-1, 0, 1].some((d) => codeAt(secret, Date.now() + d * 30_000) === code);

// --- QR: se genera en una imagen temporal que se borra al terminar ---------------
async function showQr(url) {
  let QRCode;
  try {
    const requireFromFrontend = createRequire(path.join(backendDir, '..', 'frontend', 'package.json'));
    QRCode = requireFromFrontend('qrcode');
  } catch {
    return null;
  }
  const file = path.join(os.tmpdir(), `lynx-autenticador-${crypto.randomBytes(4).toString('hex')}.png`);
  await QRCode.toFile(file, url, { width: 360, margin: 2 });
  try {
    if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', file], { detached: true, stdio: 'ignore' }).unref();
    else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [file], { detached: true, stdio: 'ignore' }).unref();
  } catch { /* si no se abre, se indica la ruta */ }
  return file;
}

// --- .env ------------------------------------------------------------------------
function saveToEnv(entries) {
  const original = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  let lines = original.length ? original.split(/\r?\n/) : [];
  for (const [key, value] of Object.entries(entries)) {
    const line = `${key}=${value}`;
    const i = lines.findIndex((l) => l.startsWith(`${key}=`));
    if (i >= 0) lines[i] = line;
    else {
      if (lines.length && lines[lines.length - 1] === '') lines.pop();
      lines.push(line, '');
    }
  }
  fs.writeFileSync(envPath, lines.join(eol));
}

// ---------------------------------------------------------------------------------
console.log('\nAlta de contraseña y autenticador para «Administración»\n');

const wallet = await ask('Dirección de la wallet administradora: ');
if (!wallet) fail('No has escrito ninguna dirección.');
let decoded;
try { decoded = bs58.decode(wallet); } catch { decoded = null; }
if (!decoded || decoded.length !== 32) fail('Esa dirección no es válida.');

const password = await ask('Contraseña nueva para esta wallet: ', { hidden: true });
const again = await ask('Repítela: ', { hidden: true });
if (password === null || again === null) fail('Entrada incompleta.');
if (password !== again) fail('Las contraseñas no coinciden.');
if (password.length < 6) fail('La contraseña tiene que tener al menos 6 caracteres.');

const secret = newSecret();
const label = encodeURIComponent(`LYNX Admin ${wallet.slice(0, 4)}…${wallet.slice(-4)}`);
const url = `otpauth://totp/${label}?secret=${secret}&issuer=LYNX&algorithm=SHA1&digits=6&period=30`;
const qrFile = await showQr(url);
// La imagen lleva el secreto: se borra pase lo que pase, también con Ctrl+C.
const removeQr = () => { if (qrFile) { try { fs.unlinkSync(qrFile); } catch { /* ya borrada */ } } };
process.on('exit', removeQr);
process.on('SIGINT', () => process.exit(130));

console.log('\nAñade el autenticador en el móvil (Google Authenticator, Authy…):');
if (qrFile) {
  console.log('  1) Se ha abierto una imagen con un código QR: escanéala con la app.');
  console.log(`     (si no se abre sola, está en ${qrFile})`);
  console.log('  2) O bien, en la app elige «Introducir clave de configuración» y escribe:');
} else {
  console.log('  En la app elige «Introducir clave de configuración» y escribe:');
}
console.log(`       Clave: ${secret.match(/.{1,4}/g).join(' ')}`);
console.log('       Tipo: basada en el tiempo\n');

let verified = false;
try {
  for (let attempt = 1; attempt <= 3 && !verified; attempt++) {
    const code = await ask('Escribe el código de 6 cifras que te muestra ahora la app: ');
    if (code === null) break;
    verified = codeMatches(secret, code.replace(/\s/g, ''));
    if (!verified && attempt < 3) console.log('  No coincide. Espera a que cambie el código y vuelve a probar.');
  }
} finally {
  removeQr();
}
if (!verified) fail('El código no coincide: el autenticador no ha quedado bien añadido.');

const hash = await bcrypt.hash(password, 12);
saveToEnv({
  [`ADMIN_PASSWORD_HASH_${wallet}`]: hash,
  [`ADMIN_TOTP_SECRET_${wallet}`]: secret,
});
rl.close();
console.log(`\nListo. Guardado en ${envPath}.`);
console.log('Reinicia el servidor para que lo lea. Borra de la app los autenticadores LYNX antiguos de esta wallet, si los hubiera.');
