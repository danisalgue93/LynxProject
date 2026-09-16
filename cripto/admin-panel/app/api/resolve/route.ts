import { NextRequest, NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rate-limit';
import { requireAdminSession } from '@/lib/session';
import {
  proposeResolveMarketAdmin,
  approveProposal,
  executeResolveMarketAdmin,
  disputeResolution,
  finalizeResolution,
  fetchOpenProposals,
  fetchPendingMarkets,
  getAdminPubkey,
  type OutcomeName,
  fetchMultisig,
  initMultisig,
  validateMultisigSetup,
  fetchConfigAdmin,
  invalidateProgramAccountsCache,
} from '@/lib/solana';
import { auditLog, clientKey, notifyRateLimitHit } from '@/lib/security';

const OUTCOMES = new Set(['Yes', 'No', 'Draw']);
const ACTIONS = new Set(['propose', 'approve', 'execute', 'dispute', 'finalize', 'init-multisig']);

// CSRF protection is provided by design: all state-modifying requests require an
// authenticated admin session stored in an httpOnly + sameSite:'strict' cookie.
// The browser automatically includes this cookie on same-origin requests but
// strips it on cross-origin requests, preventing CSRF attacks without a
// separate token. This is sufficient for a same-origin admin panel.
//
// Antes esta ruta ejecutaba resolve_market_admin al instante con una sola
// firma. Ahora es un flujo de gobernanza de varios pasos (multisig 2-de-2 +
// ventana de disputa de 24h), acorde al hallazgo C3 del informe de auditoria:
// ningun fondo se mueve hasta que dos admins distintos lo han aprobado
// (accion "propose" + "approve") Y ha pasado el timelock de ejecucion
// (accion "execute"), o hasta que pasa la ventana de disputa sin objeciones
// tras una propuesta del oraculo (accion "finalize").
//
// ⚠️ MODELO DE DESPLIEGUE (hallazgo C-05) — no es opcional:
// Cada admin del multisig ejecuta SU PROPIA instancia de este panel, en SU
// PROPIO host, con SU PROPIA ADMIN_KEYPAIR_BS58. Una sola instancia no puede
// completar el flujo por si misma: propose_action registra al proponente como
// aprobacion #0 y approve_action rechaza on-chain una segunda aprobacion de esa
// misma clave, asi que "approve" SIEMPRE falla sobre una propuesta creada aqui.
// Eso es correcto, no un bug: un 2-de-2 solo protege si las dos firmas viven en
// dos sitios distintos. Cargar las dos claves en un mismo panel lo convertiria
// en un 1-de-1 (un host comprometido = ambas firmas) y anularia toda la defensa.
// GET /api/resolve anota cada propuesta con `canApproveHere` para que la UI solo
// ofrezca lo que la clave de ESTA instancia puede hacer de verdad.
//
// body esperado segun `action`:
//   propose:  { action: 'propose', marketPubkey, result, confirmation }
//   approve:  { action: 'approve', proposalPubkey }
//   execute:  { action: 'execute', proposalPubkey, marketPubkey }
//   dispute:  { action: 'dispute', marketPubkey, confirmation }
//   finalize: { action: 'finalize', marketPubkey }
//   init-multisig: { action: 'init-multisig', signers: string[], threshold, confirmation }
export async function POST(req: NextRequest) {
  // Auth failures must be 401 (so the panel re-authenticates), not folded into
  // the catch-all 400 below that reports every operation error.
  try {
    await requireAdminSession();
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unauthorized';
    return NextResponse.json({ error: message }, { status: 401 });
  }

  try {
    // Which deployment (i.e. which of the two multisig admins) took the action.
    // Recorded on every audit line so the trail attributes each step to a signer
    // rather than to an anonymous "the admin panel".
    let panelSigner: string | null = null;
    try {
      panelSigner = getAdminPubkey();
    } catch {
      panelSigner = null;
    }

    const key = clientKey(req);
    if (!rateLimit(`resolve:${key}`, 10, 60 * 60 * 1000)) {
      notifyRateLimitHit('resolve', key, 60 * 60 * 1000);
      return NextResponse.json({ error: 'Demasiados intentos de resolución. Espera un rato y vuelve a probar.' }, { status: 429 });
    }

    let body;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: 'Petición mal formada' }, { status: 400 });
    }
    const { action } = body;
    if (typeof action !== 'string' || !ACTIONS.has(action)) {
      return NextResponse.json({ error: 'Acción no válida' }, { status: 400 });
    }

    if (action === 'propose') {
      const { marketPubkey, result, confirmation } = body;
      if (typeof marketPubkey !== 'string' || !OUTCOMES.has(result)) {
        return NextResponse.json({ error: 'Petición no válida' }, { status: 400 });
      }
      // Debe coincidir con CONFIRM_WORD de app/admin/page.tsx.
      const word = `PROPONER ${({ Yes: 'SI', No: 'NO', Draw: 'EMPATE' } as Record<string, string>)[result]}`;
      if (confirmation !== word) {
        return NextResponse.json({ error: `Para confirmar, escribe exactamente: ${word}` }, { status: 400 });
      }

      // AP-26: Server-side validation — oracle_deadline must have passed
      const markets = await fetchPendingMarkets();
      const market = markets.find((m) => m.pubkey === marketPubkey);
      if (!market) {
        return NextResponse.json({ error: 'El mercado no está en la lista de pendientes' }, { status: 404 });
      }
      const nowSec = Math.floor(Date.now() / 1000);
      if (market.oracleDeadline > nowSec) {
        return NextResponse.json(
          { error: `Todavía no ha vencido el plazo del oráculo. Faltan unos ${Math.ceil((market.oracleDeadline - nowSec) / 60)} minutos.` },
          { status: 400 }
        );
      }

      const { signature, proposalPubkey } = await proposeResolveMarketAdmin(marketPubkey, result as OutcomeName);
      auditLog('resolve.propose', { market: marketPubkey, result, proposalPubkey, signature, panelSigner });
      invalidateProgramAccountsCache();
      return NextResponse.json({ ok: true, signature, proposalPubkey });
    }

    if (action === 'approve') {
      const { proposalPubkey } = body;
      if (typeof proposalPubkey !== 'string') {
        return NextResponse.json({ error: 'Petición no válida' }, { status: 400 });
      }
      const signature = await approveProposal(proposalPubkey);
      auditLog('resolve.approve', { proposalPubkey, signature, panelSigner });
      invalidateProgramAccountsCache();
      return NextResponse.json({ ok: true, signature });
    }

    if (action === 'execute') {
      const { proposalPubkey, marketPubkey } = body;
      if (typeof proposalPubkey !== 'string' || typeof marketPubkey !== 'string') {
        return NextResponse.json({ error: 'Petición no válida' }, { status: 400 });
      }
      // This is the call that actually moves funds.
      const signature = await executeResolveMarketAdmin(proposalPubkey, marketPubkey);
      auditLog('resolve.execute', { market: marketPubkey, proposalPubkey, signature, panelSigner, movesFunds: true });
      invalidateProgramAccountsCache();
      return NextResponse.json({ ok: true, signature });
    }

    if (action === 'dispute') {
      const { marketPubkey, confirmation } = body;
      if (typeof marketPubkey !== 'string') {
        return NextResponse.json({ error: 'Petición no válida' }, { status: 400 });
      }
      if (confirmation !== 'DISPUTAR') {
        return NextResponse.json({ error: 'Para confirmar, escribe exactamente: DISPUTAR' }, { status: 400 });
      }
      const signature = await disputeResolution(marketPubkey);
      auditLog('resolve.dispute', { market: marketPubkey, signature, panelSigner });
      invalidateProgramAccountsCache();
      return NextResponse.json({ ok: true, signature });
    }

    if (action === 'init-multisig') {
      // Crea la firma múltiple del protocolo. Solo se puede hacer UNA vez y la
      // firma el administrador del protocolo (config.admin), así que todo se
      // comprueba antes de enviar nada a la cadena.
      const { signers, threshold, confirmation } = body;
      if (
        !Array.isArray(signers) ||
        !signers.every((s: unknown) => typeof s === 'string') ||
        typeof threshold !== 'number'
      ) {
        return NextResponse.json({ error: 'Petición no válida' }, { status: 400 });
      }
      if (confirmation !== 'CREAR FIRMA MULTIPLE') {
        return NextResponse.json({ error: 'Para confirmar, escribe exactamente: CREAR FIRMA MULTIPLE' }, { status: 400 });
      }
      const cleanSigners = (signers as string[]).map((s) => s.trim()).filter(Boolean);
      const invalid = validateMultisigSetup(cleanSigners, threshold);
      if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });
      const alreadyExists = await fetchMultisig().then(() => true).catch(() => false);
      if (alreadyExists) {
        return NextResponse.json({ error: 'La firma múltiple ya está creada: solo se puede crear una vez.' }, { status: 400 });
      }
      const configAdmin = await fetchConfigAdmin();
      if (!panelSigner || panelSigner !== configAdmin) {
        return NextResponse.json(
          {
            error:
              `Solo el administrador del protocolo (${configAdmin}) puede crear la firma múltiple, ` +
              `y este panel firma con ${panelSigner ?? 'ninguna clave válida'}.`,
          },
          { status: 403 }
        );
      }
      const signature = await initMultisig(cleanSigners, threshold);
      auditLog('multisig.init', { signers: cleanSigners, threshold, signature, panelSigner });
      invalidateProgramAccountsCache();
      return NextResponse.json({ ok: true, signature });
    }

    // finalize
    {
      const { marketPubkey } = body;
      if (typeof marketPubkey !== 'string') {
        return NextResponse.json({ error: 'Petición no válida' }, { status: 400 });
      }
      // Also moves funds (fees to treasury / rewards vault).
      const signature = await finalizeResolution(marketPubkey);
      auditLog('resolve.finalize', { market: marketPubkey, signature, panelSigner, movesFunds: true });
      invalidateProgramAccountsCache();
      return NextResponse.json({ ok: true, signature });
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'No se pudo completar la acción';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function GET() {
  try {
    await requireAdminSession();
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unauthorized';
    return NextResponse.json({ error: message }, { status: 401 });
  }
  // Which signer this deployment is. Each admin runs their own panel with their
  // own key, so the UI must show whose panel this is — otherwise an operator
  // cannot tell why a proposal is approvable here but not there.
  //
  // Resolved BEFORE touching the chain and returned on the error path too: it
  // used to be computed after fetchOpenProposals(), so any RPC failure made the
  // UI claim "no ADMIN_KEYPAIR_BS58 configured" for a key that was configured.
  let thisPanelSigner: string | null = null;
  try {
    thisPanelSigner = getAdminPubkey();
  } catch {
    thisPanelSigner = null;
  }
  try {
    const proposals = await fetchOpenProposals();
    // Neither propose_resolution (oracle) nor the governance fallback can run
    // until init_multisig has been executed on-chain. Surface that directly:
    // otherwise every action fails later with an opaque error.
    const multisigInitialized = await fetchMultisig().then(() => true).catch(() => false);
    return NextResponse.json({ proposals, thisPanelSigner, multisigInitialized });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'No se pudieron cargar las propuestas';
    return NextResponse.json({ error: message, thisPanelSigner }, { status: 400 });
  }
}
