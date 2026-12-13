@echo off
title Edyx
cd /d "%~dp0"
echo Atualizando o Edyx...
git pull --quiet 2>nul
call npm install --no-audit --no-fund --loglevel=error
echo Abrindo o Edyx no navegador. Deixe esta janela aberta enquanto usa o app.
call npm run dev -- --open
pause
