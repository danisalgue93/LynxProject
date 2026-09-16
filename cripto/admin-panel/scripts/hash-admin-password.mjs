// Genera la linea ADMIN_PASSWORD=... para .env.local a partir de una contraseña
// que escribes tu (no se muestra en pantalla ni queda en el historial).
//
//   node scripts/hash-admin-password.mjs
//
// Por que existe: lib/security.ts exige un hash bcrypt, y Next.js expande los
// `$` de un .env ($2a, $12...) como variables, dejando el valor vacio. Este
// script ya devuelve la linea con cada `$` escapado como `\$`, lista para pegar.
import bcrypt from 'bcryptjs';
import readline from 'node:readline';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });

// Oculta lo que se teclea: readline hace eco de cada caracter a traves de
// _writeToOutput; lo sustituimos por '*' mientras se esta leyendo una respuesta.
let muted = false;
rl._writeToOutput = (s) => rl.output.write(muted && !/^\r?\n$/.test(s) ? '*' : s);

// Cola de lineas: si la entrada llega de golpe (p. ej. por tuberia) no se pierde
// ninguna linea aunque llegue antes de que se haga la pregunta.
const lines = [];
const waiters = [];
let closed = false;
rl.on('line', (l) => (waiters.length ? waiters.shift()(l) : lines.push(l)));
rl.on('close', () => { closed = true; while (waiters.length) waiters.shift()(null); });

function ask(prompt) {
  process.stdout.write(prompt);
  muted = true;
  return new Promise((resolve) => {
    const done = (l) => { muted = false; if (process.stdin.isTTY) process.stdout.write('\n'); resolve(l); };
    if (lines.length) done(lines.shift());
    else if (closed) done(null);
    else waiters.push(done);
  });
}

const pass = await ask('Nueva contraseña de admin: ');
const again = await ask('Repitela: ');
rl.close();

if (pass === null || again === null) { console.error('\nEntrada incompleta. No se ha generado nada.'); process.exit(1); }
if (pass !== again) { console.error('\nNo coinciden. No se ha generado nada.'); process.exit(1); }
if (pass.length < 8) { console.error('\nMinimo 8 caracteres.'); process.exit(1); }

const hash = await bcrypt.hash(pass, 12);
if (!(await bcrypt.compare(pass, hash))) { console.error('\nError verificando el hash.'); process.exit(1); }

console.log('\nCopia esta linea y sustituye la de ADMIN_PASSWORD en .env.local (y en .env):\n');
// Sin barras invertidas en el codigo: cada '$' pasa a ser BACKSLASH + '$'.
const BACKSLASH = String.fromCharCode(92);
console.log('ADMIN_PASSWORD=' + hash.split('$').join(BACKSLASH + '$'));
