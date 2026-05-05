/**
 * DocScan Pro — script.js
 * ============================================================
 * Full-featured browser document scanner. All processing is
 * done locally in the browser — no server or upload required.
 *
 * Features:
 *  • Upload images (JPG/PNG/WEBP) and PDF files
 *  • Camera capture
 *  • Batch multi-file support
 *  • Interactive crop (mouse + touch)
 *  • Rotate (CW/CCW), flip (H/V)
 *  • Resize with locked aspect ratio
 *  • Filters: B&W scan, Grayscale, Brightness, Contrast, Sharpen
 *  • HD/4K upscaling via multi-step canvas interpolation
 *  • Image compression (JPEG/WEBP quality slider)
 *  • Export: PDF, PNG, JPG, WEBP
 *  • Batch ZIP download or combined multi-page PDF
 *  • OCR text extraction via Tesseract.js
 * ============================================================
 */

'use strict';

/* ============================================================
   CONFIGURE PDF.JS WORKER
   PDF.js uses a Web Worker to parse PDFs off the main thread.
   We must point pdfjsLib.GlobalWorkerOptions.workerSrc at the
   matching worker script from the same CDN version.
   ============================================================ */
pdfjsLib.GlobalWorkerOptions.workerSrc =
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';


/* ============================================================
   GLOBAL STATE
   ============================================================ */

/**
 * The file queue. Each entry:
 * {
 *   id         : string  (unique)
 *   name       : string  (display name)
 *   originalBitmap : ImageBitmap  (never modified)
 *   settings   : FileSettings
 * }
 *
 * FileSettings = {
 *   rotation   : 0|90|180|270
 *   flipH      : boolean
 *   flipV      : boolean
 *   filter     : 'none'|'grayscale'|'bw'
 *   brightness : number (0-200, default 100)
 *   contrast   : number (0-300, default 100)
 *   sharpen    : number (0-10, default 0)
 *   enhancement: number (1 | 1.5 | 2 | 4)  — upscale factor
 *   quality    : number (10-100, default 90)
 *   crop       : null | { x, y, w, h }   — in post-rotation canvas pixels
 *   resizeW    : null | number
 *   resizeH    : null | number
 * }
 */
let fileQueue = [];
let activeId  = null;   // id of the file currently in the editor

/** The currently selected output format for export. */
let exportFormat = 'pdf';

/** Camera MediaStream (so we can stop tracks when done). */
let cameraStream = null;

/** Crop interaction state */
let cropMode  = false;
let cropStart = null;
let cropRect  = null;


/* ============================================================
   DOM REFERENCES
   ============================================================ */
const uploadZone      = document.getElementById('uploadZone');
const fileInput       = document.getElementById('fileInput');
const btnUpload       = document.getElementById('btnUpload');
const btnCamera       = document.getElementById('btnCamera');
const cameraContainer = document.getElementById('cameraContainer');
const cameraVideo     = document.getElementById('cameraVideo');
const btnCapture      = document.getElementById('btnCapture');
const btnCameraClose  = document.getElementById('btnCameraClose');
const btnClearAll     = document.getElementById('btnClearAll');
const fileQueueEl     = document.getElementById('fileQueue');
const queueScroll     = document.getElementById('queueScroll');
const queueCount      = document.getElementById('queueCount');

const editCard        = document.getElementById('editCard');
const editFileName    = document.getElementById('editFileName');
const mainCanvas      = document.getElementById('mainCanvas');
const cropCanvas      = document.getElementById('cropCanvas');
const mainCtx         = mainCanvas.getContext('2d');
const cropCtx         = cropCanvas.getContext('2d');
const cropHint        = document.getElementById('cropHint');
const cropActions     = document.getElementById('cropActions');
const btnApplyCrop    = document.getElementById('btnApplyCrop');
const btnCancelCrop   = document.getElementById('btnCancelCrop');
const btnResetFile    = document.getElementById('btnResetFile');
const btnApplyAndNext = document.getElementById('btnApplyAndNext');

// Tool tabs
const tabBtns  = document.querySelectorAll('.tab-btn');
const tabPanels= document.querySelectorAll('.tab-panel');

// Transform
const btnCrop      = document.getElementById('btnCrop');
const btnRotateCW  = document.getElementById('btnRotateCW');
const btnRotateCCW = document.getElementById('btnRotateCCW');
const btnFlipH     = document.getElementById('btnFlipH');
const btnFlipV     = document.getElementById('btnFlipV');
const resizeW      = document.getElementById('resizeW');
const resizeH      = document.getElementById('resizeH');
const btnApplyResize = document.getElementById('btnApplyResize');
const lockAspect   = document.getElementById('lockAspect');

// Filters
const filterPills     = document.getElementById('filterPills');
const sliderBrightness= document.getElementById('sliderBrightness');
const sliderContrast  = document.getElementById('sliderContrast');
const sliderSharpen   = document.getElementById('sliderSharpen');
const valBrightness   = document.getElementById('valBrightness');
const valContrast     = document.getElementById('valContrast');
const valSharpen      = document.getElementById('valSharpen');

// Enhance
const enhancePills    = document.getElementById('enhancePills');
const enhanceNote     = document.getElementById('enhanceNote');

// Compress
const sliderQuality   = document.getElementById('sliderQuality');
const valQuality      = document.getElementById('valQuality');
const compressNote    = document.getElementById('compressNote');

// Export
const exportCard      = document.getElementById('exportCard');
const exportPreviewWrap = document.getElementById('exportPreviewWrap');
const exportPreview   = document.getElementById('exportPreview');
const formatPills     = document.getElementById('formatPills');
const btnDownloadSingle = document.getElementById('btnDownloadSingle');
const btnBatchZip     = document.getElementById('btnBatchZip');
const btnBatchPDF     = document.getElementById('btnBatchPDF');
const batchNote       = document.getElementById('batchNote');
const btnOCR          = document.getElementById('btnOCR');
const ocrSection      = document.getElementById('ocrSection');
const ocrProgressWrap = document.getElementById('ocrProgressWrap');
const ocrBarFill      = document.getElementById('ocrBarFill');
const ocrStatus       = document.getElementById('ocrStatus');
const ocrOutput       = document.getElementById('ocrOutput');
const btnCopyText     = document.getElementById('btnCopyText');

// Toast & overlay
const toast      = document.getElementById('toast');
const overlay    = document.getElementById('overlay');
const overlayMsg = document.getElementById('overlayMsg');


