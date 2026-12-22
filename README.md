# Subtitle Splitter

A Premiere Pro panel that splits long captions into short ones, timed to the speech.

## You need

- Premiere Pro 15.0 or later, on Windows or macOS (not tested on a real Mac yet)
- Python 3.10 or later. On Windows, also run `pip install numpy faster-whisper`; the macOS installer does it for you
- [ffmpeg](https://ffmpeg.org/download.html) on your `PATH`

On macOS, [Homebrew](https://brew.sh) installs both: `brew install python@3.12 ffmpeg`

## Install

1. Download this repository and run the installer:
   - **Windows:** `install_windows.bat`
   - **macOS:** run `bash install.command` in Terminal from the downloaded folder. It puts the Python packages in their own environment at `~/Library/Application Support/SubtitleSplitter/venv`, which the panel uses by default.
2. Restart Premiere Pro.
3. Open **Window > Extensions > Subtitle Splitter**.

The installer turns on Adobe's `PlayerDebugMode`, because this panel is not signed. Premiere will then load any unsigned panel in your extensions folder, so only install panels you trust.

## Use

1. Export your captions as SRT: **File > Export > Captions...**
2. Open the sequence and click **Scan active sequence**.
3. Load the SRT and choose which captions to split.
4. Set the maximum words and letters per line.
5. Click **Split & Create Caption Track**, or **Split & Save SRT only**.

Your original SRT is not changed. The new one is saved next to it, unless you choose another folder with the gear button.

## Good to know

- Whisper must already be downloaded. To let the panel download it, turn off **Cached local only**.
- If you turn Whisper off, mute music tracks and scan again. The panel cannot tell music from speech without it.
- Clips not at 100% speed usually get evenly spread timing.
- Captions that are split or re-wrapped lose italics and other styling.

## Tests

The tests need Node.js, but not Premiere.

```
python tests/test_engine.py
node tests/panel.test.js
```

## License

[Apache License 2.0](LICENSE). Copyright 2026 Rasuyas.
