// «Empezar de cero» en la RED DE PRUEBAS: la web deja de ver todos los mercados,
// duelos, votaciones y órdenes que existan ahora.
//
//   cd backend
//   npm run reiniciar-pruebas               (solo enseña lo que haría)
//   npm run reiniciar-pruebas -- --confirmar
//
// Lo que está en la cadena no se puede borrar (queda grabado para siempre): se
// apunta en la lista de cuentas que el servidor ignora (CHAIN_IGNORED_ACCOUNTS_FILE).
// Lo que está en la base de datos del servidor sí se borra. No toca usuarios,
// saldos ni staking.
//
// Hay que parar el servidor antes (si no, volvería a guardar lo que tiene en
// memoria) y arrancarlo después. Se niega a funcionar en producción.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { Connection, PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import { PrismaClient } from '@prisma/client';

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const confirm = process.argv.includes('--confirmar');
const rpcUrl = process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com';

function stop(message) {
  console.error('\n' + message + '\nNo se ha cambiado nada.');
  process.exit(1);
}

if (process.env.NODE_ENV === 'production' || /mainnet/i.test(rpcUrl) || /mainnet/i.test(process.env.SOLANA_CLUSTER || '')) {
  stop('Esto es solo para la red de pruebas: aquí parece producción.');
}
if (!process.env.PROGRAM_ID) stop('Falta PROGRAM_ID en backend/.env.');

// El servidor tiene que estar parado.
const port = Number(process.env.PORT || 4000);
const serverUp = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) })
  .then(() => true, () => false);
if (serverUp) stop(`El servidor está en marcha (puerto ${port}). Páralo antes y vuelve a probar.`);

// 1. Cuentas de la cadena que hay ahora mismo.
const programId = new PublicKey(process.env.PROGRAM_ID);
const connection = new Connection(rpcUrl, 'confirmed');
const kinds = {
  Market: 'mercados',
  UserPosition: 'apuestas',
  PredictionOrder: 'órdenes de mercados',
  SpotOrder: 'órdenes LYNX/SOL',
  Duel: 'duelos',
  DaoProposal: 'votaciones',
  DaoVote: 'votos',
  GovernanceProposal: 'propuestas de resultado',
};
const found = [];
for (const [kind, label] of Object.entries(kinds)) {
  const disc = createHash('sha256').update(`account:${kind}`).digest().subarray(0, 8);
  const accounts = await connection.getProgramAccounts(programId, {
    dataSlice: { offset: 0, length: 0 },
    filters: [{ memcmp: { offset: 0, bytes: bs58.encode(disc) } }],
  });
  console.log(`  cadena: ${String(accounts.length).padStart(3)} ${label}`);
  for (const { pubkey } of accounts) found.push(pubkey.toBase58());
  await new Promise((resolve) => setTimeout(resolve, 400)); // el nodo público limita
}

// 2. Lo que hay en la base de datos del servidor (en orden: primero lo que depende de otra cosa).
const prisma = new PrismaClient();
const tables = [
  ['proposalVote', 'votos'], ['proposal', 'votaciones'], ['trade', 'operaciones'], ['order', 'órdenes'],
  ['userPosition', 'apuestas'], ['duel', 'duelos'], ['candle', 'velas de precio'],
  ['notification', 'notificaciones'], ['market', 'mercados'],
];
for (const [model, label] of tables) {
  console.log(`  base de datos: ${String(await prisma[model].count()).padStart(3)} ${label}`);
}

if (!confirm) {
  console.log('\nNo se ha cambiado nada. Para hacerlo de verdad: npm run reiniciar-pruebas -- --confirmar');
  await prisma.$disconnect();
  process.exit(0);
}

// 3. Lista de cuentas ignoradas (se suma a la que hubiera) y variable en .env.
const configured = process.env.CHAIN_IGNORED_ACCOUNTS_FILE;
const listPath = path.resolve(backendDir, configured || 'ignored-accounts.local.json');
const previous = fs.existsSync(listPath) ? JSON.parse(fs.readFileSync(listPath, 'utf8')) : [];
const merged = [...new Set([...previous, ...found])].sort();
fs.writeFileSync(listPath, JSON.stringify(merged, null, 2) + '\n');
if (!configured) {
  const envPath = path.join(backendDir, '.env');
  const env = fs.readFileSync(envPath, 'utf8');
  const eol = env.includes('\r\n') ? '\r\n' : '\n';
  fs.writeFileSync(envPath, env.replace(/(\r?\n)?$/, eol) + `CHAIN_IGNORED_ACCOUNTS_FILE=./ignored-accounts.local.json${eol}`);
}

// 4. Borrado en la base de datos, todo o nada.
const deleted = await prisma.$transaction(tables.map(([model]) => prisma[model].deleteMany({})));
await prisma.$disconnect();

console.log(`\nListo. Cuentas de la cadena ignoradas: ${merged.length} (lista en ${listPath}).`);
console.log('Borrado de la base de datos: ' + tables.map(([, label], i) => `${deleted[i].count} ${label}`).join(', ') + '.');
console.log('Arranca el servidor: la web ya no enseñará nada de lo anterior.');