/* ============================================================
   UTILITIES
   ============================================================ */

let toastTimer = null;
function showToast(msg, dur = 2500) {
  toast.textContent = msg;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), dur);
}

function showOverlay(msg = 'Processing…') { overlayMsg.textContent = msg; overlay.style.display = 'flex'; }
function hideOverlay() { overlay.style.display = 'none'; }

/** Clamps v to [0, 255] and rounds. */
function clamp(v) { return Math.max(0, Math.min(255, Math.round(v))); }

/** Creates default settings for a new file. */
function defaultSettings() {
  return { rotation: 0, flipH: false, flipV: false, filter: 'none', brightness: 100, contrast: 100, sharpen: 0, enhancement: 1, quality: 90, crop: null, resizeW: null, resizeH: null };
}

/** Generates a short unique id. */
function uid() { return Math.random().toString(36).slice(2, 9); }


/* ============================================================
   FILE QUEUE MANAGEMENT
   ============================================================ */

/**
 * Adds an ImageBitmap to the queue.
 * @param {ImageBitmap} bitmap
 * @param {string} name
 */
function addToQueue(bitmap, name) {
  const id = uid();
  fileQueue.push({ id, name, originalBitmap: bitmap, settings: defaultSettings() });
  refreshQueueUI();
  if (fileQueue.length === 1) selectFile(id); // auto-select first file
}

/** Re-renders the thumbnail strip from fileQueue. */
function refreshQueueUI() {
  const count = fileQueue.length;
  queueCount.textContent = `${count} file${count !== 1 ? 's' : ''}`;
  fileQueueEl.style.display = count ? 'block' : 'none';
  btnClearAll.style.display  = count ? 'inline-flex' : 'none';
  if (count) { exportCard.style.display = 'block'; }
  batchNote.textContent = `${count} file${count !== 1 ? 's' : ''} will be processed.`;

  queueScroll.innerHTML = '';
  fileQueue.forEach(f => {
    // Generate thumbnail from the original bitmap
    const thumb = document.createElement('canvas');
    const TH = 70, TW = 90;
    thumb.width  = TW;
    thumb.height = TH;
    const tCtx = thumb.getContext('2d');
    // letterbox into TW×TH
    const scale = Math.min(TW / f.originalBitmap.width, TH / f.originalBitmap.height);
    const tw = f.originalBitmap.width  * scale;
    const th = f.originalBitmap.height * scale;
    tCtx.fillStyle = '#e5e7eb';
    tCtx.fillRect(0, 0, TW, TH);
    tCtx.drawImage(f.originalBitmap, (TW - tw) / 2, (TH - th) / 2, tw, th);

    const card = document.createElement('div');
    card.className = 'thumb-card' + (f.id === activeId ? ' active' : '');
    card.dataset.id = f.id;

    const img = document.createElement('img');
    img.src = thumb.toDataURL('image/jpeg', .6);
    img.alt = f.name;

    const nameEl = document.createElement('div');
    nameEl.className = 'thumb-name';
    nameEl.textContent = f.name;

    const removeBtn = document.createElement('button');
    removeBtn.className = 'thumb-remove';
    removeBtn.textContent = '✕';
    removeBtn.title = 'Remove';
    removeBtn.addEventListener('click', e => {
      e.stopPropagation();
      removeFromQueue(f.id);
    });

    card.appendChild(img);
    card.appendChild(nameEl);
    card.appendChild(removeBtn);
    card.addEventListener('click', () => selectFile(f.id));
    queueScroll.appendChild(card);
  });
}

function removeFromQueue(id) {
  fileQueue = fileQueue.filter(f => f.id !== id);
  if (activeId === id) {
    activeId = fileQueue.length ? fileQueue[0].id : null;
    if (activeId) selectFile(activeId);
    else { editCard.style.display = 'none'; exportCard.style.display = 'none'; }
  }
  refreshQueueUI();
}

/** Selects a file for editing — loads it into the editor panel. */
function selectFile(id) {
  activeId = id;
  const f = fileQueue.find(x => x.id === id);
  if (!f) return;

  editCard.style.display = 'block';
  editFileName.textContent = f.name;

  // Sync UI controls to this file's settings
  const s = f.settings;
  sliderBrightness.value = s.brightness;
  sliderContrast.value   = s.contrast;
  sliderSharpen.value    = s.sharpen;
  valBrightness.textContent = s.brightness + '%';
  valContrast.textContent   = s.contrast + '%';
  valSharpen.textContent    = s.sharpen;
  sliderQuality.value = s.quality;
  valQuality.textContent = s.quality + '%';

  // Sync filter pills
  document.querySelectorAll('#filterPills .pill').forEach(p => {
    p.classList.toggle('active', p.dataset.filter === s.filter);
  });
  // Sync enhance pills
  document.querySelectorAll('#enhancePills .pill').forEach(p => {
    p.classList.toggle('active', parseFloat(p.dataset.enhance) === s.enhancement);
  });

  exitCropMode();
  renderCanvas();
  refreshQueueUI(); // highlight active thumb
  updateExportPreview();

  // Sync the new panels (called after DOM refs are defined via hoisting-safe order)
  // These are deferred to after the TRANSFORM TAB section defines them.
  requestAnimationFrame(() => {
    syncResizerUI(f);
    updateEnhanceCard(f);
    updateCompressMeter(f);
  });
}

function activeFile() { return fileQueue.find(f => f.id === activeId) || null; }


/* ============================================================
   CANVAS RENDERING
   renderCanvas() rebuilds the mainCanvas from the original bitmap
   every time, applying: rotation → flip → crop → resize → filter.
   This means no quality loss from repeated edits.
   ============================================================ */

