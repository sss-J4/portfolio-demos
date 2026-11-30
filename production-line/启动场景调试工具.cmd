@echo off
setlocal EnableExtensions EnableDelayedExpansion

cd /d "%~dp0"
set "HOST=127.0.0.1"
if not defined PORT set "PORT=8765"
set "URL=http://%HOST%:%PORT%/scene-tool/"
set "PORT_SCAN_FILE=%TEMP%\scene-tool-port-%PORT%.tmp"

rem Reuse an existing service if the port is already listening.
netstat -ano -p tcp > "%PORT_SCAN_FILE%" 2>nul
findstr /r /c:":%PORT% .*LISTENING" "%PORT_SCAN_FILE%" >nul 2>&1
set "PORT_SCAN_RESULT=%ERRORLEVEL%"
del /q "%PORT_SCAN_FILE%" >nul 2>&1
if "%PORT_SCAN_RESULT%"=="0" (
    echo [INFO] Port %PORT% is already listening. Reusing the existing service.
    start "" "%URL%"
    endlocal
    exit /b 0
)

rem Prefer regular Python 3.13, then the bundled runtime, then PATH.
set "PYTHON_EXE=%LocalAppData%\Programs\Python\Python313\python.exe"
if not exist "%PYTHON_EXE%" set "PYTHON_EXE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe"
if not exist "%PYTHON_EXE%" set "PYTHON_EXE="
if not defined PYTHON_EXE (
    for /f "delims=" %%P in ('where python 2^>nul') do if not defined PYTHON_EXE set "PYTHON_EXE=%%P"
)

if not defined PYTHON_EXE (
    echo [ERROR] Python was not found. Install Python 3 or add it to PATH.
    pause
    endlocal
    exit /b 1
)

"%PYTHON_EXE%" -c "import http.server" >nul 2>&1
if errorlevel 1 (
    echo [ERROR] The selected Python does not provide http.server:
    echo %PYTHON_EXE%
    pause
    endlocal
    exit /b 1
)

echo [INFO] Starting scene service with: %PYTHON_EXE%
start "Scene Service" /min "%PYTHON_EXE%" -m http.server %PORT% --bind %HOST%

rem Wait up to 10 seconds for the port to become ready.
for /l %%I in (1,1,10) do (
    netstat -ano -p tcp > "%PORT_SCAN_FILE%" 2>nul
    findstr /r /c:":%PORT% .*LISTENING" "%PORT_SCAN_FILE%" >nul 2>&1
    set "PORT_SCAN_RESULT=%ERRORLEVEL%"
    del /q "%PORT_SCAN_FILE%" >nul 2>&1
    if "!PORT_SCAN_RESULT!"=="0" goto server_ready
    ping 127.0.0.1 -n 2 >nul
)

echo [ERROR] The scene service did not start on port %PORT%.
echo Check whether another program is using it: netstat -ano ^| findstr :%PORT%
pause
endlocal
exit /b 1

:server_ready
echo [OK] Scene service is ready: %URL%
start "" "%URL%"
endlocal
exit /b 0
