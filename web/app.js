import { FFmpeg } from "./vendor/ffmpeg/index.js";
import { fetchFile, toBlobURL } from "./vendor/util/index.js";

// The FFmpeg core (~30 MB of WebAssembly) is loaded from a CDN on first use.
// This is the single-threaded build, so it works on plain static hosts such as
// GitHub Pages that can't send the COOP/COEP headers multi-threading needs.
const CORE_VERSION = "0.12.10";
const CORE_CDNS = [
  `https://unpkg.com/@ffmpeg/core@${CORE_VERSION}/dist/esm`,
  `https://cdn.jsdelivr.net/npm/@ffmpeg/core@${CORE_VERSION}/dist/esm`,
];

const MP4_PRESETS = {
  high: { crf: 20 },
  balanced: { crf: 26 },
  small: { crf: 28, maxHeight: 720 },
};

const $ = (id) => document.getElementById(id);
const els = {
  drop: $("drop"), file: $("file"), fileRow: $("fileRow"), fileName: $("fileName"), fileSize: $("fileSize"),
  changeFile: $("changeFile"), options: $("options"), bitrate: $("bitrate"), quality: $("quality"),
  convert: $("convert"), convertLabel: $("convertLabel"), progress: $("progress"), status: $("status"),
  percent: $("percent"), barFill: $("barFill"), cancel: $("cancel"), result: $("result"),
  resultName: $("resultName"), resultSize: $("resultSize"), previewAudio: $("previewAudio"),
  previewVideo: $("previewVideo"), download: $("download"), again: $("again"), error: $("error"), log: $("log"),
};

let ffmpeg = null;
let loaded = false;
let selectedFile = null;
let format = "mp3";
let resultUrl = null;
let durationSec = 0;
let busy = false;

/* ---------- helpers ---------- */

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
}

