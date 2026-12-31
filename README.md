<img src="assets/icon.png" width="96" alt="">

# Cropfold

Called Cropmark up to version 0.3. Installing Cropfold replaces it and keeps its settings.

Screenshots for Windows: capture, copy, dress up, pin. Runs from the tray.

## Install

Download [Cropfold-Setup.exe](https://github.com/BeqaGiorgadze/cropfold/releases/latest/download/Cropfold-Setup.exe) and run it. Needs 64-bit Windows 10 or 11.
Windows may say it protected your PC, because the app is not code-signed: choose **More info**, then **Run anyway**.

After that it updates itself: new versions download in the background, and a message in the corner offers **Update now**.

## Shortcuts

| Where | Keys | Does |
| --- | --- | --- |
| Anywhere | `PrtSc` or `Alt+Q` | Capture an area |
| Anywhere | `Ctrl+PrtSc` | Copy the whole screen |
| Capturing | drag / click | Select an area / snap to a window |
| Capturing | hold `Alt`, click | Snap to the object under the pointer: a video, picture, button or panel. Scroll for a larger or smaller one |
| Capturing | `L` | Select the last area again |
| Capturing | `C` (before selecting) | Copy the colour under the pointer |
| Selected | `Enter` or double-click | Copy |
| Selected | `Shift+Enter` | Copy with your last background and frame |
| Selected | `Ctrl+Shift+C` | Copy a file path, for terminals and Claude Code |
| Selected | `E` | Open in the editor |
| Selected | `Ctrl+S`, `Ctrl+P` | Save, pin on screen |
| Selected | arrows, `Shift`, `Ctrl` | Move by 1 px, by 10 px, resize |
| Preview card | drag right | Dismiss it |
| Preview card | drag the picture up, down or left | Drop the file into another app |
| Drawing | `A L R O P H T N B` | Arrow, line, box, circle, pen, highlight, text, number, blur |
| Drawing | `X` | Cut out: circle or paint over an object, everything else turns transparent. `Alt` removes |
| Drawing | `V`, `Delete` | Select and move a drawing, delete it |

Nothing is saved to your folders until you press Save. Save puts files on the desktop; change that in Settings.
The 30 newest captures stay in a private cache for the editor's recent strip, for up to a week.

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
- `src/ui/overlay.js`: selecting an area
- `src/ui/lib/snap.js`: choosing the object to outline, and finding edges in the picture
- `src/ui/editor.js`: the editor
- `src/ui/lib/compose.js`: backgrounds, frames, tilt, export
- `src/ui/lib/annotate.js`: drawing tools
- `src/ui/lib/cutout.js`, `cutout-worker.js`: cutting out objects
- `scripts/`: generators for the backgrounds and icons. The app icons come from `assets/logo.png`

Cut out runs MobileSAM (Apache 2.0) through ONNX Runtime Web (MIT), on this computer.

Icons: Lucide (ISC). Fonts: Instrument Sans and Geist Mono (OFL).