function renderCanvas() {
  const f = activeFile();
  if (!f) return;

  const s = f.settings;
  const img = f.originalBitmap;

  // 1. Rotate into an offscreen canvas
  const rotated = applyRotation(img, s.rotation, s.flipH, s.flipV);

  // 2. Crop
  const cropped = s.crop
    ? applyCrop(rotated, s.crop)
    : rotated;

  // 3. Resize (if custom size set)
  const resized = (s.resizeW && s.resizeH)
    ? applyResize(cropped, s.resizeW, s.resizeH)
    : cropped;

  // 4. HD Enhancement (multi-step upscale)
  const enhanced = s.enhancement > 1
    ? applyEnhancement(resized, s.enhancement)
    : resized;

  // 5. Draw onto mainCanvas (with CSS brightness/contrast filter for live preview speed)
  mainCanvas.width  = enhanced.width;
  mainCanvas.height = enhanced.height;
  mainCtx.drawImage(enhanced, 0, 0);

  if (s.filter === 'none') {
    // Apply brightness & contrast via CSS filter (fast, live)
    mainCanvas.style.filter = `brightness(${s.brightness}%) contrast(${s.contrast}%)`;
    // Apply unsharp mask sharpen via pixel manipulation (only if sharpen > 0)
    if (s.sharpen > 0) bakeAndSharpen(s);
  } else {
    // For grayscale/bw we must work with pixels directly
    mainCanvas.style.filter = 'none';
    applyPixelFilter(s);
  }

  // Sync crop overlay canvas
  cropCanvas.width  = mainCanvas.width;
  cropCanvas.height = mainCanvas.height;
}

/* ─── Rotation + Flip helper ─────────────────────────────── */
function applyRotation(src, rotation, flipH, flipV) {
  const sw = src.width, sh = src.height;
  const rotated90 = rotation === 90 || rotation === 270;
  const dw = rotated90 ? sh : sw;
  const dh = rotated90 ? sw : sh;

  const c = new OffscreenCanvas(dw, dh);
  const ctx = c.getContext('2d');

  ctx.save();
  ctx.translate(dw / 2, dh / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
  ctx.drawImage(src, -sw / 2, -sh / 2);
  ctx.restore();
  return c;
}

/* ─── Crop helper ─────────────────────────────────────────── */
function applyCrop(src, crop) {
  const c = new OffscreenCanvas(crop.w, crop.h);
  c.getContext('2d').drawImage(src, -crop.x, -crop.y);
  return c;
}

/* ─── Resize helper ───────────────────────────────────────── */
function applyResize(src, w, h) {
  const c = new OffscreenCanvas(w, h);
  c.getContext('2d').drawImage(src, 0, 0, w, h);
  return c;
}

/* ─── HD / 4K Enhancement ────────────────────────────────── */
/**
 * Multi-step upscaling: instead of one big resize (which loses detail),
 * we scale up 1.5× at a time until we reach the target factor.
 * This preserves more sharpness. Followed by unsharp mask.
 *
 * @param {OffscreenCanvas} src
 * @param {number} factor  1.5 | 2 | 4
 */
function applyEnhancement(src, factor) {
  const targetW = Math.round(src.width  * factor);
  const targetH = Math.round(src.height * factor);

  // Step-up 1.5× at a time for better quality than a single jump
  let current = src;
  let cw = src.width, ch = src.height;

  while (cw < targetW) {
    const stepW = Math.min(Math.round(cw * 1.5), targetW);
    const stepH = Math.min(Math.round(ch * 1.5), targetH);
    const step = new OffscreenCanvas(stepW, stepH);
    const ctx = step.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(current, 0, 0, stepW, stepH);
    current = step;
    cw = stepW;
    ch = stepH;
  }
  return current;
}

/* ─── Pixel filter: grayscale / B&W scan ─────────────────── */
/**
 * Applies grayscale or B&W scan effect via pixel manipulation.
 * Also bakes in brightness & contrast mathematically.
 */
function applyPixelFilter(s) {
  const w = mainCanvas.width, h = mainCanvas.height;
  const id = mainCtx.getImageData(0, 0, w, h);
  const d  = id.data;
  const br = s.brightness / 100;
  const co = s.contrast   / 100;

  for (let i = 0; i < d.length; i += 4) {
    let r = d[i], g = d[i+1], b = d[i+2];

    // Bake brightness + contrast
    r = clamp(((r/255 - .5) * co + .5) * br * 255);
    g = clamp(((g/255 - .5) * co + .5) * br * 255);
    b = clamp(((b/255 - .5) * co + .5) * br * 255);

    if (s.filter === 'grayscale') {
      // Luminance-weighted grayscale
      const gr = Math.round(0.299*r + 0.587*g + 0.114*b);
      d[i] = d[i+1] = d[i+2] = gr;
    } else if (s.filter === 'bw') {
      // Grayscale + soft threshold (scanner effect)
      const gray = 0.299*r + 0.587*g + 0.114*b;
      const t = (gray - 140) / 40;
      const bw = clamp((1 / (1 + Math.exp(-t * 4))) * 255);
      d[i] = d[i+1] = d[i+2] = bw;
    }
  }
  mainCtx.putImageData(id, 0, 0);
  if (s.sharpen > 0) applySharpenFilter(mainCtx, w, h, s.sharpen);
}

/**
 * Bakes CSS brightness/contrast into pixels (needed for non-filter modes
 * when sharpen is requested, since sharpen needs real pixel values).
 */
function bakeAndSharpen(s) {
  const w = mainCanvas.width, h = mainCanvas.height;
  mainCanvas.style.filter = 'none';
  if (s.sharpen > 0) applySharpenFilter(mainCtx, w, h, s.sharpen);
  // Re-apply CSS filter for brightness/contrast (we can't bake + show both easily)
  mainCanvas.style.filter = `brightness(${s.brightness}%) contrast(${s.contrast}%)`;
}

/**
 * Unsharp Mask sharpen using a 3×3 Laplacian kernel.
 * Strength 1-10 maps to amount 0.1–1.0.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} w  canvas width
 * @param {number} h  canvas height
 * @param {number} strength  1–10
 */
function applySharpenFilter(ctx, w, h, strength) {
  const amount = strength * 0.1; // 0.1 – 1.0
  const id = ctx.getImageData(0, 0, w, h);
  const src = new Uint8ClampedArray(id.data);
  const dst = id.data;

  // 3×3 Laplacian sharpening kernel
  const k = [
     0, -1*amount, 0,
    -1*amount, 1+4*amount, -1*amount,
     0, -1*amount, 0
  ];

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const v =
          k[0] * src[((y-1)*w+(x-1))*4+c] + k[1] * src[((y-1)*w+x)*4+c] + k[2] * src[((y-1)*w+(x+1))*4+c] +
          k[3] * src[(y*w+(x-1))*4+c]     + k[4] * src[(y*w+x)*4+c]       + k[5] * src[(y*w+(x+1))*4+c] +
          k[6] * src[((y+1)*w+(x-1))*4+c] + k[7] * src[((y+1)*w+x)*4+c] + k[8] * src[((y+1)*w+(x+1))*4+c];
        dst[i+c] = clamp(v);
      }
    }
  }
  ctx.putImageData(id, 0, 0);
}


