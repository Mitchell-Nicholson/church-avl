@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Please install Node.js first: https://nodejs.org ^(choose LTS^) & pause & exit /b 1)
node update.js & node server.js & pause & exit /b
