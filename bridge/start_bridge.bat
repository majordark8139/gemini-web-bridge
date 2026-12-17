@echo off
title Gemini Web Bridge Server
cd /d "%~dp0"
echo Starting Gemini Web Bridge on http://127.0.0.1:8766 ...
echo Keep this window open while using the Firefox Gemini Web Bridge.
echo.
py "%~dp0bridge_server.py"
echo.
echo Bridge server exited. Press any key to close.
pause >nul