/* ============================================================
   BUILD FINAL CANVAS
   Produces a fully pixel-baked canvas ready for export.
   ============================================================ */
function buildFinalCanvas(fileEntry) {
  const f = fileEntry || activeFile();
  if (!f) return null;
  const s = f.settings;

  // Run the full pipeline
  let c = applyRotation(f.originalBitmap, s.rotation, s.flipH, s.flipV);
  if (s.crop) c = applyCrop(c, s.crop);
  if (s.resizeW && s.resizeH) c = applyResize(c, s.resizeW, s.resizeH);
  if (s.enhancement > 1) c = applyEnhancement(c, s.enhancement);

  // Draw to a real canvas so we can manipulate pixels
  const out = document.createElement('canvas');
  out.width  = c.width;
  out.height = c.height;
  const ctx = out.getContext('2d');

  // Bake brightness/contrast via filter trick
  ctx.filter = `brightness(${s.brightness}%) contrast(${s.contrast}%)`;
  ctx.drawImage(c, 0, 0);
  ctx.filter = 'none';

  // Apply pixel-level filter
  if (s.filter !== 'none' || s.sharpen > 0) {
    const w = out.width, h = out.height;
    const id = ctx.getImageData(0, 0, w, h);
    const d  = id.data;

    if (s.filter === 'grayscale' || s.filter === 'bw') {
      for (let i = 0; i < d.length; i += 4) {
        const gray = 0.299*d[i] + 0.587*d[i+1] + 0.114*d[i+2];
        if (s.filter === 'grayscale') {
          d[i] = d[i+1] = d[i+2] = Math.round(gray);
        } else {
          const t = (gray - 140) / 40;
          const bw = clamp((1 / (1 + Math.exp(-t * 4))) * 255);
          d[i] = d[i+1] = d[i+2] = bw;
        }
      }
      ctx.putImageData(id, 0, 0);
    }

    if (s.sharpen > 0) applySharpenFilter(ctx, w, h, s.sharpen);
  }

  return out;
}


/* ============================================================
   UPLOAD — file input & drag-and-drop
   ============================================================ */

btnUpload.addEventListener('click', () => fileInput.click());
uploadZone.addEventListener('click', () => fileInput.click());

fileInput.addEventListener('change', async (e) => {
  await handleFiles(Array.from(e.target.files));
  fileInput.value = '';
});

uploadZone.addEventListener('dragover', e => { e.preventDefault(); uploadZone.classList.add('drag-over'); });
uploadZone.addEventListener('dragleave', () => uploadZone.classList.remove('drag-over'));
uploadZone.addEventListener('drop', async e => {
  e.preventDefault();
  uploadZone.classList.remove('drag-over');
  await handleFiles(Array.from(e.dataTransfer.files));
});

btnClearAll.addEventListener('click', () => {
  fileQueue = [];
  activeId  = null;
  editCard.style.display  = 'none';
  exportCard.style.display = 'none';
  refreshQueueUI();
  showToast('All files cleared.');
});

/**
 * Processes an array of File objects.
 * Images → createImageBitmap.
 * PDFs   → render each page via PDF.js.
 */
async function handleFiles(files) {
  if (!files.length) return;
  showOverlay(`Loading ${files.length} file(s)…`);

  for (const file of files) {
    if (file.type === 'application/pdf') {
      await loadPDF(file);
    } else if (file.type.startsWith('image/')) {
      await loadImage(file);
    } else {
      showToast(`Skipped: ${file.name} (unsupported type)`);
    }
  }

  hideOverlay();
  showToast(`${fileQueue.length} file(s) loaded.`);
}

async function loadImage(file) {
  try {
    const bitmap = await createImageBitmap(file);
    addToQueue(bitmap, file.name);
  } catch {
    showToast(`Failed to load: ${file.name}`);
  }
}

/**
 * Reads a PDF using PDF.js, renders each page to an OffscreenCanvas,
 * then adds each page as a separate bitmap in the queue.
 */
async function loadPDF(file) {
  try {
    const arrayBuffer = await file.arrayBuffer();
    const pdfDoc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    const pageCount = pdfDoc.numPages;

    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      showOverlay(`Rendering PDF page ${pageNum}/${pageCount}…`);
      const page = await pdfDoc.getPage(pageNum);

      // Render at 2× scale for better quality (effectively 150dpi for a typical PDF)
      const scale = 2;
      const viewport = page.getViewport({ scale });
      const offCanvas = document.createElement('canvas');
      offCanvas.width  = viewport.width;
      offCanvas.height = viewport.height;

      await page.render({ canvasContext: offCanvas.getContext('2d'), viewport }).promise;

      const bitmap = await createImageBitmap(offCanvas);
      const pageName = pageCount === 1
        ? file.name.replace('.pdf', '') + '.png'
        : `${file.name.replace('.pdf', '')}_p${pageNum}.png`;
      addToQueue(bitmap, pageName);
    }
  } catch (err) {
    console.error(err);
    showToast(`Failed to read PDF: ${file.name}`);
  }
}


/* ============================================================
   CAMERA
   ============================================================ */

btnCamera.addEventListener('click', async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } }, audio: false
    });
    cameraStream = stream;
    cameraVideo.srcObject = stream;
    cameraContainer.style.display = 'flex';
    cameraContainer.style.flexDirection = 'column';
  } catch {
    showToast('Camera unavailable or permission denied.');
  }
});

btnCapture.addEventListener('click', async () => {
  if (!cameraVideo.videoWidth) { showToast('Camera not ready yet.'); return; }
  const c = document.createElement('canvas');
  c.width  = cameraVideo.videoWidth;
  c.height = cameraVideo.videoHeight;
  c.getContext('2d').drawImage(cameraVideo, 0, 0);
  stopCamera();
  const bitmap = await createImageBitmap(c);
  addToQueue(bitmap, `camera_${Date.now()}.jpg`);
  showToast('Photo captured!');
});

btnCameraClose.addEventListener('click', stopCamera);

function stopCamera() {
  if (cameraStream) { cameraStream.getTracks().forEach(t => t.stop()); cameraStream = null; }
  cameraVideo.srcObject = null;
  cameraContainer.style.display = 'none';
}


/* ============================================================
   TOOL TABS
   ============================================================ */

tabBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    tabBtns.forEach(b => b.classList.remove('active'));
    tabPanels.forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
  });
});


/* ============================================================
   TRANSFORM TAB
   ============================================================ */

/* ── New DOM refs for expanded resizer ── */
const sliderScale    = document.getElementById('sliderScale');
const valScale       = document.getElementById('valScale');
const srcDims        = document.getElementById('srcDims');
const resizeInfo     = document.getElementById('resizeInfo');
const btnLockToggle  = document.getElementById('btnLockToggle');
const presetGrid     = document.getElementById('presetGrid');

/* ── New DOM refs for Enhance card ── */
const enhanceIn      = document.getElementById('enhanceIn');
const enhanceOut     = document.getElementById('enhanceOut');
const enhanceScale   = document.getElementById('enhanceScale');
const enhanceTip     = document.getElementById('enhanceTip');

/* ── New DOM refs for Compress meter ── */
const compressBarFill= document.getElementById('compressBarFill');
const sizeEstVal     = document.getElementById('sizeEstVal');
const sizeOrigVal    = document.getElementById('sizeOrigVal');

/* ──────────────────────────────────────────────────────────── */

btnRotateCW.addEventListener('click', () => {
  const f = activeFile(); if (!f) return;
  f.settings.rotation = (f.settings.rotation + 90) % 360;
  f.settings.crop = null;
  renderCanvas(); updateExportPreview();
  showToast('Rotated 90° clockwise');
});

btnRotateCCW.addEventListener('click', () => {
  const f = activeFile(); if (!f) return;
  f.settings.rotation = (f.settings.rotation + 270) % 360;
  f.settings.crop = null;
  renderCanvas(); updateExportPreview();
  showToast('Rotated 90° counter-clockwise');
});

btnFlipH.addEventListener('click', () => {
  const f = activeFile(); if (!f) return;
  f.settings.flipH = !f.settings.flipH;
  renderCanvas(); updateExportPreview();
  showToast('Flipped horizontally');
});

btnFlipV.addEventListener('click', () => {
  const f = activeFile(); if (!f) return;
  f.settings.flipV = !f.settings.flipV;
  renderCanvas(); updateExportPreview();
  showToast('Flipped vertically');
});

/* ── Aspect-ratio lock toggle ─────────────────────────────── */
btnLockToggle.addEventListener('click', () => {
  lockAspect.checked = !lockAspect.checked;
  btnLockToggle.classList.toggle('unlocked', !lockAspect.checked);
  btnLockToggle.title = lockAspect.checked ? 'Aspect ratio locked' : 'Aspect ratio unlocked';
  showToast(lockAspect.checked ? 'Aspect ratio locked' : 'Aspect ratio unlocked');
});

/* ── Scale slider (10–300%) ───────────────────────────────── */
/**
 * The scale slider drives the W/H inputs.
 * 100% = original image size. Slider moves → update W & H, refresh resizeInfo.
 */
sliderScale.addEventListener('input', () => {
  const f = activeFile(); if (!f) return;
  const pct = parseInt(sliderScale.value);
  valScale.textContent = pct + '%';

  const srcW = f.originalBitmap.width;
  const srcH = f.originalBitmap.height;
  const newW = Math.max(1, Math.round(srcW * pct / 100));
  const newH = Math.max(1, Math.round(srcH * pct / 100));

  resizeW.value = newW;
  resizeH.value = newH;
  updateResizeInfo(newW, newH, f);
  // Clear active preset highlight since user is dragging freely
  presetGrid.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
});

/* ── Width/height number inputs ───────────────────────────── */
resizeW.addEventListener('input', () => {
  const f = activeFile(); if (!f) return;
  const w = parseInt(resizeW.value) || 0;
  if (!w) return;
  if (lockAspect.checked) {
    const aspect = f.originalBitmap.height / f.originalBitmap.width;
    resizeH.value = Math.max(1, Math.round(w * aspect));
  }
  syncScaleFromInputs(f);
  updateResizeInfo(w, parseInt(resizeH.value) || w, f);
});

resizeH.addEventListener('input', () => {
  const f = activeFile(); if (!f) return;
  const h = parseInt(resizeH.value) || 0;
  if (!h) return;
  if (lockAspect.checked) {
    const aspect = f.originalBitmap.width / f.originalBitmap.height;
    resizeW.value = Math.max(1, Math.round(h * aspect));
  }
  syncScaleFromInputs(f);
  updateResizeInfo(parseInt(resizeW.value) || h, h, f);
});

/**
 * After the user types a W or H, update the scale slider to match.
 */
function syncScaleFromInputs(f) {
  const w = parseInt(resizeW.value) || 1;
  const pct = Math.round((w / f.originalBitmap.width) * 100);
  const clamped = Math.max(10, Math.min(300, pct));
  sliderScale.value = clamped;
  valScale.textContent = clamped + '%';
}

/* ── Apply resize button ──────────────────────────────────── */
btnApplyResize.addEventListener('click', () => {
  const f = activeFile(); if (!f) return;
  const w = parseInt(resizeW.value), h = parseInt(resizeH.value);
  if (!w || !h || w < 1 || h < 1) { showToast('Enter valid width and height.'); return; }
  if (w > 16000 || h > 16000) { showToast('Max size is 16,000 px per side.'); return; }
  f.settings.resizeW = w;
  f.settings.resizeH = h;
  // Auto-adjust quality: large outputs benefit from higher quality
  const megapixels = (w * h) / 1_000_000;
  if (megapixels > 8 && f.settings.quality < 85) {
    f.settings.quality = 85;
    sliderQuality.value = 85;
    valQuality.textContent = '85%';
  }
  renderCanvas(); updateExportPreview(); updateCompressMeter(f);
  showToast(`Resized to ${w} × ${h} px`);
});

/* ── Resolution presets ───────────────────────────────────── */
presetGrid.addEventListener('click', e => {
  const btn = e.target.closest('.preset-btn'); if (!btn) return;
  const f = activeFile(); if (!f) return;
  const tw = parseInt(btn.dataset.w), th = parseInt(btn.dataset.h);

  // If aspect lock is on, fit the image into the preset box preserving ratio
  if (lockAspect.checked) {
    const srcRatio = f.originalBitmap.width / f.originalBitmap.height;
    const presetRatio = tw / th;
    let fw, fh;
    if (srcRatio > presetRatio) {
      fw = tw; fh = Math.round(tw / srcRatio);
    } else {
      fh = th; fw = Math.round(th * srcRatio);
    }
    resizeW.value = fw; resizeH.value = fh;
  } else {
    resizeW.value = tw; resizeH.value = th;
  }

  syncScaleFromInputs(f);
  updateResizeInfo(parseInt(resizeW.value), parseInt(resizeH.value), f);

  // Highlight chosen preset
  presetGrid.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
});

