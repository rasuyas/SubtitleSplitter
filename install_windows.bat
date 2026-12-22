@echo off
setlocal
set "SRC=%~dp0"
set "DEST=%APPDATA%\Adobe\CEP\extensions\SubtitleSplitter"

if not exist "%SRC%python\split_engine.py" (
  echo Run this from the SubtitleSplitter folder.
  pause
  exit /b 1
)

echo Installing Subtitle Splitter to %DEST%
if /i not "%SRC%"=="%DEST%\" (
  xcopy "%SRC%*" "%DEST%\" /E /I /Y /Q >nul || (
    echo Copy failed. Close Premiere Pro and try again.
    pause
    exit /b 1
  )
)
for %%V in (9 10 11 12 13 14) do reg add "HKCU\Software\Adobe\CSXS.%%V" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul
echo.
echo Done. Restart Premiere Pro, then open Window ^> Extensions ^> Subtitle Splitter.
pause
