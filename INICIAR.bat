@echo off
chcp 65001 >nul
title Sistema de Pedidos - Bordado e Estampa (MVP)
echo Iniciando Sistema de Ordens de Servico...
start "" http://localhost:3000
node server.js
pause
