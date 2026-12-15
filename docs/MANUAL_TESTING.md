# Plan de pruebas manuales — LynxProject

Versión 2 · 2026-12-15 · Entorno: **local + devnet** (red de pruebas de Solana,
dinero sin valor). **Nunca uses mainnet ni fondos reales en estas pruebas.**

Cómo rellenarlo: en cada prueba anota el **resultado real** y cambia el
**estado** a ✅ OK, ❌ FALLA (abre una entrada en
[BUG_TRACKER.md](BUG_TRACKER.md) o dímelo) o ⏸ BLOQUEADA. Si algo falla, copia
el mensaje que veas en pantalla y, si puedes, lo que salga en la consola del
navegador (F12 → Consola).

---

## 0. Preparación (una sola vez)

1. Arranca todo con doble clic en `Z:\LynxProject\arrancar-lynx.bat` (abre
   «LYNX servidor» y «LYNX web» y el navegador en http://localhost:3000).
2. En Phantom, activa la red de pruebas: Ajustes → Ajustes de desarrollador →
   Modo testnet → **Solana Devnet**.
3. Ten **cuatro cuentas** en Phantom (pueden estar en el mismo Phantom, salvo
   las dos administradoras, que según tu norma deben estar en dispositivos
   distintos en producción):
   - **A** = `9Jga…` (administradora 1) · **B** = `CeN6…` (administradora 2)
   - **C** y **D** = usuarios normales nuevos.
4. Da SOL de pruebas a C y D (≥ 2 SOL cada una) en https://faucet.solana.com.
5. Para no esperar, crea los mercados con un **cierre de apuestas a 5–10
   minutos**.
6. **Una sola vez, antes de nada:** entra con A → Administración → «Límites de
   exposición» → pon las tres cifras (por ejemplo 2 / 10 / 50 SOL para probar)
   → «Crear límites». Sin límites creados, nadie puede apostar ni entrar en
   duelos (lo verás en P-01).

---

## A. Acceso y cuentas

**A-01 · Login con wallet**
- Objetivo: entrar con una sola firma.
- Previo: cuenta C en Phantom, sin sesión.
- Pasos: «Conectar wallet» → elegir Phantom → aprobar conexión → firmar el mensaje.
- Esperado: una sola petición de firma; aparece tu dirección abreviada; no sale
  la pestaña «Administración».
- Vigilar: doble firma, cierre de sesión al cambiar de menú, «Too many requests».
- Real: — · Estado: sin ejecutar

**A-02 · Sesión estable**
- Objetivo: la sesión dura al navegar y al recargar.
- Previo: A-01 hecho.
- Pasos: recorre Mercados, Duelos, Cartera, DAO, Libro; recarga con F5; espera
  20 minutos sin tocar y vuelve a navegar.
- Esperado: sigues dentro (la sesión se renueva sola).
- Vigilar: expulsión inesperada, avisos repetidos.
- Real: — · Estado: sin ejecutar

**A-03 · Cerrar sesión**
- Pasos: menú de cuenta → Cerrar sesión; luego intenta abrir Cartera.
- Esperado: vuelves a la vista pública; te pide iniciar sesión.
- Real: — · Estado: sin ejecutar

**A-04 · Solo wallet**
- Pasos: abre «Iniciar sesión».
- Esperado: solo aparece «Entrar con wallet»; no hay correo, contraseña,
  «Crear cuenta» ni «¿Olvidaste la contraseña?».
- Real: — · Estado: sin ejecutar

**A-06 · Cambiar de cuenta en Phantom con sesión abierta**
- Pasos: con sesión de C, cambia en Phantom a D.
- Esperado: la web cierra la sesión de C o pide entrar con D; nunca muestra
  datos de C operando como D.
- Real: — · Estado: sin ejecutar

## B. Wallet y red

**B-01 · Red equivocada**
- Pasos: pon Phantom en Mainnet y abre la web.
- Esperado: aviso claro de red incorrecta o las firmas fallan sin perder dinero.
- Real: — · Estado: sin ejecutar

**B-02 · Rechazar una firma**
- Pasos: inicia cualquier apuesta y pulsa «Rechazar» en Phantom.
- Esperado: aviso en español «cancelado»; nada cambia.
- Real: — · Estado: sin ejecutar

**B-03 · Sin SOL suficiente**
- Pasos: con una wallet sin SOL, intenta apostar 1 SOL.
- Esperado: error claro de saldo insuficiente; nada se cobra.
- Real: — · Estado: sin ejecutar

## C. Mercados: ver y crear

**C-01 · Lista de mercados**
- Esperado: solo aparecen mercados con apuestas abiertas; cada tarjeta muestra
  título, bote, porcentajes y tiempo restante.
- Vigilar: mercados vencidos que siguen visibles; bote mal escalado.
- Real: — · Estado: sin ejecutar

**C-02 · Crear mercado binario (admin A)**
- Previo: sesión con A.
- Pasos: Crear mercado → título «Prueba binaria 1», cierre a 10 min, SOL, Sí/No → firmar.
- Esperado: aparece en la lista en segundos, bote 0.
- Real: — · Estado: sin ejecutar

**C-03 · Crear mercado ternario (admin B)**
- Pasos: igual con B, «Prueba ternaria 1» (Sí/No/Empate), cierre a 10 min.
- Esperado: B también puede crear; mercado con tres opciones.
- Real: — · Estado: sin ejecutar

**C-04 · Usuario normal no puede crear**
- Pasos: con C, busca el botón «Crear mercado».
- Esperado: no aparece; si se forzara, la cadena lo rechaza.
- Real: — · Estado: sin ejecutar

**C-05 · Fechas inválidas**
- Pasos: con A, crea un mercado con cierre en el pasado.
- Esperado: la web no deja enviarlo o muestra error claro.
- Real: — · Estado: sin ejecutar

## D. Apostar

**D-01 · Compra rápida en SOL**
- Previo: C-02. Sesión C.
- Pasos: mercado «Prueba binaria 1» → Rápido → Sí, 0,1 SOL → firmar.
- Esperado: bote 0,1 SOL; Sí 100 %; tu posición aparece en Cartera.
- Real: — · Estado: sin ejecutar

**D-02 · Segunda apuesta y precios**
- Pasos: con D, No 0,3 SOL.
- Esperado: bote 0,4; Sí 25 % / No 75 %.
- Real: — · Estado: sin ejecutar

**D-03 · Mínimo y máximo**
- Pasos: intenta 0,0005 SOL y luego 101 SOL.
- Esperado: rechazadas con mensaje claro (mínimo 0,001; máximo 100 por orden).
- Real: — · Estado: sin ejecutar

**D-04 · Protección de deslizamiento**
- Pasos: abre el formulario en dos pestañas con C y D; D apuesta fuerte al mismo
  lado justo antes de que C confirme.
- Esperado: si el precio empeora más de lo tolerado, la compra de C se rechaza
  sin cobrar.
- Real: — · Estado: sin ejecutar

**D-05 · Orden límite**
- Pasos: con C, orden límite a Sí con precio máximo 20 %, caducidad antes del
  cierre. Después, con D, apuesta fuerte a No para que Sí baje de 20 %.
- Esperado: el automatismo ejecuta la orden en segundos; la posición aparece.
  Cancela otra orden antes de ejecutarse y comprueba que te devuelve el SOL.
- Real: — · Estado: sin ejecutar

**D-06 · Apostar tras el cierre**
- Pasos: cuando pase la hora de cierre, intenta apostar (aunque sea recargando).
- Esperado: el mercado desaparece de la lista y la compra es imposible.
- Real: — · Estado: sin ejecutar

## E. Administración y resolución

**E-01 · Acceso a Administración**
- Pasos: entra con A → pestaña «Administración» → contraseña + código del autenticador.
- Esperado: se desbloquea. Con C la pestaña no existe.
- Real: — · Estado: sin ejecutar

**E-02 · Bloqueo por intentos**
- Pasos: con A, 5 códigos erróneos.
- Esperado: bloqueo de 15 minutos, mensaje claro.
- Real: — · Estado: sin ejecutar

**E-03 · Proponer resultado**
- Previo: «Prueba binaria 1» cerrado.
- Pasos: con A, proponer «Sí» → firmar.
- Esperado: queda «pendiente de confirmar»; A no puede confirmarse a sí misma.
- Real: — · Estado: sin ejecutar

**E-04 · Rechazar**
- Pasos: cierra sesión, entra con B → Administración → «Rechazar».
- Esperado: el mercado vuelve a quedar pendiente para las dos.
- Real: — · Estado: sin ejecutar

**E-05 · Confirmar y repartir**
- Pasos: A vuelve a proponer «Sí»; B «Confirmar y repartir».
- Esperado: Phantom muestra la operación; antes de firmar, la web comprueba que
  la propuesta en la cadena dice «Sí». Mercado resuelto al momento.
- Vigilar: que lo que ves coincida con lo que firmas.
- Real: — · Estado: sin ejecutar

**E-06 · Resolver antes del cierre**
- Pasos: intenta proponer en un mercado aún abierto.
- Esperado: no se ofrece o la cadena lo rechaza.
- Real: — · Estado: sin ejecutar

## F. Pagos y LYNX

**F-01 · Pago automático**
- Previo: E-05 (ganó Sí: C ganó, D perdió).
- Esperado: en menos de 1 minuto C recibe sin pulsar nada: 0,4 × 90 % = **0,36
  SOL** (menos nada más). D no recibe SOL.
- Real: — · Estado: sin ejecutar

**F-02 · Comisiones**
- Esperado: la tesorería recibe 5 % (0,02 SOL) y otro 5 % va a stakers (o a la
  tesorería si nadie tiene LYNX en staking).
- Cómo verlo: en el explorador de devnet, la transacción de resolución.
- Real: — · Estado: sin ejecutar

**F-03 · LYNX para todos los participantes**
- Esperado: C y D reciben LYNX en proporción a lo apostado. Con tramo 100 %:
  bote 0,4 SOL → fórmula 0,4 LYNX; participantes 10 % = 0,04 LYNX (C 0,01;
  D 0,03); libro 60 % = 0,24; tesorería 10 % = 0,04; el 20 % no se emite.
- Real: — · Estado: sin ejecutar

**F-04 · Cobro manual**
- Pasos: con el servidor parado, resuelve otro mercado y pulsa «Cobrar» en Cartera.
- Esperado: cobras igual; un segundo «Cobrar» se rechaza (doble cobro imposible).
- Real: — · Estado: sin ejecutar

**F-05 · Mercado sin ganadores**
- Pasos: mercado donde solo se apuesta a No; se resuelve Sí.
- Esperado (comportamiento actual): el 90 % del bote va a la tesorería. Anotar
  si te parece correcto (pregunta de producto).
- Real: — · Estado: sin ejecutar

## G. Duelos 1v1 (mercados binarios)

**G-01 · Crear duelo** — C crea 0,1 SOL a «Sí». Esperado: aparece para otros y
en «mis duelos» de C. Real: — · Estado: sin ejecutar

**G-02 · Aceptar** — D acepta (le toca «No»). Esperado: estado activo; C no
puede aceptar su propio duelo. Real: — · Estado: sin ejecutar

**G-03 · Cancelar** — C crea otro y lo cancela antes de que nadie acepte.
Esperado: recupera 0,1 SOL exactos. Real: — · Estado: sin ejecutar

**G-04 · Caducar sin aceptar** — duelo sin aceptar hasta el cierre del mercado.
Esperado: el automatismo devuelve el SOL al creador solo. Real: — · Estado: sin ejecutar

**G-05 · Liquidación** — se resuelve el mercado. Esperado: ganador recibe 0,18
SOL (90 % de 0,2); filtro «Completados» muestra Ganado/Perdido.
Vigilar: con LYNX en staking, el 5 % de stakers no se podrá cobrar (LYNX-002).
Real: — · Estado: sin ejecutar

## H. Duelos 1v1vP (mercados ternarios)

**H-01 · Crear y aceptar** — C crea a «Sí», D acepta a «No». Esperado: el
protocolo queda en «Empate». Real: — · Estado: sin ejecutar

**H-02 · Gana el creador** — resultado «Sí». Esperado: C recibe 0,18 SOL + LYNX
minteado (0,1 SOL × tramo). Real: — · Estado: sin ejecutar

**H-03 · Gana el segundo usuario** — resultado «No». Esperado: D recibe 0,18
SOL + 0,1 LYNX sin pulsar nada (corregido LYNX-001). Real: — · Estado: sin ejecutar

**H-04 · Gana el protocolo** — resultado «Empate». Esperado: 0,1 SOL a stakers
y 0,1 SOL a tesorería (todo a tesorería si nadie tiene staking); C y D no
reciben nada. Real: — · Estado: sin ejecutar

## I. Staking

**I-01 · Stakear** — C stakea parte de su LYNX. Esperado: saldo LYNX baja, staking sube. Real: — · Estado: sin ejecutar
**I-02 · Recompensas de mercados** — se resuelve un mercado con comisión.
Esperado: C ve recompensas pendientes en SOL proporcionales a su parte. Real: — · Estado: sin ejecutar
**I-03 · Cobrar y retirar** — cobrar recompensas y retirar el staking. Esperado:
SOL y LYNX vuelven a la wallet; no se puede retirar más de lo stakeado. Real: — · Estado: sin ejecutar
**I-04 · Recompensas de duelos 1v1** — tras G-05 con staking activo.
Esperado: las recompensas pendientes suben con el 5 % del duelo y se pueden
cobrar (corregido LYNX-002). Real: — · Estado: sin ejecutar

## J. Libro LYNX/SOL

**J-01 · Orden de venta** — C vende LYNX a un precio. Esperado: aparece en el libro; el LYNX sale de su wallet. Real: — · Estado: sin ejecutar
**J-02 · Orden de compra que cruza** — D compra a un precio igual o mayor.
Esperado: se ejecuta al precio de la orden más antigua; D recibe la diferencia si
pagó de más; sin comisión. Real: — · Estado: sin ejecutar
**J-03 · Ejecución parcial** — compra mayor que la venta. Esperado: queda el resto abierto. Real: — · Estado: sin ejecutar
**J-04 · Cancelar** — cancelar ambas. Esperado: se devuelve lo no ejecutado. Real: — · Estado: sin ejecutar

## K. DAO

**K-01 · Crear propuesta** — con A (admin). Esperado: aparece activa. Con C no se puede crear. Real: — · Estado: sin ejecutar
**K-02 · Votar** — C (con staking anterior a la propuesta) vota Sí; D stakea
después y vota. Esperado: C puede (peso = su staking); D no (staking demasiado
reciente); nadie vota dos veces; un solo aviso, no duplicado. Real: — · Estado: sin ejecutar
**K-03 · Finalizar** — al acabar el plazo, el automatismo la cierra como aprobada/rechazada. Real: — · Estado: sin ejecutar

## L. Cartera e historial

**L-01 · Posiciones y cobros** — Cartera muestra cada apuesta con estado
(abierta, ganada, perdida, cobrada) y cantidades correctas. Real: — · Estado: sin ejecutar
**L-02 · Historial de transacciones** — cada operación enlaza al explorador de devnet. Real: — · Estado: sin ejecutar
**L-03 · Sin saldo interno** — en «Mi cuenta», el saldo de SOL y LYNX es el
de tu wallet (compáralo con Phantom) y no hay botones de Depositar ni Retirar.
Real: — · Estado: sin ejecutar

## M. Errores de red y casos límite

**M-01 · Nodo de Solana caído** — desconecta internet y reintenta una apuesta.
Esperado: «No se puede conectar con la red de Solana…»; nada se cobra dos veces. Real: — · Estado: sin ejecutar
**M-02 · Servidor parado** — cierra «LYNX servidor» y navega. Esperado: «No se
puede conectar con el servidor de LYNX»; al volver a arrancarlo, todo se
recupera. Real: — · Estado: sin ejecutar
**M-03 · Doble clic** — pulsa dos veces seguidas «Apostar». Esperado: una sola operación. Real: — · Estado: sin ejecutar
**M-04 · Cerrar la pestaña tras firmar** — firma y cierra la pestaña. Esperado:
al volver, la operación aparece hecha (o no hecha), nunca a medias. Real: — · Estado: sin ejecutar
**M-05 · Móvil** — abre la web en el móvil (misma red) o con el modo móvil del
navegador (F12). Esperado: todo legible y usable. Real: — · Estado: sin ejecutar

## N. Seguridad (comprobaciones de usuario)

**N-01 · Pestaña Administración oculta** — con C, escribe a mano la ruta de
administración. Esperado: acceso denegado. Real: — · Estado: sin ejecutar
**N-02 · Datos de otros** — con C, intenta ver la cartera de D (cambiando la
dirección en la URL si existe). Esperado: no se muestran datos privados. Real: — · Estado: sin ejecutar
**N-03 · Mensaje de firma** — al entrar, lee el mensaje que pide Phantom.
Esperado: dice claramente qué firmas y no es una transacción. Real: — · Estado: sin ejecutar
**N-04 · Lo que firmas en Administración** — comprueba que el mercado y el
resultado coinciden con lo que ves. Real: — · Estado: sin ejecutar
**N-05 · Sesión robada** — cierra sesión y pulsa «Atrás» en el navegador.
Esperado: no recuperas la sesión. Real: — · Estado: sin ejecutar

## O. Usuarios simultáneos

**O-01 · Dos usuarios a la vez** — C y D (dos navegadores) apuestan al mismo
mercado a la vez. Esperado: ambos aparecen, el bote suma bien en las dos
pantallas sin recargar. Real: — · Estado: sin ejecutar
**O-02 · Aceptar el mismo duelo a la vez** — C y D intentan aceptar el mismo
duelo de A a la vez. Esperado: solo uno lo consigue; el otro recibe un error
claro y no pierde dinero. Real: — · Estado: sin ejecutar

## P. Límites de exposición

**P-01 · Sin límites no se puede apostar** — antes del paso 6 de la
preparación (o en una red recién desplegada), intenta apostar. Esperado: la
operación se rechaza. Después, A crea los límites y la apuesta funciona.
Real: — · Estado: sin ejecutar

**P-02 · Límite por wallet** — con límite por wallet de 2 SOL, C apuesta 1,5
SOL al Sí y luego otros 1 SOL al Sí. Esperado: la segunda se rechaza con el
mensaje «supera el máximo que una wallet puede tener…». Igual al crear un duelo
de 3 SOL. Real: — · Estado: sin ejecutar

**P-03 · Límite por mercado y total** — baja (con P-04) el límite por mercado a
algo pequeño y apuesta por encima. Esperado: «Este mercado ha llegado a su bote
máximo». En Administración, «En juego ahora» sube al apostar y baja al
resolverse el mercado o liquidarse el duelo. Real: — · Estado: sin ejecutar

**P-04 · Cambiar límites con las dos wallets** — A propone nuevas cifras; B
las aprueba; espera 1 hora. Esperado: el servidor las aplica solo (o «Aplicar
ya» en el panel) y el panel muestra las nuevas cifras. A no puede aprobar su
propia propuesta; A puede retirarla antes. Real: — · Estado: sin ejecutar

## Q. Venta de la reserva del libro (tesorería)

**Q-01 · Poner a la venta la reserva** — conecta en Phantom la wallet de
tesorería (en devnet es la del desplegador) → Libro LYNX/SOL → Vender → marca
«Vender desde la reserva del libro» → orden a 1 SOL por LYNX. Esperado: la orden
aparece en el libro y el LYNX sale de la reserva (no de la cuenta normal de la
tesorería). Con cualquier otra wallet, la casilla no aparece.
Real: — · Estado: sin ejecutar

