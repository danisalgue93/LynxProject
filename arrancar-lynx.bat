@echo off
rem ============================================================================
rem  Arranca LYNX para probar en este ordenador (red de pruebas de Solana).
rem  Doble clic y listo. Abre dos ventanas (servidor y web) y luego el navegador.
rem  Para pararlo todo, cierra esas dos ventanas.
rem ============================================================================
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title LYNX - arranque

echo.
echo  Arrancando LYNX...
echo.

rem --- 1. Base de datos (PostgreSQL, arranca sola con Windows) ----------------
sc query postgresql-x64-17 | find "RUNNING" >nul
if errorlevel 1 (
  echo  [!] La base de datos PostgreSQL no esta en marcha. Intento arrancarla...
  net start postgresql-x64-17 >nul 2>&1
  sc query postgresql-x64-17 | find "RUNNING" >nul
  if errorlevel 1 (
    echo  [X] No se ha podido arrancar. Abre "Servicios" de Windows y arranca
    echo      "postgresql-x64-17", o ejecuta este archivo como administrador.
    pause
    exit /b 1
  )
)
echo  [OK] Base de datos en marcha.

rem --- 2. Node.js ---------------------------------------------------------------
where npm >nul 2>&1
if errorlevel 1 (
  echo  [X] No se encuentra Node.js ^(npm^). Instalalo o revisa el PATH.
  pause
  exit /b 1
)

rem --- 3. Servidor (puerto 4000): API, lectura de la cadena y pagos automaticos --
netstat -ano | findstr /r /c:":4000 .*LISTENING" >nul
if not errorlevel 1 (
  echo  [OK] El servidor ya estaba en marcha.
) else (
  if not exist "backend\node_modules" (
    echo  Instalando lo que necesita el servidor ^(solo la primera vez^)...
    pushd backend && call npm install && popd
  )
  if not exist "backend\node_modules\.prisma\client" (
    pushd backend && call npm run prisma:generate && popd
  )
  start "LYNX servidor (no cerrar)" /D "%~dp0backend" cmd /k npm run dev
  echo  [OK] Servidor arrancando en otra ventana.
)

rem --- 4. Web (puerto 3000) -----------------------------------------------------
netstat -ano | findstr /r /c:":3000 .*LISTENING" >nul
if not errorlevel 1 (
  echo  [OK] La web ya estaba en marcha.
) else (
  if not exist "frontend\node_modules" (
    echo  Instalando lo que necesita la web ^(solo la primera vez^)...
    pushd frontend && call npm install && popd
  )
  set VITE_API_URL=http://localhost:4000
  set VITE_PROGRAM_ID=CiKuW8r71WnTLkGAKvFyYhtV2UhuJ4j8swDPDc8PEXvu
  set VITE_SOLANA_NETWORK=devnet
  start "LYNX web (no cerrar)" /D "%~dp0frontend" cmd /k npm run dev
  echo  [OK] Web arrancando en otra ventana.
)

rem --- 5. Esperar a que respondan y abrir el navegador ---------------------------
echo.
echo  Esperando a que todo responda...
set /a intentos=0
:esperar
set /a intentos+=1
timeout /t 2 /nobreak >nul
curl -s -o nul http://localhost:4000/api/health || goto reintentar
curl -s -o nul http://localhost:3000/ || goto reintentar
goto listo
:reintentar
if %intentos% lss 60 goto esperar
echo  [!] Tarda mas de lo normal. Mira las ventanas "LYNX servidor" y "LYNX web" por si hay algun error.
pause
exit /b 1

:listo
echo.
echo  ============================================
echo   LYNX listo:  http://localhost:3000
echo  ============================================
start "" http://localhost:3000
timeout /t 5 >nul
exit /b 0
