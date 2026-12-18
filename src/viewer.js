import {
  init as coreInit, RenderingEngine, Enums, imageLoader, volumeLoader,
  setVolumesForViewports, metaData, cache,
} from '@cornerstonejs/core';
import { init as dicomImageLoaderInit } from '@cornerstonejs/dicom-image-loader';
import {
  init as toolsInit, addTool, ToolGroupManager, StackScrollTool, segmentation,
  Enums as csToolsEnums,
} from '@cornerstonejs/tools';
import { adaptersSEG } from '@cornerstonejs/adapters';
import { TOOLS } from './tools.js';

const LABELMAP = csToolsEnums.SegmentationRepresentations.Labelmap;
const SEG_ID = 'caseSeg';
const VIEWS = [
  { id: 'axial', orientation: Enums.OrientationAxis.AXIAL },
  { id: 'coronal', orientation: Enums.OrientationAxis.CORONAL },
  { id: 'sagittal', orientation: Enums.OrientationAxis.SAGITTAL },
];
const viewIds = VIEWS.map((v) => v.id);

const MARKUP = `
  <div class="pane" data-slot="0"><div class="vp" id="vp-axial"></div><div id="slice-placeholder" hidden>Slice</div><div id="slice-label">Slice – / –</div></div>
  <div class="pane" data-slot="1"><div class="vp" id="vp-coronal"></div></div>
  <div class="pane" data-slot="2"><div class="vp" id="vp-sagittal"></div></div>
  <div class="sep v"></div><div class="sep h"></div>
  <button class="ib cycle" aria-label="Cycle views">
    <svg class="ic" width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>
  </button>`;

const HOTKEYS = { KeyM: 'marker', KeyS: 'scroll', KeyP: 'pan', KeyZ: 'zoom' };
const FULL = Enums.ImageQualityStatus?.FULL_RESOLUTION;
const isFull = (v) => (FULL !== undefined ? v === FULL : !!v);

/**
 * Teach Cornerstone each slice's geometry from the manifest, so the volume can be created
 * before any pixel data has downloaded. Returns a function that removes the provider again.
 */
function registerMeta(imageIds, m) {
  const index = new Map(imageIds.map((id, i) => [id, i]));
  const rowCos = m.iop.slice(0, 3), colCos = m.iop.slice(3, 6);
  const provider = (type, imageId) => {
    const i = index.get(imageId);
    if (i === undefined) return undefined;
    switch (type) {
      case 'imagePlaneModule':
        return {
          rows: m.rows, columns: m.columns, imageOrientationPatient: m.iop, rowCosines: rowCos, columnCosines: colCos,
          imagePositionPatient: m.ipp[i], pixelSpacing: m.pixelSpacing, rowPixelSpacing: m.pixelSpacing[0],
          columnPixelSpacing: m.pixelSpacing[1], sliceThickness: m.sliceThickness, frameOfReferenceUID: m.frameOfReferenceUID,
          usingDefaultValues: false,
        };
      case 'imagePixelModule':
        return {
          samplesPerPixel: m.samplesPerPixel, photometricInterpretation: m.photometric, rows: m.rows, columns: m.columns,
          bitsAllocated: m.bitsAllocated, bitsStored: m.bitsStored, highBit: m.highBit, pixelRepresentation: m.pixelRepresentation,
          planarConfiguration: 0, pixelAspectRatio: 1,
        };
      case 'generalSeriesModule':
        return { modality: m.modality, seriesInstanceUID: m.seriesUID, studyInstanceUID: m.studyUID };
      case 'instance': // the SEG decoder reads these without needing the slice to be downloaded
        return {
          Rows: m.rows, Columns: m.columns, ImagePositionPatient: m.ipp[i], ImageOrientationPatient: m.iop,
          PixelSpacing: m.pixelSpacing, FrameOfReferenceUID: m.frameOfReferenceUID, SeriesInstanceUID: m.seriesUID,
          StudyInstanceUID: m.studyUID, SOPInstanceUID: m.sop[i], SOPClassUID: m.sopClassUID, Modality: m.modality,
        };
      case 'sopCommonModule':
        return { sopClassUID: m.sopClassUID, sopInstanceUID: m.sop[i] };
      case 'generalImageModule':
        return { sopInstanceUID: m.sop[i], sopInstanceUid: m.sop[i], instanceNumber: i + 1 };
      case 'modalityLutModule':
        return { rescaleSlope: m.rescaleSlope, rescaleIntercept: m.rescaleIntercept, rescaleType: 'HU' };
      case 'voiLutModule':
        return m.windowCenter != null ? { windowCenter: m.windowCenter, windowWidth: m.windowWidth } : undefined;
      default:
        return undefined;
    }
  };
  metaData.addProvider(provider, 10000); // answered before the loader's own provider
  return () => metaData.removeProvider(provider);
}

