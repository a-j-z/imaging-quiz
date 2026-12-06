import './style.css';
import {
  init as coreInit, RenderingEngine, Enums, imageLoader, volumeLoader, setVolumesForViewports,
} from '@cornerstonejs/core';
import { init as dicomImageLoaderInit } from '@cornerstonejs/dicom-image-loader';
import {
  init as toolsInit, addTool, ToolGroupManager, StackScrollTool, Enums as csToolsEnums,
} from '@cornerstonejs/tools';

const DATA_BASE =
  import.meta.env.VITE_DATA_BASE ||
  `${window.location.origin}${import.meta.env.BASE_URL}data`;
const CASE_ID = 'ct001';

const $ = (s) => document.querySelector(s);
const viewerEl = $('#viewer');
const setMsg = (t) => ($('#footer-msg').textContent = t);

const VIEWS = [
  { id: 'axial', orientation: Enums.OrientationAxis.AXIAL },
  { id: 'coronal', orientation: Enums.OrientationAxis.CORONAL },
  { id: 'sagittal', orientation: Enums.OrientationAxis.SAGITTAL },
];
const viewIds = VIEWS.map((v) => v.id);
let engine;

/* ---------- reference lines: where the other two views' slices cut this view ---------- */
const lines = {};
viewIds.forEach((v) => {
  lines[v] = {};
  viewIds.filter((o) => o !== v).forEach((o) => {
    const d = document.createElement('div');
    d.className = 'rl';
    $(`#vp-${v}`).parentElement.appendChild(d);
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
function queueRefLines() {
  if (refQueued) return;
  refQueued = true;
  requestAnimationFrame(() => { refQueued = false; updateRefLines(); });
}

/* ---------- layout: resize, cycle, draggable separators ---------- */
let resizeQueued = false;
function scheduleResize() {
  if (resizeQueued) return;
  resizeQueued = true;
  requestAnimationFrame(() => {
    resizeQueued = false;
    engine?.resize(true, true);
    updateRefLines();
  });
}
window.addEventListener('resize', scheduleResize);

$('#cycle').addEventListener('click', () => {
  document.querySelectorAll('.pane').forEach((p) => (p.dataset.slot = (+p.dataset.slot + 1) % 3));
  scheduleResize();
});

function makeDraggable(sepEl, axis) {
  sepEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    sepEl.setPointerCapture(e.pointerId);
    viewerEl.classList.add('dragging');
    const r = viewerEl.getBoundingClientRect();
    const move = (ev) => {
      const f = axis === 'x' ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height;
      const [lo, hi] = axis === 'x' ? [0.3, 0.75] : [0.25, 0.75];
      viewerEl.style.setProperty(axis === 'x' ? '--col' : '--row', `${Math.min(hi, Math.max(lo, f)) * 100}%`);
      scheduleResize();
    };
    const up = () => {
      sepEl.removeEventListener('pointermove', move);
      viewerEl.classList.remove('dragging');
      scheduleResize();
    };
    sepEl.addEventListener('pointermove', move);
    sepEl.addEventListener('pointerup', up, { once: true });
    sepEl.addEventListener('pointercancel', up, { once: true });
  });
}
makeDraggable($('#sep-v'), 'x');
makeDraggable($('#sep-h'), 'y');

// Don't leave keyboard focus on a clicked button (Space would re-trigger it)
document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b && e.detail > 0) b.blur();
});
viewerEl.addEventListener('contextmenu', (e) => e.preventDefault());

/* ---------- Space+drag = pan, Z+drag = zoom (own handlers with pointer capture) ---------- */
const held = new Set();
const currentMode = () => (held.has('Space') ? 'pan' : held.has('KeyZ') ? 'zoom' : '');
const syncMode = () => (viewerEl.dataset.mode = currentMode());
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !e.target.closest('button')) e.preventDefault();
  if ((e.code === 'Space' || e.code === 'KeyZ') && !e.repeat) { held.add(e.code); syncMode(); }
});
window.addEventListener('keyup', (e) => { if (held.delete(e.code)) syncMode(); });
window.addEventListener('blur', () => { held.clear(); syncMode(); });

