# Subtitle Splitter (Premiere Pro CEP Panel)

Requires Premiere Pro 15.0 or later.

Splits selected timeline captions into balanced cues or 2-line breaks obeying **Max words** and **Max letters**, with word-accurate timing from your local cached Whisper model (`faster-whisper`) or audio voiced/syllable fallback.

## Requirements
- Python 3.10+ with `numpy` and `faster-whisper` (already shared with WhisperCaptions / KaraokeCaptions)
- `ffmpeg` on `PATH` (or set path under Setup)

## Install
1. Run `install_windows.bat` (copies plugin to `%APPDATA%\Adobe\CEP\extensions\SubtitleSplitter` and enables CSXS debug mode).
2. Restart Premiere Pro -> **Window > Extensions > Subtitle Splitter**.

## Usage
Mute music tracks before scanning if you turn Whisper off: loudness timing cannot tell music from speech.
Clips that are not at 100% speed get even timing, unless the speech is matched on another track.

1. Open your sequence and click **Scan active sequence**.
2. Export your caption track via **File > Export > Captions... (SRT)** and load it in the panel.
3. Choose scope (**All cues**, **Selected clip(s)**, or **In–Out**) and fine-tune individual cue checkboxes if needed.
4. Set **Max words / line**, **Max letters / line**, and **Lines per cue** (`1 line` = split into separate timed cues, `2 lines` = wrap 2 lines with line break, then split).
5. Click **Split & Create Caption Track** (imports the split SRT and adds a new Caption Track on your sequence) or **Split & Save SRT only**. The new SRT is saved next to the one you loaded, unless you set an output folder under Setup.

## Tests
```
python tests/test_engine.py
node tests/panel.test.js
```
