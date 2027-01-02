<img src="assets/icon.png" width="96" alt="">

# Cropfold

Called Cropmark up to version 0.3. Installing Cropfold replaces it and keeps its settings.

Screenshots and screen recordings for Windows: capture, draw, copy, pin. Runs from the tray.

## Install

Download [Cropfold-Setup.exe](https://github.com/BeqaGiorgadze/cropfold/releases/latest/download/Cropfold-Setup.exe) and run it. Needs 64-bit Windows 10 or 11.
Windows may say it protected your PC, because the app is not code-signed: choose **More info**, then **Run anyway**.

After that it updates itself: new versions download in the background, and a message in the corner offers **Update now**.

## Shortcuts

| Where | Keys | Does |
| --- | --- | --- |
| Anywhere | `PrtSc` or `Alt+Q` | Capture. The bar has **Screenshot** and **Video** on top and the tools of the chosen one under them. Switch any time, also after picking an area: click, or press `Tab` |
| Anywhere | `Ctrl+PrtSc` | Copy the whole screen |
| Anywhere | `Alt+Shift+R` | The same, opened on **Video**. Pick an area, then press again to start, and again to stop |
| Capturing | drag / click | Select an area / snap to a window |
| Capturing | hold `Alt`, click | Snap to the object under the pointer: a video, picture, button or panel. Scroll for a larger or smaller one |
| Capturing | `L` | Select the last area again |
| Capturing | `C` (before selecting) | Copy the colour under the pointer |
| Selected | `Enter` or double-click | Copy |
| Selected | `Ctrl+Shift+C` | Copy a file path, for terminals and Claude Code |
| Selected | `Ctrl+S`, `Ctrl+P` | Save, pin on screen |
| Selected | arrows, `Shift`, `Ctrl` | Move by 1 px, by 10 px, resize |
| Preview card | drag right | Dismiss it |
| Preview card | drag the picture up, down or left | Drop the file into another app |
| Drawing | `A L R O P H T N B` | Arrow, line, box, circle, pen, highlight, text, number, blur |
| Drawing | `X` | Cut out: circle or paint over an object, everything else turns transparent. `Alt` removes |
| Drawing | `V`, `Delete` | Select and move a drawing, delete it |
| Recording | `Alt+1` to `Alt+8` | Draw: arrow, line, box, circle, pen, highlighter, text, number. The same keys again, or `Alt+0`, give the mouse back |
| Recording | `Alt+9` | Highlight an object: click it or drag a box, and the rest goes dim. `Esc`, a right click or `Alt+9` turns it off |
| Recording | right click, `Alt+Backspace` | Remove the last drawing. `Alt+Backspace` also works while you use the mouse |
| Recording | `Alt+Shift+P`, `Alt+Delete` | Pause, remove all drawings |

## Recording

Drawings are part of the video, the controls are not. Turn on the microphone, the computer's sound and the camera in the bar before you start.
Videos are MP4 (H.264, 30 or 60 frames a second). Ones you did not save stay for 30 days: right-click the tray icon, **Recent recordings**.

Nothing is saved to your folders until you press Save. Save puts files on the desktop; change that in Settings.
The 30 newest captures stay in a private cache, for dragging out and copied file paths, for up to a week.

## Publishing an update

Push to `main`. GitHub builds the installer and publishes it as a release, and every installed copy offers it within about an hour.
The last number of the version goes up by itself. For a bigger step, change `version` in `package.json`.
Changes to only `.md` files do not publish anything.

## Working on it

Needs Node 22 or newer.

    npm install
    npm start          run it
    npm run build      make dist/Cropfold-Setup.exe

- `src/main/main.js`: tray, shortcuts, windows, files
- `src/main/native.js`: screen capture and window detection through Win32
- `src/main/updates.js`, `src/ui/news.*`: automatic updates and their message
- `src/main/objects.js`, `objects-helper.js`: which objects are under the pointer, through Windows UI Automation, in a process of its own
- `src/main/recorder.js`: the windows, shortcuts and file of a recording
- `src/ui/recbar.js`: the recording controls, and making the video
- `src/ui/ink.js`: drawing on the live screen
- `src/ui/overlay.js`: selecting an area
- `src/ui/lib/snap.js`: choosing the object to outline, and finding edges in the picture
- `src/ui/lib/annotate.js`: drawing tools
- `src/ui/lib/cutout.js`, `cutout-worker.js`: cutting out objects
- `scripts/`: generators for the icons. The app icons come from `assets/logo.png`

Up to version 0.4.1 there was also an editor with backgrounds and device frames. Its code is in the history, at the tag `v0.4.1`.

Cut out runs MobileSAM (Apache 2.0) through ONNX Runtime Web (MIT), on this computer.

Videos are written by [Mediabunny](https://mediabunny.dev) (MPL 2.0).

Icons: Lucide (ISC). Fonts: Instrument Sans and Geist Mono (OFL).