function enablePanZoom(id) {
  const el = $(`#vp-${id}`);
  el.addEventListener('pointerdown', (e) => {
    const mode = currentMode();
    if (e.button !== 0 || !mode || !engine) return;
    e.preventDefault(); // also suppresses the legacy mouse events Cornerstone listens to
    el.setPointerCapture(e.pointerId); // keeps the drag alive wherever the cursor goes
    const vp = engine.getViewport(id);
    const rect = el.getBoundingClientRect();
    let last = [e.clientX - rect.left, e.clientY - rect.top];
    const startY = e.clientY;
    const startZoom = vp.getZoom();
    const move = (ev) => {
      const cur = [ev.clientX - rect.left, ev.clientY - rect.top];
      if (mode === 'pan') {
        const p0 = vp.canvasToWorld(last);
        const p1 = vp.canvasToWorld(cur);
        const d = p0.map((v, i) => v - p1[i]);
        const cam = vp.getCamera();
        vp.setCamera({
          position: cam.position.map((v, i) => v + d[i]),
          focalPoint: cam.focalPoint.map((v, i) => v + d[i]),
        });
      } else {
        const z = startZoom * Math.exp((startY - ev.clientY) * 0.01); // drag up = zoom in
        vp.setZoom(Math.min(40, Math.max(0.2, z)));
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
}
viewIds.forEach(enablePanZoom);

/* ---------- main ---------- */
async function run() {
  setMsg('Initializing…');
  await coreInit();
  await dicomImageLoaderInit();
  await toolsInit();

  const res = await fetch(`${DATA_BASE}/${CASE_ID}/manifest.json`);
  if (!res.ok) throw new Error(`manifest.json: HTTP ${res.status}`);
  const { files } = await res.json();
  const imageIds = files.map((f) => `wadouri:${DATA_BASE}/${CASE_ID}/${f}`);

  // Three orthographic viewports that will share one volume
  engine = new RenderingEngine('engine');
  VIEWS.forEach((v) =>
    engine.enableElement({
      viewportId: v.id,
      element: $(`#vp-${v.id}`),
      type: Enums.ViewportType.ORTHOGRAPHIC,
      defaultOptions: { orientation: v.orientation, background: [0, 0, 0] },
    })
  );

  // Scrolling: mouse wheel or right-click drag
  addTool(StackScrollTool);
  const tg = ToolGroupManager.createToolGroup('mainTools');
  tg.addTool(StackScrollTool.toolName);
  viewIds.forEach((id) => tg.addViewport(id, 'engine'));
  const { MouseBindings } = csToolsEnums;
  tg.setToolActive(StackScrollTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Wheel }, { mouseButton: MouseBindings.Secondary }],
  });

  // Cache every slice first. Volume views need each slice's metadata, which the
  // DICOM loader only learns once a slice has been downloaded.
  let n = 0;
  const queue = [...imageIds];
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (queue.length) {
      await imageLoader.loadAndCacheImage(queue.shift());
      setMsg(`Loading slices ${++n} / ${imageIds.length}…`);
    }
  }));

  const volumeId = `cornerstoneStreamingImageVolume:${CASE_ID}`;
  const volume = await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
  volume.load();
  await setVolumesForViewports(engine, [{ volumeId }], viewIds);

  // Window/level presets
  const applyWL = (w, l) => viewIds.forEach((id) => {
    const vp = engine.getViewport(id);
    vp.setProperties({ voiRange: { lower: l - w / 2, upper: l + w / 2 } });
    vp.render();
  });
  document.querySelectorAll('.wl[data-w]').forEach((btn) =>
    btn.addEventListener('click', () => {
      document.querySelectorAll('.wl').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      applyWL(+btn.dataset.w, +btn.dataset.l);
    })
  );
  applyWL(400, 40);

  // Zoom is shared across views; pan stays independent. Any camera change also moves reference lines.
  let syncing = false;
  viewIds.forEach((id) =>
    $(`#vp-${id}`).addEventListener(Enums.Events.CAMERA_MODIFIED, () => {
      queueRefLines();
      if (syncing) return;
      syncing = true;
      const z = engine.getViewport(id).getZoom();
      viewIds.filter((o) => o !== id).forEach((o) => {
        const vp = engine.getViewport(o);
        if (Math.abs(vp.getZoom() - z) > 1e-3) { vp.setZoom(z); vp.render(); }
      });
      syncing = false;
    })
  );

  // Slice counter (axial view only)
  const label = $('#slice-label');
  const updateLabel = () => {
    const vp = engine.getViewport('axial');
    label.textContent = `Slice ${vp.getSliceIndex() + 1} / ${vp.getNumberOfSlices()}`;
  };
  $('#vp-axial').addEventListener(Enums.Events.CAMERA_MODIFIED, updateLabel);
  updateLabel();

  engine.renderViewports(viewIds);
  updateRefLines();
  setMsg(`Loaded ${imageIds.length} slices.`);
}

run().catch((err) => {
  console.error(err);
  setMsg(`Error: ${err.message} (see browser console)`);
});