/**
 * Updates the "→ 1920 × 1080 · +3.2 MP" info line below the inputs.
 */
function updateResizeInfo(w, h, f) {
  if (!w || !h || !f) { resizeInfo.textContent = ''; return; }
  const srcPx = f.originalBitmap.width * f.originalBitmap.height;
  const dstPx = w * h;
  const diffMP = ((dstPx - srcPx) / 1_000_000).toFixed(1);
  const sign = dstPx >= srcPx ? '+' : '';
  resizeInfo.textContent = `Output: ${w} × ${h} px  (${sign}${diffMP} MP)`;
}

/**
 * Syncs the resizer UI controls to the current file's saved settings.
 * Called when switching files or resetting.
 */
function syncResizerUI(f) {
  const srcW = f.originalBitmap.width, srcH = f.originalBitmap.height;
  srcDims.textContent = `Source: ${srcW} × ${srcH}`;

  if (f.settings.resizeW && f.settings.resizeH) {
    resizeW.value = f.settings.resizeW;
    resizeH.value = f.settings.resizeH;
    syncScaleFromInputs(f);
    updateResizeInfo(f.settings.resizeW, f.settings.resizeH, f);
  } else {
    resizeW.value = srcW;
    resizeH.value = srcH;
    sliderScale.value = 100;
    valScale.textContent = '100%';
    updateResizeInfo(srcW, srcH, f);
  }
  // Clear preset highlights
  presetGrid.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
}


/* ============================================================
   FILTER TAB
   ============================================================ */

filterPills.addEventListener('click', e => {
  const btn = e.target.closest('.pill'); if (!btn) return;
  const f = activeFile(); if (!f) return;
  f.settings.filter = btn.dataset.filter;
  filterPills.querySelectorAll('.pill').forEach(p => p.classList.remove('active'));
  btn.classList.add('active');
  renderCanvas(); updateExportPreview();
});

sliderBrightness.addEventListener('input', () => {
  const f = activeFile(); if (!f) return;
  f.settings.brightness = parseInt(sliderBrightness.value);
  valBrightness.textContent = sliderBrightness.value + '%';
  // Live update via CSS filter (fast path)
  if (f.settings.filter === 'none' && f.settings.sharpen === 0) {
    mainCanvas.style.filter = `brightness(${f.settings.brightness}%) contrast(${f.settings.contrast}%)`;
  } else {
    renderCanvas();
  }
});

sliderContrast.addEventListener('input', () => {
  const f = activeFile(); if (!f) return;
  f.settings.contrast = parseInt(sliderContrast.value);
  valContrast.textContent = sliderContrast.value + '%';
  if (f.settings.filter === 'none' && f.settings.sharpen === 0) {
    mainCanvas.style.filter = `brightness(${f.settings.brightness}%) contrast(${f.settings.contrast}%)`;
  } else {
    renderCanvas();
  }
});

sliderSharpen.addEventListener('input', () => {
  const f = activeFile(); if (!f) return;
  f.settings.sharpen = parseInt(sliderSharpen.value);
  valSharpen.textContent = sliderSharpen.value;
  renderCanvas();
});


/* ============================================================
   ENHANCE TAB
   ============================================================ */

enhancePills.addEventListener('click', e => {
  const btn = e.target.closest('.pill'); if (!btn) return;
  const f = activeFile(); if (!f) return;
  f.settings.enhancement = parseFloat(btn.dataset.enhance);
  enhancePills.querySelectorAll('.pill').forEach(p => p.classList.remove('active'));
  btn.classList.add('active');
  updateEnhanceCard(f);
  renderCanvas(); updateExportPreview();
});

/**
 * Updates the enhance info card with input→output pixel dimensions,
 * scale factor, and a helpful tip about the upscale level.
 */
function updateEnhanceCard(f) {
  if (!f) return;
  const factor = f.settings.enhancement;

  // Dimensions after any resize is applied, then enhanced
  const baseW = f.settings.resizeW || f.originalBitmap.width;
  const baseH = f.settings.resizeH || f.originalBitmap.height;
  const outW  = Math.round(baseW * factor);
  const outH  = Math.round(baseH * factor);
  const mp    = ((outW * outH) / 1_000_000).toFixed(1);

  enhanceIn.textContent    = `${baseW} × ${baseH}`;
  enhanceOut.textContent   = `${outW} × ${outH}`;
  enhanceScale.textContent = `${factor}×`;

  const tips = {
    1:   'Original size — no upscaling applied.',
    1.5: 'HD upscale — good for printing at A4.',
    2:   'Full HD — sharp on 1080p screens and print.',
    4:   `4K — ${mp} MP · large file, ideal for print or high-res display.`,
  };
  enhanceTip.textContent = tips[factor] || `${factor}× upscale · ${mp} MP output`;
}


/* ============================================================
   COMPRESS TAB
   ============================================================ */

sliderQuality.addEventListener('input', () => {
  const f = activeFile(); if (!f) return;
  f.settings.quality = parseInt(sliderQuality.value);
  valQuality.textContent = sliderQuality.value + '%';
  updateCompressMeter(f);
});

/**
 * Refreshes the compression meter, bar, and estimated file-size rows.
 * Estimates size by encoding a downscaled proxy canvas (fast) and
 * extrapolating to the real output dimensions.
 */