/** Stable, well-separated color per segment: same case + segment number always gives the same color. */
export function segmentColor(caseId, n) {
  let h = 0;
  for (const c of caseId) h = (h * 31 + c.charCodeAt(0)) % 360;
  const hue = (h + n * 137.508) % 360, s = 0.85, l = 0.55;
  const k = (m) => (m + hue / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (m) => l - a * Math.max(-1, Math.min(k(m) - 3, Math.min(9 - k(m), 1)));
  return [f(0), f(8), f(4)].map((x) => Math.round(x * 255));
}

export function createViewer(container, { onMessage = () => {}, onMarker = () => {}, onProgress = () => {}, onToolChange = () => {} } = {}) {
  container.innerHTML = MARKUP;
  container.style.setProperty('--col', '62%');
  container.style.setProperty('--row', '50%');
  const $ = (s) => container.querySelector(s);
  const vpEl = (id) => $(`#vp-${id}`);
  let engine, imageIds = [], volumeId = '', caseId = '', segIds = [], layerValues = [], segLayers = [];
  const centerCache = new Map();
  let initialized = false, wired = false, ready = false, wl = [400, 40];
  let marker = null, markerEnabled = false, tol = 2.5; // marker = world point; tol = mm from a view's plane
  const prefetched = new Set();
  let segGen = 0;
  let progressTimer = null, unregisterMeta = null;  // makes every segmentation load's ids unique

  /* ---------- reference lines ---------- */
  const lines = {};
  viewIds.forEach((v) => {
    lines[v] = {};
    viewIds.filter((o) => o !== v).forEach((o) => {
      const d = document.createElement('div');
      d.className = 'rl';
      vpEl(v).parentElement.appendChild(d);
      lines[v][o] = d;
    });
  });
  const markerEls = {};
  viewIds.forEach((v) => {
    const d = document.createElement('div');
    d.className = 'marker';
    d.hidden = true;
    vpEl(v).parentElement.appendChild(d);
    markerEls[v] = d;
  });
  function updateMarkers() {
    viewIds.forEach((v) => {
      const el = markerEls[v];
      if (!marker || !engine) { el.hidden = true; return; }
      const vp = engine.getViewport(v);
      const cam = vp.getCamera();
      const off = Math.abs(marker.reduce((sum, x, i) => sum + (x - cam.focalPoint[i]) * cam.viewPlaneNormal[i], 0));
      if (off > tol) { el.hidden = true; return; }   // marker only shows on the slice it was placed on
      const c = vp.worldToCanvas(marker);
      el.style.left = `${c[0]}px`;
      el.style.top = `${c[1]}px`;
      el.hidden = false;
    });
  }

  function updateRefLines() {
    if (!engine) return;
    viewIds.forEach((v) => {
      const vp = engine.getViewport(v);
      viewIds.filter((o) => o !== v).forEach((o) => {
        const { focalPoint: f, viewPlaneNormal: n } = engine.getViewport(o).getCamera();
        const c0 = vp.worldToCanvas(f);
        const c1 = vp.worldToCanvas(f.map((x, i) => x + n[i] * 10));
        const vertical = Math.abs(c1[0] - c0[0]) > Math.abs(c1[1] - c0[1]);
        lines[v][o].style.cssText = vertical
          ? `left:${Math.round(c0[0])}px;top:0;width:1px;height:100%`
          : `left:0;top:${Math.round(c0[1])}px;width:100%;height:1px`;
      });
    });
    updateMarkers();
  }
  let refQueued = false;
  const queueRefLines = () => {
    if (refQueued) return;
    refQueued = true;
    requestAnimationFrame(() => { refQueued = false; updateRefLines(); });
  };

  /* ---------- layout ---------- */
  let resizeQueued = false;
  function scheduleResize() {
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(() => { resizeQueued = false; engine?.resize(true, true); updateRefLines(); });
  }
  window.addEventListener('resize', scheduleResize);
  // Layout changes (feedback text growing, a side panel opening) resize the viewer without a window
  // resize. Without this the marker overlay would stay behind while the image re-fits.
  new ResizeObserver(() => scheduleResize()).observe(container);
  $('.cycle').addEventListener('click', (e) => {
    container.querySelectorAll('.pane').forEach((p) => (p.dataset.slot = (+p.dataset.slot + 1) % 3));
    scheduleResize();
    if (e.detail > 0) e.currentTarget.blur();
  });
  function makeDraggable(sepEl, axis) {
    sepEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      sepEl.setPointerCapture(e.pointerId);
      container.classList.add('dragging');
      const r = container.getBoundingClientRect();
      const move = (ev) => {
        const f = axis === 'x' ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height;
        const [lo, hi] = axis === 'x' ? [0.3, 0.75] : [0.25, 0.75];
        container.style.setProperty(axis === 'x' ? '--col' : '--row', `${Math.min(hi, Math.max(lo, f)) * 100}%`);
        scheduleResize();
      };
      const up = () => {
        sepEl.removeEventListener('pointermove', move);
        container.classList.remove('dragging');
        scheduleResize();
      };
      sepEl.addEventListener('pointermove', move);
      sepEl.addEventListener('pointerup', up, { once: true });
      sepEl.addEventListener('pointercancel', up, { once: true });
    });
  }
  makeDraggable($('.sep.v'), 'x');
  makeDraggable($('.sep.h'), 'y');
  container.addEventListener('contextmenu', (e) => e.preventDefault());

  /* ---------- Space+drag pan, Z+drag zoom ---------- */
  // What does a left click do? One tool is selected at a time; holding Space temporarily pans.
  let tool = 'marker', spaceHeld = false, scrollGroup = null;
  const effectiveTool = () => (spaceHeld ? 'pan' : tool);
  function syncTool() {
    container.dataset.tool = effectiveTool();
    // The mouse wheel always scrolls; left-drag scrolls only while the Scroll tool is in use
    // setToolActive only adds bindings, so clear the old ones or left-drag and touch keep scrolling
    scrollGroup?.setToolPassive(StackScrollTool.toolName, { removeAllBindings: true });
    scrollGroup?.setToolActive(StackScrollTool.toolName, {
      bindings: [
        { mouseButton: csToolsEnums.MouseBindings.Wheel },
        ...(effectiveTool() === 'scroll' ? [{ mouseButton: csToolsEnums.MouseBindings.Primary }] : []),
      ],
    });
  }
  function setTool(name) {
    if (!TOOLS.includes(name)) return;
    tool = name;
    syncTool();
    onToolChange(tool);
  }
  syncTool();
  window.addEventListener('keydown', (e) => {
    if (e.target.closest?.('input, textarea, select') || document.querySelector('dialog[open]')) return;
    if (e.code === 'Space') {
      if (!e.target.closest?.('button')) e.preventDefault();
      if (!e.repeat) { spaceHeld = true; syncTool(); }
      return;
    }
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (HOTKEYS[e.code]) setTool(HOTKEYS[e.code]);
  });
  window.addEventListener('keyup', (e) => { if (e.code === 'Space') { spaceHeld = false; syncTool(); } });
  window.addEventListener('blur', () => { spaceHeld = false; syncTool(); });

  viewIds.forEach((id) => {
    const el = vpEl(id);
    el.addEventListener('pointerdown', (e) => {
      const mode = effectiveTool();
      if (e.button !== 0 || !engine) return;
      if (mode === 'scroll') return; // Cornerstone's scroll tool handles this drag
      if (mode === 'marker') { if (markerEnabled) startMarkerDrag(e, id, el); return; }
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      const vp = engine.getViewport(id);
      const rect = el.getBoundingClientRect();
      let last = [e.clientX - rect.left, e.clientY - rect.top];
      const startY = e.clientY, startZoom = vp.getZoom();
      const move = (ev) => {
        const cur = [ev.clientX - rect.left, ev.clientY - rect.top];
        if (mode === 'pan') {
          const p0 = vp.canvasToWorld(last), p1 = vp.canvasToWorld(cur);
          const d = p0.map((v, i) => v - p1[i]);
          const cam = vp.getCamera();
          vp.setCamera({
            position: cam.position.map((v, i) => v + d[i]),
            focalPoint: cam.focalPoint.map((v, i) => v + d[i]),
          });
        } else {
          vp.setZoom(Math.min(40, Math.max(0.2, startZoom * Math.exp((startY - ev.clientY) * 0.01))));
        }
        vp.render();
        last = cur;
      };
      const end = () => {
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', end);
        el.removeEventListener('pointercancel', end);
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', end);
      el.addEventListener('pointercancel', end);
    });
  });

  /* ---------- public API ---------- */
  function setWindowLevel(w, l) {
    wl = [w, l];
    if (!ready) return;
    viewIds.forEach((id) => {
      const vp = engine.getViewport(id);
      vp.setProperties({ voiRange: { lower: l - w / 2, upper: l + w / 2 } });
      vp.render();
    });
  }

  // Which CT slice is the axial view showing, and has its pixel data arrived yet?
  function nearestSlice(p) {
    let best = 0, bestD = Infinity;
    imageIds.forEach((imgId, s) => {
      const m = metaData.get('imagePlaneModule', imgId);
      const d = Math.abs(dot(sub(p, m.imagePositionPatient), cross(m.rowCosines, m.columnCosines)));
      if (d < bestD) { bestD = d; best = s; }
    });
    return best;
  }
  function updatePlaceholder() {
    const ph = $('#slice-placeholder');
    const vol = ready ? cache.getVolume(volumeId) : null;
    const frames = vol?.cachedFrames;
    if (!Array.isArray(frames)) { ph.hidden = true; return; }
    const vp = engine.getViewport('axial');
    const s = nearestSlice(vp.getCamera().focalPoint);
    const frame = vol.imageIds ? vol.imageIds.indexOf(imageIds[s]) : s;
    ph.textContent = `Slice ${vp.getSliceIndex() + 1}`;
    ph.hidden = isFull(frames[frame >= 0 ? frame : s]);
  }
  function watchLoading() {
    clearInterval(progressTimer);
    const tick = () => {
      const frames = cache.getVolume(volumeId)?.cachedFrames;
      const total = imageIds.length;
      const n = Array.isArray(frames) ? frames.filter(isFull).length : total;
      onProgress(n, total);
      updatePlaceholder();
      if (n >= total) clearInterval(progressTimer);
    };
    progressTimer = setInterval(tick, 400);
    tick();
  }

  /**
   * Download the volume's slices, nearest the axial slice on screen first. The choice is made again
   * before every request, so it follows scrolling and jumps (used instead of volume.load()).
   */
  let loadGen = 0, keptIds = [];
  function loadNearestFirst(volume) {
    const gen = ++loadGen; // a newer case stops the older downloads
    const order = new Map(imageIds.map((id, i) => [id, i]));
    const pending = new Set(volume.getImageLoadRequests(5));
    volume.loadStatus.loading = true;
    const onScreen = () => nearestSlice(engine.getViewport('axial').getCamera().focalPoint);
    const worker = async () => {
      while (pending.size && gen === loadGen) {
        const focus = onScreen();
        let next, best = Infinity;
        for (const r of pending) {
          const d = Math.abs(order.get(r.imageId) - focus);
          if (d < best) { best = d; next = r; }
        }
        pending.delete(next);
        try {
          await next.callLoadImage(next.imageId, next.imageIdIndex, next.options);
          if (gen === loadGen && order.get(next.imageId) === onScreen()) engine.renderViewports(viewIds);
        } catch (err) { console.warn('Slice failed to load', next.imageId, err); }
      }
    };
    // Six downloads at a time; a failed slice must not leave the volume marked as loading
    Promise.all(Array.from({ length: 6 }, worker)).then(() => { if (gen === loadGen) volume.loadStatus.loading = false; });
  }

  /** Free the memory of a case we are leaving (best effort). */
  function releaseCase(prev) {
    prev.segIds.forEach((sid) => {
      viewIds.forEach((id) => {
        try { segmentation.removeSegmentationRepresentations(id, { segmentationId: sid, type: LABELMAP }); } catch (e) { /* already gone */ }
      });
      try { segmentation.removeSegmentation(sid); } catch (e) { /* already gone */ }
    });
    try { cache.getVolume(prev.volumeId)?.cancelLoading?.(); } catch (e) { /* not loading */ }
    try { prev.unregister?.(); } catch (e) { /* already gone */ }
    try { cache.removeVolumeLoadObject(prev.volumeId); } catch (e) { /* already gone */ }
    // Keep the slices of the case just left (quizzes often switch back); free the one before it
    keptIds.filter((id) => !imageIds.includes(id) && !prev.imageIds.includes(id))
      .forEach((id) => { try { cache.removeImageLoadObject(id); } catch (e) { /* already gone */ } });
    keptIds = prev.imageIds;
  }

  /** Load a case (CT only; call loadSegmentation next). Can be called again to switch cases. */
  async function loadCase(dataBase, id) {
    onMessage('Initializing…');
    if (!initialized) {
      await coreInit();
      await dicomImageLoaderInit();
      await toolsInit();
      initialized = true;
    }
    const res = await fetch(`${dataBase}/${id}/manifest.json`, { cache: 'no-cache' }); // never use a stale copy
    if (!res.ok) throw new Error(`manifest.json: HTTP ${res.status}`);
    const manifest = await res.json();
    const progressive = !!manifest.meta && !location.search.includes('preload');
    const newIds = manifest.files.map((f) => `wadouri:${dataBase}/${id}/${f}`);

    if (!engine) {
      engine = new RenderingEngine('engine');
      VIEWS.forEach((v) => engine.enableElement({
        viewportId: v.id,
        element: vpEl(v.id),
        type: Enums.ViewportType.ORTHOGRAPHIC,
        defaultOptions: { orientation: v.orientation, background: [0, 0, 0] },
      }));
      // Scroll: wheel or right-click drag
      addTool(StackScrollTool);
      const tg = ToolGroupManager.createToolGroup('mainTools');
      tg.addTool(StackScrollTool.toolName);
      viewIds.forEach((v) => tg.addViewport(v, 'engine'));
      scrollGroup = tg;
      syncTool();
    }

    if (!progressive) {
      // Old manifests have no geometry: download every slice first so Cornerstone learns it
      let n = 0;
      const queue = [...newIds];
      await Promise.all(Array.from({ length: 8 }, async () => {
        while (queue.length) {
          await imageLoader.loadAndCacheImage(queue.shift());
          onMessage(`Loading slices ${++n} / ${newIds.length}…`);
        }
      }));
    }

    const prev = { volumeId, imageIds, segIds, unregister: unregisterMeta };
    caseId = id; imageIds = newIds; segIds = []; layerValues = []; segLayers = [];
    centerCache.clear();
    marker = null; ready = false;
    unregisterMeta = progressive ? registerMeta(newIds, manifest.meta) : null; // before the volume is created
    volumeId = `cornerstoneStreamingImageVolume:${id}`;
    const volume = await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
    await setVolumesForViewports(engine, [{ volumeId }], viewIds);
    if (prev.volumeId && prev.volumeId !== volumeId) {
      releaseCase(prev);
      viewIds.forEach((v) => engine.getViewport(v).resetCamera());
    }
    ready = true;
    setWindowLevel(...wl);
    loadNearestFirst(volume);
    watchLoading();

    // A marker shows on a view while that view's slice is within half a voxel of it
    if (imageIds.length > 1) {
      const m0 = metaData.get('imagePlaneModule', imageIds[0]);
      const m1 = metaData.get('imagePlaneModule', imageIds[1]);
      const gap = Math.hypot(...m1.imagePositionPatient.map((v, i) => v - m0.imagePositionPatient[i]));
      tol = 0.5 * Math.max(gap, m0.rowPixelSpacing, m0.columnPixelSpacing);
    }

    if (!wired) {
      wired = true;
      // Shared zoom, independent pan, reference lines
      let syncing = false;
      viewIds.forEach((v) => vpEl(v).addEventListener(Enums.Events.CAMERA_MODIFIED, () => {
        queueRefLines();
        if (syncing) return;
        syncing = true;
        const z = engine.getViewport(v).getZoom();
        viewIds.filter((o) => o !== v).forEach((o) => {
          const vp = engine.getViewport(o);
          if (Math.abs(vp.getZoom() - z) > 1e-3) { vp.setZoom(z); vp.render(); }
        });
        syncing = false;
      }));
      const label = $('#slice-label');
      vpEl('axial').addEventListener(Enums.Events.CAMERA_MODIFIED, () => {
        updatePlaceholder();
        const vp = engine.getViewport('axial');
        label.textContent = `Slice ${vp.getSliceIndex() + 1} / ${vp.getNumberOfSlices()}`;
      });
    }
    const axial = engine.getViewport('axial');
    $('#slice-label').textContent = `Slice ${axial.getSliceIndex() + 1} / ${axial.getNumberOfSlices()}`;

    engine.renderViewports(viewIds);
    updateRefLines();
    return { manifest, imageIds };
  }

  /**
   * Load a DICOM SEG onto the loaded CT. Segments start hidden, each with a stable color.
   * Overlapping segments arrive as several labelmap "layers"; each layer becomes its own segmentation.
   * Returns { layerCount, sliceCounts } where sliceCounts[segmentNumber] = slices containing that segment.
   */
  /** Remove the current segmentation (display layers and their label images) from the viewer. */
  function unloadSegmentation() {
    segIds.forEach((sid) => {
      viewIds.forEach((id) => {
        try { segmentation.removeSegmentationRepresentations(id, { segmentationId: sid, type: LABELMAP }); } catch (e) { /* already gone */ }
      });
      try { segmentation.removeSegmentation(sid); } catch (e) { /* already gone */ }
    });
    segLayers.forEach((imgs) => imgs.forEach((img) => { try { cache.removeImageLoadObject(img.imageId); } catch (e) { /* already gone */ } }));
    segIds = []; layerValues = []; segLayers = [];
    centerCache.clear();
  }

  /**
   * Load a SEG file. By default it replaces whatever segmentation was loaded; with { append: true, number }
   * it adds one more single-segment file next to the ones already loaded (used by the admin page).
   * Returns { layerCount, sliceCounts }; sliceCounts is only filled in when countSlices is true.
   */
  async function loadSegmentation(segUrl, segments = [], { countSlices = false, append = false, number = null } = {}) {
    if (!append) unloadSegmentation();
    onMessage('Loading segmentation…');
    const buf = await (await fetch(segUrl)).arrayBuffer();
    await new Promise((r) => setTimeout(r, 20)); // let the page repaint before the heavy decode

    const decode = () => adaptersSEG.Cornerstone3D.Segmentation.createFromDICOMSegBuffer(
      imageIds, buf, { metadataProvider: metaData }
    );
    let out;
    try {
      out = await decode();
    } catch (err) {
      // Some setups need the CT slices in the image cache: load them, then try once more
      console.warn('SEG decode failed; caching the CT slices and retrying', err);
      for (const id of imageIds.filter((x) => !cache.getImage(x))) await imageLoader.loadAndCacheImage(id);
      out = await decode();
    }
    const raw = out.labelMapImages;
    if (!raw) throw new Error(`Unexpected SEG result (keys: ${Object.keys(out).join(', ')})`);
    const layerImgs = Array.isArray(raw[0]) ? raw : [raw];

    const base = segIds.length;
    const gen = ++segGen;
    const newSegIds = layerImgs.map((_, k) => `${SEG_ID}-${caseId}-${gen}-${k}`);
    segIds = [...segIds, ...newSegIds];
    segLayers = [...segLayers, ...layerImgs];
    if (!append) centerCache.clear();
    segmentation.addSegmentations(layerImgs.map((imgs, k) => ({
      segmentationId: newSegIds[k],
      representation: { type: LABELMAP, data: { imageIds: imgs.map((img) => img.imageId) } },
    })));
    // Nothing is attached to the viewports yet: segments appear only when shown (see setSegmentVisible)

    if (number != null) layerImgs.forEach((_, k) => { layerValues[base + k] = new Set([number]); });

    const sliceCounts = {};
    if (countSlices) {
      layerImgs.forEach((imgs, k) => {
        const inLayer = new Set();
        for (const img of imgs) {
          const px = img.voxelManager?.getScalarData?.() ?? img.getPixelData?.();
          if (!px) continue;
          const seen = new Set();
          for (let i = 0; i < px.length; i++) if (px[i]) seen.add(px[i]);
          seen.forEach((v) => { sliceCounts[v] = (sliceCounts[v] || 0) + 1; inLayer.add(v); });
        }
        layerValues[base + k] = inLayer;
      });
    }
    return { layerCount: layerImgs.length, sliceCounts };
  }

  // Show = attach the segment's layer to all three viewports (with its color).
  // Hide = detach it, so no fill or outline can remain. Calls run one after another.
  let chain = Promise.resolve();
  function setSegmentVisible(number, visible, color = null) {
    const rgb = color ?? segmentColor(caseId, number); // an explicit color overrides the stable random one
    chain = chain.then(async () => {
      const remove =
        segmentation.removeSegmentationRepresentations ??
        segmentation.removeSegmentationRepresentationsFromViewport;
      if (!visible && !remove) throw new Error('No function to remove segmentation representations in this version');
      for (let k = 0; k < segIds.length; k++) {
        if (layerValues[k] && !layerValues[k].has(number)) continue;
        const spec = { segmentationId: segIds[k], type: LABELMAP };
        if (visible) {
          await Promise.all(viewIds.map((id) => segmentation.addSegmentationRepresentations(id, [spec])));
          viewIds.forEach((id) => {
            segmentation.config.color.setSegmentIndexColor(id, spec.segmentationId, number, [...rgb, 255]);
            segmentation.config.visibility.setSegmentIndexVisibility(id, spec, number, true);
          });
        } else {
          viewIds.forEach((id) => remove(id, spec));
        }
      }
      engine.renderViewports(viewIds);
    }).catch((err) => { console.error(err); onMessage(`Error: ${err.message}`); });
    return chain;
  }

  /** World position of the center of a segment's bounding box (null if the segment is empty). */
  function segmentCenter(number) {
    if (centerCache.has(number)) return centerCache.get(number);
    let minC = Infinity, maxC = -1, minR = Infinity, maxR = -1, minS = Infinity, maxS = -1;
    segLayers.forEach((imgs, k) => {
      if (layerValues[k] && !layerValues[k].has(number)) return;
      imgs.forEach((img, s) => {
        const px = img.voxelManager?.getScalarData?.() ?? img.getPixelData?.();
        if (!px) return;
        const cols = img.columns;
        for (let i = 0; i < px.length; i++) {
          if (px[i] !== number) continue;
          const r = (i / cols) | 0, c = i - r * cols;
          if (c < minC) minC = c; if (c > maxC) maxC = c;
          if (r < minR) minR = r; if (r > maxR) maxR = r;
          if (s < minS) minS = s; if (s > maxS) maxS = s;
        }
      });
    });
    if (maxS < 0) return null;
    // pixel (column c, row r) of slice s -> world position, using that slice's geometry
    const at = (s, c, r) => {
      const p = metaData.get('imagePlaneModule', imageIds[s]);
      return [0, 1, 2].map((i) =>
        p.imagePositionPatient[i] + c * p.columnPixelSpacing * p.rowCosines[i] + r * p.rowPixelSpacing * p.columnCosines[i]);
    };
    const cMid = (minC + maxC) / 2, rMid = (minR + maxR) / 2;
    const a = at(minS, cMid, rMid), b = at(maxS, cMid, rMid);
    const center = a.map((v, i) => (v + b[i]) / 2);
    centerCache.set(number, center);
    return center;
  }

  /** Pan all three views so the segment's bounding-box center is at the middle, on its slice. Zoom is unchanged. */
  function centerOnPoint(p) {
    viewIds.forEach((id) => {
      const vp = engine.getViewport(id);
      const cam = vp.getCamera();
      const d = p.map((x, i) => x - cam.focalPoint[i]);
      vp.setCamera({ position: cam.position.map((x, i) => x + d[i]), focalPoint: [...p] });
      vp.render();
    });
    return true;
  }
  function centerOnSegment(number) {
    const p = segmentCenter(number);
    return p ? centerOnPoint(p) : false;
  }

  /* ---------- marker (the student's answer) ---------- */
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

  function clampToVolume(p) {
    const b = engine.getViewport('axial').getBounds?.();
    if (!Array.isArray(b) || b.length < 6 || b.some((x) => !Number.isFinite(x))) return p;
    return p.map((v, i) => Math.min(Math.max(v, b[2 * i]), b[2 * i + 1]));
  }
  // Move views so their slices pass through p. Only the slice changes; pan and zoom are untouched.
  function slideViewsTo(p, exceptId) {
    viewIds.filter((o) => o !== exceptId).forEach((o) => {
      const w = engine.getViewport(o);
      const cam = w.getCamera();
      const n = cam.viewPlaneNormal;
      const dist = dot(sub(p, cam.focalPoint), n);
      const d = n.map((x) => x * dist);
      w.setCamera({ position: cam.position.map((v, i) => v + d[i]), focalPoint: cam.focalPoint.map((v, i) => v + d[i]) });
      w.render();
    });
  }
  function placeMarker(id, canvasPos) {
    marker = clampToVolume(engine.getViewport(id).canvasToWorld(canvasPos));
    slideViewsTo(marker, id);   // crosshair behavior: the other two views jump to the marker
    updateRefLines();
    onMarker(marker);
  }
  function startMarkerDrag(e, id, el) {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    const rect = el.getBoundingClientRect();
    const put = (ev) => placeMarker(id, [ev.clientX - rect.left, ev.clientY - rect.top]);
    put(e);
    const end = () => {
      el.removeEventListener('pointermove', put);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
    };
    el.addEventListener('pointermove', put);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }
  function setMarkerEnabled(on) { markerEnabled = on; container.dataset.marker = on ? '1' : ''; }
  function getMarker() { return marker ? [...marker] : null; }
  function setMarker(p) {
    marker = p ? [...p] : null;
    if (marker) slideViewsTo(marker, null);
    updateRefLines();
    onMarker(getMarker());
  }
  function clearMarker() { setMarker(null); }
  function resetView() {
    viewIds.forEach((v) => { const vp = engine.getViewport(v); vp.resetCamera(); vp.render(); });
    clearMarker();
  }

  /** Is world point p inside the given segment? Also returns its distance (mm) to the segment's center. */
  function gradeMarker(number, p) {
    let best = 0, bestD = Infinity;
    imageIds.forEach((imgId, s) => {
      const m = metaData.get('imagePlaneModule', imgId);
      const d = Math.abs(dot(sub(p, m.imagePositionPatient), cross(m.rowCosines, m.columnCosines)));
      if (d < bestD) { bestD = d; best = s; }
    });
    const m = metaData.get('imagePlaneModule', imageIds[best]);
    const v = sub(p, m.imagePositionPatient);
    const c = Math.round(dot(v, m.rowCosines) / m.columnPixelSpacing);
    const r = Math.round(dot(v, m.columnCosines) / m.rowPixelSpacing);
    let hit = false;
    segLayers.forEach((imgs) => {
      const img = imgs[best];
      if (!img || c < 0 || r < 0 || c >= img.columns || r >= img.rows) return;
      const px = img.voxelManager?.getScalarData?.() ?? img.getPixelData?.();
      if (px && px[r * img.columns + c] === number) hit = true;
    });
    return { hit, distance: hit ? 0 : distanceToSegment(number, p) };
  }

  /** Straight-line distance (mm) from a world point to the nearest voxel of a segment (null if the segment is empty). */
  function distanceToSegment(number, p) {
    let best = Infinity;
    segLayers.forEach((imgs, k) => {
      if (layerValues[k] && !layerValues[k].has(number)) return;
      imgs.forEach((img, s) => {
        const px = img.voxelManager?.getScalarData?.() ?? img.getPixelData?.();
        if (!px) return;
        const m = metaData.get('imagePlaneModule', imageIds[s]);
        const cols = img.columns;
        const [ox, oy, oz] = m.imagePositionPatient;
        const rc = m.rowCosines, cc = m.columnCosines;
        const dc = m.columnPixelSpacing, dr = m.rowPixelSpacing;
        const rx = p[0] - ox, ry = p[1] - oy, rz = p[2] - oz;   // marker relative to this slice's origin
        for (let i = 0; i < px.length; i++) {
          if (px[i] !== number) continue;
          const r = (i / cols) | 0, c = i - r * cols;
          const ex = rx - c * dc * rc[0] - r * dr * cc[0];
          const ey = ry - c * dc * rc[1] - r * dr * cc[1];
          const ez = rz - c * dc * rc[2] - r * dr * cc[2];
          const d2 = ex * ex + ey * ey + ez * ez;
          if (d2 < best) best = d2;
        }
      });
    });
    return Number.isFinite(best) ? Math.sqrt(best) : null;
  }

  /** Load a case's slices into the viewer's own memory in the background, ready for a later switch. */
  async function prefetchCase(dataBase, id) {
    if (prefetched.has(id) || id === caseId) return;
    prefetched.add(id);
    try {
      // Let the case on screen finish first, so the two downloads do not compete
      while (cache.getVolume(volumeId)?.loadStatus.loading) await new Promise((r) => setTimeout(r, 500));
      const manifest = await (await fetch(`${dataBase}/${id}/manifest.json`, { cache: 'no-cache' })).json();
      const queue = manifest.files.map((f) => `wadouri:${dataBase}/${id}/${f}`);
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (queue.length) await imageLoader.loadAndCacheImage(queue.shift()).catch(() => {});
      }));
    } catch (err) { console.warn('Prefetch failed for', id, err); }
    finally { prefetched.delete(id); } // already-cached slices cost nothing, so asking again is fine
  }

  return { centerOnPoint, setTool, getTool: () => tool, unloadSegmentation, setMarkerEnabled, getMarker, setMarker, clearMarker, resetView, gradeMarker, prefetchCase, centerOnSegment, loadCase, loadSegmentation, setSegmentVisible, setWindowLevel };
}