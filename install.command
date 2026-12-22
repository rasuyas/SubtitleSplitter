#!/bin/bash
# macOS version of install_windows.bat
pause() { [ -t 0 ] && read -r -n 1 -s -p "Press any key to close." && echo; }
failed() { echo; echo "Install failed."; pause; exit 1; }

SRC="$(cd "$(dirname "$0")" && pwd)" || failed
DEST="$HOME/Library/Application Support/Adobe/CEP/extensions/SubtitleSplitter"
VENV="$HOME/Library/Application Support/SubtitleSplitter/venv"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

echo "Copying the panel to \"$DEST\""
mkdir -p "$DEST" || failed
(cd "$SRC" && rsync -a --exclude __pycache__ LICENSE CSXS client host python "$DEST/") || failed

echo "Allowing unsigned CEP extensions"
for v in 9 10 11 12 13 14; do
  defaults write "com.adobe.CSXS.$v" PlayerDebugMode -string 1 || failed
done

echo "Installing numpy and faster-whisper"
# own environment: Homebrew's Python refuses a plain pip install; rebuild it only if it does not work
packages() { "$VENV/bin/python" -m pip install --only-binary=:all: numpy faster-whisper && "$VENV/bin/python" -c "import numpy, faster_whisper"; }
ok=
[ -x "$VENV/bin/python" ] && packages && ok=1
# the newest Python often has no ready-made packages yet, so try each one that is installed
for py in python3.14 python3.13 python3.12 python3.11 python3.10 python3; do
  [ -n "$ok" ] && break
  "$py" -c "import sys; sys.exit(sys.version_info < (3, 10))" 2>/dev/null || continue
  echo "Trying $("$py" --version)"
  "$py" -m venv --clear "$VENV" && packages && ok=1
done
if [ -z "$ok" ]; then
  echo "ERROR: could not install numpy and faster-whisper (see any messages above)."
  echo "Check your internet connection, run: brew install python@3.12   and then run this again."
  failed
fi

command -v ffmpeg >/dev/null || echo "WARNING: ffmpeg was not found. Install it (brew install ffmpeg), or set its location in the panel's gear menu."

echo
echo "Done. Restart Premiere Pro and open Window > Extensions > Subtitle Splitter."
pause
exit 0