function updateCompressMeter(f) {
  if (!f) return;
  const q = f.settings.quality;
  // Move bar: quality 1 → 0%, quality 100 → 100%
  compressBarFill.style.width = q + '%';

  // Update descriptive note
  const notes = q >= 85 ? 'High quality, larger file — best for printing.'
    : q >= 60 ? 'Balanced — good for sharing and web use.'
    : q >= 35 ? 'Lower quality — noticeably smaller file.'
    : 'Minimum quality — smallest possible file.';
  compressNote.textContent = notes;

  // Estimate file sizes using a small proxy canvas (64px wide)
  const proxyW = 64;
  const proxyH = Math.max(1, Math.round(64 * f.originalBitmap.height / f.originalBitmap.width));
  const proxy = document.createElement('canvas');
  proxy.width = proxyW; proxy.height = proxyH;
  proxy.getContext('2d').drawImage(f.originalBitmap, 0, 0, proxyW, proxyH);

  const outW = f.settings.resizeW || f.originalBitmap.width;
  const outH = f.settings.resizeH || f.originalBitmap.height;
  const areaRatio = (outW * outH) / (proxyW * proxyH);

  // JPG estimate at chosen quality
  const jpgProxyB64 = proxy.toDataURL('image/jpeg', q / 100);
  const jpgProxyBytes = Math.round((jpgProxyB64.length - jpgProxyB64.indexOf(',') - 1) * 0.75);
  const jpgEstBytes = Math.round(jpgProxyBytes * areaRatio);

  // PNG estimate (always lossless)
  const pngProxyB64 = proxy.toDataURL('image/png');
  const pngProxyBytes = Math.round((pngProxyB64.length - pngProxyB64.indexOf(',') - 1) * 0.75);
  const pngEstBytes = Math.round(pngProxyBytes * areaRatio);

  sizeEstVal.textContent  = formatBytes(jpgEstBytes);
  sizeOrigVal.textContent = formatBytes(pngEstBytes);
}

/** Formats a byte count as KB or MB. */
function formatBytes(bytes) {
  if (bytes < 1024)        return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}


/* ============================================================
   CROP — interactive selection with mouse + touch
   ============================================================ */

btnCrop.addEventListener('click', () => {
  if (cropMode) exitCropMode();
  else enterCropMode();
});

function enterCropMode() {
  cropMode = true; cropRect = null;
  cropCanvas.style.display = 'block';
  cropHint.style.display = 'block';
  cropActions.style.display = 'flex';
  btnCrop.textContent = '✕ Exit Crop';
  cropCtx.clearRect(0, 0, cropCanvas.width, cropCanvas.height);
}

function exitCropMode() {
  cropMode = false;
  cropCanvas.style.display = 'none';
  cropHint.style.display = 'none';
  cropActions.style.display = 'none';
  btnCrop.textContent = '✂️ Crop';
  cropRect = null; cropStart = null;
}

function eventToCanvasCoords(e, canvas) {
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  const cx = e.touches ? e.touches[0].clientX : e.clientX;
  const cy = e.touches ? e.touches[0].clientY : e.clientY;
  return { x: (cx - rect.left) * scaleX, y: (cy - rect.top) * scaleY };
}

cropCanvas.addEventListener('mousedown',  onCropStart);
cropCanvas.addEventListener('mousemove',  onCropMove);
cropCanvas.addEventListener('mouseup',    onCropEnd);
cropCanvas.addEventListener('mouseleave', onCropEnd);
cropCanvas.addEventListener('touchstart', e => { e.preventDefault(); onCropStart(e); }, { passive: false });
cropCanvas.addEventListener('touchmove',  e => { e.preventDefault(); onCropMove(e);  }, { passive: false });
cropCanvas.addEventListener('touchend',   e => { e.preventDefault(); onCropEnd(e);   }, { passive: false });

function onCropStart(e) { if (!cropMode) return; cropStart = eventToCanvasCoords(e, cropCanvas); }
function onCropMove(e) {
  if (!cropMode || !cropStart) return;
  const cur = eventToCanvasCoords(e, cropCanvas);
  cropRect = {
    x: Math.min(cropStart.x, cur.x), y: Math.min(cropStart.y, cur.y),
    w: Math.abs(cur.x - cropStart.x), h: Math.abs(cur.y - cropStart.y)
  };
  drawCropOverlay();
}
function onCropEnd() { if (cropMode) cropStart = null; }

function drawCropOverlay() {
  const w = cropCanvas.width, h = cropCanvas.height;
  cropCtx.clearRect(0, 0, w, h);
  if (!cropRect || cropRect.w < 2) return;
  cropCtx.fillStyle = 'rgba(0,0,0,.45)';
  cropCtx.fillRect(0, 0, w, h);
  cropCtx.clearRect(cropRect.x, cropRect.y, cropRect.w, cropRect.h);
  cropCtx.strokeStyle = '#2563eb'; cropCtx.lineWidth = 2;
  cropCtx.setLineDash([6, 3]);
  cropCtx.strokeRect(cropRect.x+1, cropRect.y+1, cropRect.w-2, cropRect.h-2);
  cropCtx.setLineDash([]);
  cropCtx.fillStyle = '#2563eb';
  const hs = 8;
  [[cropRect.x, cropRect.y], [cropRect.x+cropRect.w-hs, cropRect.y],
   [cropRect.x, cropRect.y+cropRect.h-hs], [cropRect.x+cropRect.w-hs, cropRect.y+cropRect.h-hs]]
    .forEach(([cx, cy]) => cropCtx.fillRect(cx, cy, hs, hs));
}

btnApplyCrop.addEventListener('click', () => {
  if (!cropRect || cropRect.w < 10 || cropRect.h < 10) { showToast('Select a larger area.'); return; }
  const f = activeFile(); if (!f) return;
  // The cropRect is in display-canvas coordinates.
  // Store as-is; renderCanvas uses it directly.
  f.settings.crop = { ...cropRect };
  exitCropMode();
  renderCanvas(); updateExportPreview();
  showToast('Crop applied!');
});

btnCancelCrop.addEventListener('click', exitCropMode);

/* Reset file */
btnResetFile.addEventListener('click', () => {
  const f = activeFile(); if (!f) return;
  f.settings = defaultSettings();
  resizeW.value = ''; resizeH.value = '';
  sliderBrightness.value = 100; valBrightness.textContent = '100%';
  sliderContrast.value   = 100; valContrast.textContent   = '100%';
  sliderSharpen.value    = 0;   valSharpen.textContent    = '0';
  sliderQuality.value    = 90;  valQuality.textContent    = '90%';
  document.querySelectorAll('#filterPills .pill').forEach(p => p.classList.toggle('active', p.dataset.filter === 'none'));
  document.querySelectorAll('#enhancePills .pill').forEach(p => p.classList.toggle('active', p.dataset.enhance === '1'));
  exitCropMode();
  renderCanvas(); updateExportPreview();
  showToast('Reset to original.');
});

/* Continue to export */
btnApplyAndNext.addEventListener('click', () => {
  updateExportPreview();
  exportCard.scrollIntoView({ behavior: 'smooth' });
});


