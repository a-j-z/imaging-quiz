import { init as coreInit, RenderingEngine, Enums } from '@cornerstonejs/core';
import { init as dicomImageLoaderInit } from '@cornerstonejs/dicom-image-loader';
import {
  init as toolsInit,
  addTool,
  ToolGroupManager,
  PanTool,
  ZoomTool,
  WindowLevelTool,
  StackScrollTool,
  Enums as csToolsEnums,
} from '@cornerstonejs/tools';

// Where the DICOMs live. Local repo by default; set VITE_DATA_BASE to use R2 later.
const DATA_BASE =
  import.meta.env.VITE_DATA_BASE ||
  `${window.location.origin}${import.meta.env.BASE_URL}data`;
const CASE_ID = 'ct001';

const statusEl = document.getElementById('status');
const setStatus = (t) => (statusEl.textContent = t);

async function run() {
  setStatus('Initializing Cornerstone…');
  await coreInit();
  await dicomImageLoaderInit();
  await toolsInit();

  // Load the ordered file list for this case
  setStatus('Fetching manifest…');
  const res = await fetch(`${DATA_BASE}/${CASE_ID}/manifest.json`);
  if (!res.ok) throw new Error(`manifest.json: HTTP ${res.status}`);
  const { files } = await res.json();
  const imageIds = files.map((f) => `wadouri:${DATA_BASE}/${CASE_ID}/${f}`);

  // Viewport
  const element = document.getElementById('viewport');
  element.oncontextmenu = (e) => e.preventDefault(); // allow right-drag zoom

  const renderingEngineId = 'engine';
  const viewportId = 'ctStack';
  const renderingEngine = new RenderingEngine(renderingEngineId);
  renderingEngine.enableElement({
    viewportId,
    element,
    type: Enums.ViewportType.STACK,
  });

  // Tools: pan / zoom / window-level / scroll
  [PanTool, ZoomTool, WindowLevelTool, StackScrollTool].forEach(addTool);
  const toolGroup = ToolGroupManager.createToolGroup('mainTools');
  toolGroup.addTool(WindowLevelTool.toolName);
  toolGroup.addTool(PanTool.toolName);
  toolGroup.addTool(ZoomTool.toolName);
  toolGroup.addTool(StackScrollTool.toolName);
  toolGroup.addViewport(viewportId, renderingEngineId);

  const { MouseBindings } = csToolsEnums;
  toolGroup.setToolActive(WindowLevelTool.toolName, { bindings: [{ mouseButton: MouseBindings.Primary }] });
  toolGroup.setToolActive(ZoomTool.toolName, { bindings: [{ mouseButton: MouseBindings.Secondary }] });
  toolGroup.setToolActive(PanTool.toolName, { bindings: [{ mouseButton: MouseBindings.Auxiliary }] });
  toolGroup.setToolActive(StackScrollTool.toolName, { bindings: [{ mouseButton: MouseBindings.Wheel }] });

  // Show the middle slice
  setStatus(`Loading ${imageIds.length} slices…`);
  const viewport = renderingEngine.getViewport(viewportId);
  await viewport.setStack(imageIds, Math.floor(imageIds.length / 2));
  viewport.render();
  setStatus(`Loaded ${imageIds.length} slices from case ${CASE_ID}`);
}

run().catch((err) => {
  console.error(err);
  setStatus(`Error: ${err.message} (see browser console)`);
});