function parseTime(str) {
  const m = /(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(str);
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0;
}

function baseName(name) {
  const dot = name.lastIndexOf(".");
  return (dot > 0 ? name.slice(0, dot) : name).replace(/[\\/:*?"<>|]+/g, "_") || "converted";
}

function extOf(name) {
  const m = /\.([a-z0-9]{1,5})$/i.exec(name);
  return m ? m[1].toLowerCase() : "bin";
}

function log(line) {
  els.log.textContent += line + "\n";
  els.log.scrollTop = els.log.scrollHeight;
}

function show(el, visible = true) { el.classList.toggle("hidden", !visible); }

function setProgress(fraction, label) {
  const bar = els.barFill.parentElement;
  if (fraction == null || Number.isNaN(fraction)) {
    bar.classList.add("indeterminate");
    els.percent.textContent = "";
  } else {
    bar.classList.remove("indeterminate");
    const pct = Math.max(0, Math.min(100, Math.round(fraction * 100)));
    els.barFill.style.width = pct + "%";
    els.percent.textContent = pct + "%";
  }
  if (label) els.status.textContent = label;
}

function showError(msg) {
  els.error.textContent = msg;
  show(els.error, true);
}

function updateConvertButton() {
  els.convert.disabled = !selectedFile || busy;
  els.convertLabel.textContent = selectedFile ? `Convert to ${format.toUpperCase()}` : "Choose a file to start";
}

/* ---------- FFmpeg ---------- */

async function loadFFmpeg() {
  if (loaded) return;
  ffmpeg = new FFmpeg();
  ffmpeg.on("log", ({ message }) => {
    log(message);
    if (!durationSec) {
      const d = /Duration:\s*(\d+:\d+:\d+(?:\.\d+)?)/.exec(message);
      if (d) durationSec = parseTime(d[1]);
    }
    const t = /time=\s*(\d+:\d+:\d+(?:\.\d+)?)/.exec(message);
    if (t && durationSec) setProgress(parseTime(t[1]) / durationSec, "Converting…");
  });

  let lastErr;
  for (const base of CORE_CDNS) {
    try {
      setProgress(0, "Downloading converter engine (first time only)…");
      const coreURL = await toBlobURL(`${base}/ffmpeg-core.js`, "text/javascript");
      const wasmURL = await toBlobURL(`${base}/ffmpeg-core.wasm`, "application/wasm", true, ({ received, total }) => {
        if (total > 0) setProgress(received / total, `Downloading converter engine… ${formatBytes(received)} of ${formatBytes(total)}`);
        else setProgress(null, `Downloading converter engine… ${formatBytes(received)}`);
      });
      setProgress(null, "Starting converter engine…");
      await ffmpeg.load({ coreURL, wasmURL });
      loaded = true;
      return;
    } catch (err) {
      lastErr = err;
      log(`Could not load engine from ${base}: ${err?.message || err}`);
    }
  }
  ffmpeg = null;
  throw new Error("Couldn't download the converter engine. Check your internet connection and try again.");
}

function buildArgs(input, output, mode) {
  if (format === "mp3") {
    return ["-i", input, "-vn", "-c:a", "libmp3lame", "-b:a", els.bitrate.value, "-id3v2_version", "3", output];
  }
  if (mode === "copy") {
    return ["-i", input, "-map", "0:v:0?", "-map", "0:a:0?", "-c", "copy", "-movflags", "+faststart", output];
  }
  const preset = MP4_PRESETS[mode] || MP4_PRESETS.high;
  const args = ["-i", input, "-map", "0:v:0?", "-map", "0:a:0?",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", String(preset.crf), "-pix_fmt", "yuv420p"];
  if (preset.maxHeight) args.push("-vf", `scale=-2:'min(${preset.maxHeight},ih)'`);
  args.push("-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", output);
  return args;
}

async function runConversion(input, output, mode) {
  durationSec = 0;
  setProgress(0, mode === "copy" ? "Repackaging video…" : "Converting…");
  log(`\n> ffmpeg ${buildArgs(input, output, mode).join(" ")}`);
  const code = await ffmpeg.exec(buildArgs(input, output, mode));
  if (code !== 0) throw new Error(`ffmpeg exited with code ${code}`);
  return ffmpeg.readFile(output);
}

async function convert() {
  if (!selectedFile || busy) return;
  busy = true;
  updateConvertButton();
  show(els.error, false);
  show(els.result, false);
  show(els.progress, true);
  els.options.style.pointerEvents = "none";
  els.options.style.opacity = "0.6";

  const input = `input.${extOf(selectedFile.name)}`;
  const output = `output.${format}`;
  const outName = `${baseName(selectedFile.name)}.${format}`;

  try {
    await loadFFmpeg();
    setProgress(null, "Reading your file…");
    await ffmpeg.writeFile(input, await fetchFile(selectedFile));

    let data;
    const quality = els.quality.value;
    // "Fast" only repackages files that are already MP4/MOV, whose streams are
    // nearly always MP4-friendly. Anything else gets re-encoded so it plays everywhere.
    if (format === "mp4" && quality === "fast" && /^(mp4|m4v|mov)$/.test(extOf(selectedFile.name))) {
      try {
        data = await runConversion(input, output, "copy");
      } catch (err) {
        log("Stream copy isn't possible for this file, re-encoding instead…");
        data = await runConversion(input, output, "high");
      }
    } else {
      data = await runConversion(input, output, format === "mp4" ? (quality === "fast" ? "high" : quality) : null);
    }

    if (!data || !data.length) throw new Error("The converted file is empty.");
    setProgress(1, "Done");
    showResult(data, outName);

    await ffmpeg.deleteFile(input).catch(() => {});
    await ffmpeg.deleteFile(output).catch(() => {});
  } catch (err) {
    if (err?.message === "called FFmpeg.terminate()") return; // cancelled
    console.error(err);
    showError(friendlyError(err));
    show(els.progress, false);
  } finally {
    busy = false;
    els.options.style.pointerEvents = "";
    els.options.style.opacity = "";
    updateConvertButton();
  }
}

function friendlyError(err) {
  const msg = String(err?.message || err);
  if (/engine/i.test(msg)) return msg;
  if (/memory|OOM|Aborted/i.test(msg)) return "Your browser ran out of memory. Try a smaller file, or the MP3 / Small options.";
  return "Sorry, this file couldn't be converted. It may be damaged or in an unsupported format. Open the technical log below for details.";
}

function showResult(data, name) {
  if (resultUrl) URL.revokeObjectURL(resultUrl);
  const mime = format === "mp3" ? "audio/mpeg" : "video/mp4";
  const blob = new Blob([data.buffer], { type: mime });
  resultUrl = URL.createObjectURL(blob);

  els.download.href = resultUrl;
  els.download.download = name;
  els.resultName.textContent = name;
  els.resultSize.textContent = `${formatBytes(blob.size)} · ready to download`;

  const isAudio = format === "mp3";
  show(els.previewAudio, isAudio);
  show(els.previewVideo, !isAudio);
  (isAudio ? els.previewAudio : els.previewVideo).src = resultUrl;
  (isAudio ? els.previewVideo : els.previewAudio).removeAttribute("src");

  show(els.progress, false);
  show(els.result, true);
}

function cancel() {
  if (ffmpeg) {
    ffmpeg.terminate();
    ffmpeg = null;
    loaded = false;
  }
  busy = false;
  show(els.progress, false);
  els.options.style.pointerEvents = "";
  els.options.style.opacity = "";
  log("Cancelled.");
  updateConvertButton();
}

/* ---------- UI wiring ---------- */

function selectFile(file) {
  if (!file) return;
  selectedFile = file;
  els.fileName.textContent = file.name;
  els.fileSize.textContent = formatBytes(file.size);
  show(els.drop, false);
  show(els.fileRow, true);
  show(els.result, false);
  show(els.error, false);
  if (file.size > 1.5 * 1024 ** 3) {
    showError("This file is very large. Browsers may run out of memory above about 2 GB.");
  }
  updateConvertButton();
}

function reset() {
  selectedFile = null;
  els.file.value = "";
  show(els.fileRow, false);
  show(els.result, false);
  show(els.error, false);
  show(els.drop, true);
  els.previewAudio.pause();
  els.previewVideo.pause();
  updateConvertButton();
}

els.file.addEventListener("change", () => selectFile(els.file.files[0]));
els.changeFile.addEventListener("click", () => { if (!busy) { reset(); els.file.click(); } });
els.again.addEventListener("click", reset);
els.convert.addEventListener("click", convert);
els.cancel.addEventListener("click", cancel);

["dragenter", "dragover"].forEach((ev) => els.drop.addEventListener(ev, (e) => {
  e.preventDefault();
  els.drop.classList.add("over");
}));
["dragleave", "drop"].forEach((ev) => els.drop.addEventListener(ev, (e) => {
  e.preventDefault();
  els.drop.classList.remove("over");
}));
els.drop.addEventListener("drop", (e) => selectFile(e.dataTransfer.files[0]));
// Stop the browser from opening a file dropped outside the drop zone.
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

document.querySelectorAll(".fmt").forEach((btn) => btn.addEventListener("click", () => {
  if (busy) return;
  format = btn.dataset.format;
  document.querySelectorAll(".fmt").forEach((b) => {
    const on = b === btn;
    b.classList.toggle("active", on);
    b.setAttribute("aria-checked", String(on));
  });
  document.querySelectorAll(".settings").forEach((s) => show(s, s.dataset.for === format));
  show(els.result, false);
  updateConvertButton();
}));

updateConvertButton();
