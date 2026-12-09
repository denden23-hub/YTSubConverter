# MediaShift: browser-based MP3 / MP4 converter

A static website that converts video or audio files **from your own device** to
MP3 or MP4, entirely in the browser using [ffmpeg.wasm](https://ffmpegwasm.netlify.app/).
Files are never uploaded anywhere. This site does not download media from
YouTube or any other website.

## Features

- Drag & drop or browse for a file (MP4, MOV, MKV, WEBM, AVI, FLV, WMV, WAV, M4A, OGG, FLAC, …)
- **MP3**: 128 / 192 / 256 / 320 kbps
- **MP4** (H.264 + AAC): Fast (repackage MP4/MOV without re-encoding), High, Balanced, or Small (720p max)
- Progress bar, cancel, preview player and a Download button

## Run locally

Any static file server works, for example:

```sh
cd web
python3 -m http.server 8000
# open http://localhost:8000
```

(Opening `index.html` straight from disk won't work, because browsers block
ES modules and workers on `file://` URLs.)

## Deploy to GitHub Pages

The workflow in `.github/workflows/pages.yml` publishes this folder whenever
`web/` changes on `master`. Enable it once under
**Settings → Pages → Build and deployment → Source: GitHub Actions**.

## How it works

- `vendor/ffmpeg` and `vendor/util` are the unmodified ESM builds of
  `@ffmpeg/ffmpeg@0.12.15` and `@ffmpeg/util@0.12.2` (MIT). They are
  self-hosted so the Web Worker is same-origin.
- The FFmpeg core (`@ffmpeg/core@0.12.10`, ~30 MB) is fetched from unpkg on
  first use, with jsDelivr as a fallback, and cached by the browser. It's the
  single-threaded build, so no special COOP/COEP headers are needed.
