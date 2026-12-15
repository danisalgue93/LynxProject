// Las cifras económicas (comisiones, quema, emisión de LYNX y su reparto) viven
// SOLO en el programa de la cadena: cripto/programs/lynx_project/src/constants.rs.
// Aquí había una copia para el antiguo motor interno del servidor, borrado en la
// fase 2 de LYNX-003 (2026-12-15); además estaba desfasada (reparto 30 % en vez
// del 10 % decidido el 2026-12-14), así que se quitó para que nadie se fíe de ella.

export const DEV_WALLET = 'DEV_WALLET';

if (process.env.NODE_ENV === 'production' && !process.env.TREASURY_WALLET) {
  throw new Error('TREASURY_WALLET must be set in production');
}

export const TREASURY_WALLET = process.env.TREASURY_WALLET || 'LYNX_DEV_TREASURY';

export const SOLANA_RPC_URL = process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com';
