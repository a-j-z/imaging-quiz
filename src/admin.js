import './style.css';
import { createViewer, segmentColor } from './viewer.js';

const DATA_BASE =
  import.meta.env.VITE_DATA_BASE ||
  `${window.location.origin}${import.meta.env.BASE_URL}data`;
const CASE_ID = 'ct001';
const WL = { soft: [400, 40], bone: [1800, 400], lung: [1500, -600], brain: [80, 40] };

const $ = (s) => document.querySelector(s);
const setMsg = (t) => ($('#footer-msg').textContent = t);
const viewer = createViewer($('#viewer'), { onMessage: setMsg });

async function run() {
  const { manifest } = await viewer.loadCase(DATA_BASE, CASE_ID);
  const segments = manifest.segments || [];
  $('#case-title').textContent = CASE_ID;
  $('#case-meta').textContent = `${manifest.files.length} slices, ${segments.length} segments`;
  $('#wl').addEventListener('change', (e) => viewer.setWindowLevel(...WL[e.target.value]));

  if (!manifest.seg) { setMsg('This case has no segmentation file.'); return; }
  const { layerCount, sliceCounts } = await viewer.loadSegmentation(
    `${DATA_BASE}/${CASE_ID}/${manifest.seg}`, segments, { countSlices: true }
  );

  const list = $('#seg-list');
  segments.forEach((s) => {
    const [r, g, b] = segmentColor(CASE_ID, s.number);
    const row = document.createElement('label');
    row.className = 'seg-row';
    row.innerHTML = `<input type="checkbox"><span class="swatch" style="background:rgb(${r},${g},${b})"></span><span class="seg-name"></span><span class="seg-num">#${s.number}: ${sliceCounts[s.number] ? sliceCounts[s.number] + ' slices' : 'empty'}</span>`;
    if (!sliceCounts[s.number]) row.classList.add('empty');
    row.querySelector('.seg-name').textContent = s.label;
    row.querySelector('input').addEventListener('change', (e) => viewer.setSegmentVisible(s.number, e.target.checked));
    list.appendChild(row);
  });
  setMsg(`Loaded ${manifest.files.length} slices and ${segments.length} segments (${layerCount} overlap layers).`);
}
run().catch((err) => { console.error(err); setMsg(`Error: ${err.message} (see browser console)`); });