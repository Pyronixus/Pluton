@echo off
setlocal

set "PLUTON_HOME=%LOCALAPPDATA%\Pluton"
set "DATA_DIR=%PLUTON_HOME%\data"
set "VAULT_PATH=%PLUTON_HOME%\vault"
set "ALLOWED_ROOTS=%USERPROFILE%"
set "HOST=127.0.0.1"
set "TRUST_PROXY=false"
set "NODE_ENV=production"

if not exist "%DATA_DIR%" mkdir "%DATA_DIR%"
if not exist "%VAULT_PATH%" (
  mkdir "%VAULT_PATH%"
  xcopy "%~dp0sample-vault\*" "%VAULT_PATH%\" /E /I /Q /Y >nul
)

start "Pluton server - close this window to stop" "%~dp0runtime\node.exe" "%~dp0server\dist\index.js"
powershell -NoProfile -Command "$ErrorActionPreference = 'Stop'; for ($i = 0; $i -lt 60; $i++) { try { $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/healthz' -TimeoutSec 1; if ($health.ok) { Start-Process 'http://127.0.0.1:8787'; exit 0 } } catch [System.Net.WebException] { }; Start-Sleep -Seconds 1 }; Write-Error 'Pluton did not become ready. Check the Pluton server window for errors.'; exit 1"
if errorlevel 1 pause
