@echo off
title Edyx
cd /d "%~dp0"
echo Atualizando o Edyx...
git pull --quiet 2>nul
if not exist node_modules (
  echo Instalando pela primeira vez, aguarde...
  call npm install
)
echo Abrindo o Edyx no navegador. Deixe esta janela aberta enquanto usa o app.
call npm run dev -- --open
pause
