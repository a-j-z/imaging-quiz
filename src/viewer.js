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

const LABELMAP = csToolsEnums.SegmentationRepresentations.Labelmap;
const SEG_ID = 'caseSeg';
const VIEWS = [
  { id: 'axial', orientation: Enums.OrientationAxis.AXIAL },
  { id: 'coronal', orientation: Enums.OrientationAxis.CORONAL },
  { id: 'sagittal', orientation: Enums.OrientationAxis.SAGITTAL },
];
const viewIds = VIEWS.map((v) => v.id);

const MARKUP = `
  <div class="pane" data-slot="0"><div class="vp" id="vp-axial"></div><div id="slice-label">Slice – / –</div></div>
  <div class="pane" data-slot="1"><div class="vp" id="vp-coronal"></div></div>
  <div class="pane" data-slot="2"><div class="vp" id="vp-sagittal"></div></div>
  <div class="sep v"></div><div class="sep h"></div>
  <button class="ib cycle" aria-label="Cycle views">
    <svg class="ic" width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>
  </button>`;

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

export function createViewer(container, { onMessage = () => {} } = {}) {
  container.innerHTML = MARKUP;
  container.style.setProperty('--col', '62%');
  container.style.setProperty('--row', '50%');
  const $ = (s) => container.querySelector(s);
  const vpEl = (id) => $(`#vp-${id}`);
  let engine, imageIds = [], volumeId = '', caseId = '', segIds = [], layerValues = [];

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
  const held = new Set();
  const currentMode = () => (held.has('Space') ? 'pan' : held.has('KeyZ') ? 'zoom' : '');
  const syncMode = () => (container.dataset.mode = currentMode());
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !e.target.closest('button, input, select, textarea')) e.preventDefault();
    if ((e.code === 'Space' || e.code === 'KeyZ') && !e.repeat) { held.add(e.code); syncMode(); }
  });
  window.addEventListener('keyup', (e) => { if (held.delete(e.code)) syncMode(); });
  window.addEventListener('blur', () => { held.clear(); syncMode(); });

  viewIds.forEach((id) => {
    const el = vpEl(id);
    el.addEventListener('pointerdown', (e) => {
      const mode = currentMode();
      if (e.button !== 0 || !mode || !engine) return;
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
    viewIds.forEach((id) => {
      const vp = engine.getViewport(id);
      vp.setProperties({ voiRange: { lower: l - w / 2, upper: l + w / 2 } });
      vp.render();
    });
  }

  async function loadCase(dataBase, id) {
    caseId = id;
    onMessage('Initializing…');
    await coreInit();
    await dicomImageLoaderInit();
    await toolsInit();

    const res = await fetch(`${dataBase}/${id}/manifest.json`);
    if (!res.ok) throw new Error(`manifest.json: HTTP ${res.status}`);
    const manifest = await res.json();
    imageIds = manifest.files.map((f) => `wadouri:${dataBase}/${id}/${f}`);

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
    const { MouseBindings } = csToolsEnums;
    tg.setToolActive(StackScrollTool.toolName, {
      bindings: [{ mouseButton: MouseBindings.Wheel }, { mouseButton: MouseBindings.Secondary }],
    });

    // Cache all slices first (volume views need each slice's metadata)
    let n = 0;
    const queue = [...imageIds];
    await Promise.all(Array.from({ length: 8 }, async () => {
      while (queue.length) {
        await imageLoader.loadAndCacheImage(queue.shift());
        onMessage(`Loading slices ${++n} / ${imageIds.length}…`);
      }
    }));

    volumeId = `cornerstoneStreamingImageVolume:${id}`;
    const volume = await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
    volume.load();
    await setVolumesForViewports(engine, [{ volumeId }], viewIds);
    setWindowLevel(400, 40);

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
    const updateLabel = () => {
      const vp = engine.getViewport('axial');
      label.textContent = `Slice ${vp.getSliceIndex() + 1} / ${vp.getNumberOfSlices()}`;
    };
    vpEl('axial').addEventListener(Enums.Events.CAMERA_MODIFIED, updateLabel);
    updateLabel();

    engine.renderViewports(viewIds);
    updateRefLines();
    return { manifest, imageIds };
  }

  /**
   * Load a DICOM SEG onto the loaded CT. Segments start hidden, each with a stable color.
   * Overlapping segments arrive as several labelmap "layers"; each layer becomes its own segmentation.
   * Returns { layerCount, sliceCounts } where sliceCounts[segmentNumber] = slices containing that segment.
   */
  async function loadSegmentation(segUrl, segments = [], { countSlices = false } = {}) {
    onMessage('Loading segmentation…');
    const buf = await (await fetch(segUrl)).arrayBuffer();

    // The adapter reads each CT slice from the image cache; make sure all are still there
    const missing = imageIds.filter((id) => !cache.getImage(id));
    for (const id of missing) await imageLoader.loadAndCacheImage(id);

    const out = await adaptersSEG.Cornerstone3D.Segmentation.createFromDICOMSegBuffer(
      imageIds, buf, { metadataProvider: metaData }
    );
    const raw = out.labelMapImages;
    if (!raw) throw new Error(`Unexpected SEG result (keys: ${Object.keys(out).join(', ')})`);
    const layerImgs = Array.isArray(raw[0]) ? raw : [raw];

    segIds = layerImgs.map((_, k) => `${SEG_ID}-${k}`);
    segmentation.addSegmentations(layerImgs.map((imgs, k) => ({
      segmentationId: segIds[k],
      representation: { type: LABELMAP, data: { imageIds: imgs.map((img) => img.imageId) } },
    })));
    // Nothing is attached to the viewports yet: segments appear only when shown (see setSegmentVisible)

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
        layerValues[k] = inLayer;
        console.info(`SEG layer ${k} (${segIds[k]}) contains segment values:`, [...inLayer]);
      });
    }
    return { layerCount: layerImgs.length, sliceCounts };
  }

  // Show = attach the segment's layer to all three viewports (with its color).
  // Hide = detach it, so no fill or outline can remain. Calls run one after another.
  let chain = Promise.resolve();
  function setSegmentVisible(number, visible) {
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
            segmentation.config.color.setSegmentIndexColor(id, spec.segmentationId, number, [...segmentColor(caseId, number), 255]);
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

  return { loadCase, loadSegmentation, setSegmentVisible, setWindowLevel };
}