/* ============================================================
   EXPORT PREVIEW
   ============================================================ */

function updateExportPreview() {
  const f = activeFile(); if (!f) return;
  const c = buildFinalCanvas(f);
  if (!c) return;
  exportPreview.src = c.toDataURL('image/jpeg', .5); // low-res preview thumbnail
  exportPreviewWrap.style.display = 'flex';
}


/* ============================================================
   FORMAT SELECTION
   ============================================================ */

formatPills.addEventListener('click', e => {
  const btn = e.target.closest('.pill'); if (!btn) return;
  exportFormat = btn.dataset.fmt;
  formatPills.querySelectorAll('.pill').forEach(p => p.classList.remove('active'));
  btn.classList.add('active');
});


/* ============================================================
   SINGLE FILE DOWNLOAD
   ============================================================ */

btnDownloadSingle.addEventListener('click', async () => {
  const f = activeFile(); if (!f) return;
  showOverlay('Preparing download…');
  try {
    const canvas = buildFinalCanvas(f);
    const quality = f.settings.quality / 100;
    const baseName = f.name.replace(/\.[^.]+$/, '');
    await downloadCanvas(canvas, baseName, exportFormat, quality);
    showToast('Downloaded!');
  } finally {
    hideOverlay();
  }
});

/**
 * Downloads a canvas as the specified format.
 * @param {HTMLCanvasElement} canvas
 * @param {string} baseName  filename without extension
 * @param {string} fmt       'pdf' | 'png' | 'jpg' | 'webp'
 * @param {number} quality   0–1 (for jpg/webp)
 */
async function downloadCanvas(canvas, baseName, fmt, quality = 0.9) {
  if (fmt === 'pdf') {
    exportAsPDF([canvas], baseName + '.pdf');
  } else {
    const mimeType = fmt === 'jpg' ? 'image/jpeg' : `image/${fmt}`;
    const dataUrl  = canvas.toDataURL(mimeType, quality);
    triggerDownload(dataUrl, `${baseName}.${fmt}`);
  }
}

function exportAsPDF(canvases, filename) {
  const { jsPDF } = window.jspdf;
  const pxToMm = 25.4 / 96;

  let doc = null;
  canvases.forEach((c, i) => {
    const imgData = c.toDataURL('image/jpeg', .92);
    const pdfW = c.width  * pxToMm;
    const pdfH = c.height * pxToMm;

    if (i === 0) {
      doc = new jsPDF({ orientation: pdfW > pdfH ? 'landscape' : 'portrait', unit: 'mm', format: [pdfW, pdfH] });
    } else {
      doc.addPage([pdfW, pdfH], pdfW > pdfH ? 'landscape' : 'portrait');
    }
    doc.addImage(imgData, 'JPEG', 0, 0, pdfW, pdfH);
  });

  if (doc) doc.save(filename);
}

function triggerDownload(dataUrl, filename) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  a.click();
}


/* ============================================================
   BATCH EXPORT
   ============================================================ */

/* Download ZIP — each file exported in selected format */
btnBatchZip.addEventListener('click', async () => {
  if (!fileQueue.length) return;
  showOverlay(`Building ZIP with ${fileQueue.length} files…`);
  try {
    const zip = new JSZip();
    const quality = fileQueue[0]?.settings.quality / 100 || 0.9; // use first file's quality as default

    for (const f of fileQueue) {
      const canvas = buildFinalCanvas(f);
      const q = f.settings.quality / 100;
      const mimeType = exportFormat === 'jpg' ? 'image/jpeg' : exportFormat === 'webp' ? 'image/webp' : 'image/png';
      const ext = exportFormat === 'pdf' ? 'jpg' : exportFormat; // ZIP mode: PDFs exported as JPG
      const dataUrl = canvas.toDataURL(mimeType === 'image/png' ? 'image/png' : mimeType, q);
      const base64 = dataUrl.split(',')[1];
      const baseName = f.name.replace(/\.[^.]+$/, '');
      zip.file(`${baseName}.${ext}`, base64, { base64: true });
    }

    const blob = await zip.generateAsync({ type: 'blob' });
    const url  = URL.createObjectURL(blob);
    triggerDownload(url, 'docscan-export.zip');
    URL.revokeObjectURL(url);
    showToast('ZIP downloaded!');
  } catch (err) {
    console.error(err);
    showToast('ZIP creation failed.');
  } finally {
    hideOverlay();
  }
});

/* Download combined multi-page PDF */
btnBatchPDF.addEventListener('click', async () => {
  if (!fileQueue.length) return;
  showOverlay(`Building ${fileQueue.length}-page PDF…`);
  try {
    const canvases = fileQueue.map(f => buildFinalCanvas(f));
    exportAsPDF(canvases, 'docscan-combined.pdf');
    showToast('Combined PDF downloaded!');
  } finally {
    hideOverlay();
  }
});


/* ============================================================
   OCR
   ============================================================ */

btnOCR.addEventListener('click', async () => {
  const f = activeFile(); if (!f) return;
  ocrSection.style.display = 'block';
  ocrProgressWrap.style.display = 'block';
  ocrBarFill.style.width = '0%';
  ocrStatus.textContent = 'Loading OCR engine…';
  ocrOutput.value = '';
  btnOCR.disabled = true;

  try {
    const canvas = buildFinalCanvas(f);
    const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));

    const result = await Tesseract.recognize(blob, 'eng', {
      logger: m => {
        if (m.status === 'recognizing text') {
          ocrBarFill.style.width = Math.round(m.progress * 100) + '%';
          ocrStatus.textContent = `Recognising… ${Math.round(m.progress * 100)}%`;
        } else {
          ocrStatus.textContent = m.status;
        }
      }
    });

    ocrProgressWrap.style.display = 'none';
    ocrOutput.value = result.data.text.trim() || '(No text found)';
    showToast('Text extracted!');
  } catch {
    ocrProgressWrap.style.display = 'none';
    ocrOutput.value = 'OCR failed. Try again.';
    showToast('OCR failed.');
  } finally {
    btnOCR.disabled = false;
  }
});

btnCopyText.addEventListener('click', async () => {
  const text = ocrOutput.value; if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    showToast('Copied!');
  } catch {
    ocrOutput.select();
    showToast('Press Ctrl+C to copy.');
  }
});


/* ============================================================
   INIT
   ============================================================ */
// Nothing to show until files are loaded
editCard.style.display  = 'none';
exportCard.style.display = 'none';
