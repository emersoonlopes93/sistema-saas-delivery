@echo off
setlocal
cd /d "%~dp0"

set "TARGET=%~1"
if "%TARGET%"=="" (
  echo ================================================
  echo   PedeHub - Gerador de APKs Android (DEV)
  echo ================================================
  echo   1 - Gerar ambos ^(Entregador + Gestor^)
  echo   2 - Apenas PedeHub Entregador ^(driver-mobile^)
  echo   3 - Apenas PedeHub Gestor ^(merchant-mobile^)
  echo.
  set /p CHOICE="Escolha uma opcao [1]: "
  if "%CHOICE%"=="" set "CHOICE=1"
  if "%CHOICE%"=="1" set "TARGET=all"
  if "%CHOICE%"=="2" set "TARGET=driver"
  if "%CHOICE%"=="3" set "TARGET=merchant"
)

if "%TARGET%"=="" set "TARGET=all"

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\build-apks.ps1" -Target %TARGET% -Environment dev
set "EXIT_CODE=%ERRORLEVEL%"

echo.
if %EXIT_CODE% NEQ 0 (
  echo [ERRO] Falha ao gerar APK ^(codigo %EXIT_CODE%^).
) else (
  echo [OK] Processo concluido com sucesso!
)

if "%~1"=="" pause
exit /b %EXIT_CODE%
