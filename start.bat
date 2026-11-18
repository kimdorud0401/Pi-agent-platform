@echo off
rem Single-node start (Windows): every service on this PC. Settings: single-node.env (created on first run).
rem usage: start.bat [settings file]
cd /d "%~dp0"
where node >nul 2>nul || (echo node not found: install Node.js 22.19 or later & exit /b 1)
if not exist node_modules (echo node_modules missing: run npm.cmd ci first & exit /b 1)
node tools\single-node.mjs %*
