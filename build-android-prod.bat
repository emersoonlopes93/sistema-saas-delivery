@echo off
setlocal
cd /d "%~dp0"

set "BUILD_TYPE=%~1"
if "%BUILD_TYPE%"=="" (
  echo ================================================
  echo   PedeHub Gestor - Gerador de APK Android ^(PROD^)
  echo ================================================
  echo   1 - PROD Debug   ^(homologacao / testes internos^)
  echo   2 - PROD Release ^(requer keystore configurado^)
  echo.
  set /p CHOICE="Escolha uma opcao [1]: "
  if "%CHOICE%"=="" set "CHOICE=1"
  if "%CHOICE%"=="1" set "BUILD_TYPE=debug"
  if "%CHOICE%"=="2" set "BUILD_TYPE=release"
)

if "%BUILD_TYPE%"=="" set "BUILD_TYPE=debug"

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0apps\merchant-mobile\scripts\build-android-prod.ps1" -BuildType %BUILD_TYPE%
set "EXIT_CODE=%ERRORLEVEL%"

echo.
if %EXIT_CODE% NEQ 0 (
  echo [ERRO] Falha ao gerar APK PROD ^(codigo %EXIT_CODE%^).
) else (
  echo [OK] APK PROD gerado com sucesso!
)

if "%~1"=="" pause
exit /b %EXIT_CODE%
