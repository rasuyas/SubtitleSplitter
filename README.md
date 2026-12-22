# Subtitle Splitter

A Premiere Pro panel that splits long captions into short ones, timed to the speech.

## You need

- Premiere Pro 15.0 or later, on Windows
- Python 3.10 or later, with `pip install numpy faster-whisper`
- [ffmpeg](https://ffmpeg.org/download.html) on your `PATH`

## Install

1. Download this repository and run `install_windows.bat`.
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
