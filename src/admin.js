import './style.css';
import { createViewer, segmentColor } from './viewer.js';
import { isAdmin } from './session.js';
import { supabase } from './supabase.js';

const DATA_BASE =
  import.meta.env.VITE_DATA_BASE ||
  `${window.location.origin}${import.meta.env.BASE_URL}data`;
const WL = { soft: [400, 40], bone: [1800, 400], lung: [1500, -600], brain: [80, 40] };

const $ = (s) => document.querySelector(s);
const setMsg = (t) => ($('#footer-msg').textContent = t);
const viewer = createViewer($('#viewer'), {
  onMessage: setMsg,
  onProgress: (n, t) => { if (n < t) setMsg(`Loading slices ${n} / ${t}…`); },
});

let caseId = null, segments = [], sliceCounts = {}, questions = [];
let current = null, fileCount = 0;
let selectedSeg = null, editingId = null;
const shown = new Set();

// Category lists: sensible starting suggestions plus whatever is already in use (case-insensitive, no duplicates)
const DEFAULT_SPECIALTIES = ['Radiation Oncology', 'Radiology', 'Orthopedics', 'Gastroenterology'];
const DEFAULT_ANATOMY = ['Organ', 'Bone', 'Vessel', 'Lymphatics', 'Muscle', 'Nerve'];
let specialtyList = [], anatomyList = [];
async function loadCategoryOptions() {
  const { data } = await supabase.from('questions').select('specialty,anatomy_type');
  const merge = (defaults, key) => {
    const seen = new Map();
    [...defaults, ...(data || []).map((r) => r[key]).filter(Boolean)].forEach((v) => {
      if (!seen.has(v.toLowerCase())) seen.set(v.toLowerCase(), v);
    });
    return [...seen.values()].sort();
  };
  specialtyList = merge(DEFAULT_SPECIALTIES, 'specialty');
  anatomyList = merge(DEFAULT_ANATOMY, 'anatomy_type');
  const fill = (id, list) => { $(id).textContent = ''; list.forEach((v) => $(id).appendChild(new Option(v))); };
  fill('#spec-options', specialtyList);
  fill('#anat-options', anatomyList);
}
// If the typed value matches an existing category ignoring capitals, use the existing spelling
const canonical = (value, list) => list.find((v) => v.toLowerCase() === value.toLowerCase()) ?? value;
const loaded = new Set();          // segments whose (small) file has been loaded into the viewer
let segmentFiles = {};             // segment number -> file path from the manifest
let loadChain = Promise.resolve(); // segment loads run one at a time

function ensureLoaded(num) {
  if (loaded.has(num)) return Promise.resolve();
  const p = loadChain.then(async () => {
    if (loaded.has(num)) return;
    const file = segmentFiles[num];
    if (!file) throw new Error(`Segment ${num} has no data file (it is empty).`);
    setMsg(`Loading segment ${num}…`);
    await viewer.loadSegmentation(`${DATA_BASE}/${caseId}/${file}`, [], { append: true, number: num });
    loaded.add(num);
    setMsg('Ready.');
  });
  loadChain = p.catch(() => {});
  return p;
}

// License -> may it be used in paid features? (non-commercial licenses never may)
const LICENSES = {
  'CC BY 3.0': true, 'CC BY 4.0': true, 'CC0 1.0': true, 'Own work': true,
  'CC BY-NC 3.0': false, 'CC BY-NC 4.0': false, 'Other / unknown': false,
};
const licenseSelect = $('#c-license');
licenseSelect.add(new Option('Choose a license…', ''));
Object.keys(LICENSES).forEach((name) => licenseSelect.add(new Option(name, name)));

/* ---------- segment list ---------- */
function renderSegments() {
  const list = $('#seg-list');
  list.textContent = '';
  segments.forEach((s) => {
    const [r, g, b] = segmentColor(caseId, s.number);
    const count = questions.filter((q) => q.segment_number === s.number).length;
    const slices = sliceCounts[s.number];
    const row = document.createElement('div');
    row.className = 'seg-row' + (slices ? '' : ' empty') + (selectedSeg === s.number ? ' selected' : '');
    row.innerHTML = `<label class="seg-main"><input type="checkbox"><span class="swatch" style="background:rgb(${r},${g},${b})"></span><span class="seg-name"></span></label><span class="seg-sub"></span><button type="button" class="mini seg-btn"></button>`;
    row.querySelector('.seg-name').textContent = s.label;
    row.querySelector('.seg-sub').textContent = `#${s.number}, ${slices ? slices + ' slices' : 'empty'}`;
    const cb = row.querySelector('input');
    cb.checked = shown.has(s.number);
    cb.disabled = !slices;
    cb.addEventListener('change', () => toggle(s.number, cb.checked));
    const btn = row.querySelector('.seg-btn');
    btn.textContent = `Questions (${count})`;
    btn.addEventListener('click', () => selectSegment(s.number));
    list.appendChild(row);
  });
}
async function toggle(num, on) {
  if (on) shown.add(num); else shown.delete(num);
  try {
    if (on) { await ensureLoaded(num); if (!shown.has(num)) return; } // unticked while loading
    await viewer.setSegmentVisible(num, on);
    if (on) viewer.centerOnSegment(num);
  } catch (err) {
    console.error(err);
    shown.delete(num);
    setMsg(`Error: ${err.message}`);
    renderSegments();
  }
}
function selectSegment(num) {
  selectedSeg = num;
  if (!shown.has(num)) toggle(num, true);
  else viewer.centerOnSegment(num);
  resetForm();
  renderSegments();
  renderQuestionPanel();
}

/* ---------- question panel ---------- */
const qmsg = (t) => ($('#q-msg').textContent = t);
function resetForm() {
  editingId = null;
  ['#q-specialty', '#q-anatomy', '#q-prompt', '#q-label', '#q-expl'].forEach((id) => ($(id).value = ''));
  $('#q-active').checked = true;
  $('#q-save').textContent = 'Save question';
}
function renderQuestionPanel() {
  $('#q-panel').hidden = selectedSeg == null;
  if (selectedSeg == null) return;
  const seg = segments.find((s) => s.number === selectedSeg);
  $('#q-title').textContent = `Segment #${selectedSeg}: ${seg?.label ?? ''}`;
  const segSel = $('#q-segment');
  segSel.textContent = '';
  segments.forEach((s) => segSel.add(new Option(`#${s.number}: ${s.label}`, String(s.number))));
  if (!editingId) segSel.value = String(selectedSeg);
  const ul = $('#q-existing');
  ul.textContent = '';
  questions.filter((q) => q.segment_number === selectedSeg).forEach((q) => {
    const li = document.createElement('li');
    li.className = 'q-item';
    const text = document.createElement('span');
    text.textContent = `[${q.specialty || '?'} / ${q.anatomy_type || '?'}${q.active ? '' : ', inactive'}] ${q.prompt}`;
    const edit = document.createElement('button');
    edit.type = 'button'; edit.className = 'mini'; edit.textContent = 'Edit';
    edit.addEventListener('click', () => {
      editingId = q.id;
      $('#q-segment').value = String(q.segment_number);
      $('#q-specialty').value = q.specialty ?? '';
      $('#q-anatomy').value = q.anatomy_type ?? '';
      $('#q-active').checked = q.active;
      $('#q-prompt').value = q.prompt;
      $('#q-label').value = q.answer_label ?? '';
      $('#q-expl').value = q.explanation ?? '';
      $('#q-save').textContent = 'Update question';
      qmsg('');
    });
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'mini'; del.textContent = 'Delete';
    del.addEventListener('click', async () => {
      if (!confirm('Delete this question permanently?\n\nTo keep it in existing quizzes but stop it appearing in new ones, press Cancel and untick "Active" instead.')) return;
      const { error } = await supabase.from('questions').delete().eq('id', q.id);
      if (error) return qmsg(error.code === '23503' ? 'This is used in a saved quiz, so it cannot be deleted. Untick Active to keep it out of new quizzes.' : error.message);
      await loadQuestions();
    });
    li.append(text, edit, del);
    ul.appendChild(li);
  });
}
async function loadQuestions() {
  const { data, error } = await supabase.from('questions').select('*').eq('case_id', caseId).order('created_at');
  if (error) { setMsg(`Error: ${error.message}`); return; }
  questions = data;
  renderSegments();
  renderQuestionPanel();
}

$('#q-clear').addEventListener('click', () => { resetForm(); qmsg(''); });
$('#q-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const row = {
    case_id: caseId,
    segment_number: +$('#q-segment').value || selectedSeg,
    specialty: canonical($('#q-specialty').value.trim(), specialtyList),
    anatomy_type: canonical($('#q-anatomy').value.trim(), anatomyList),
    active: $('#q-active').checked,
    prompt: $('#q-prompt').value.trim(),
    answer_label: $('#q-label').value.trim() || null,
    explanation: $('#q-expl').value.trim() || null,
  };
  if (!row.specialty || !row.anatomy_type || !row.prompt) return qmsg('Specialty, anatomical type and question are required.');
  qmsg('Saving…');
  const { error } = editingId
    ? await supabase.from('questions').update({ ...row, updated_at: new Date().toISOString() }).eq('id', editingId)
    : await supabase.from('questions').insert(row);
  if (error) return qmsg(error.message);
  selectedSeg = row.segment_number;
  if (!shown.has(selectedSeg)) toggle(selectedSeg, true);
  resetForm();
  await loadQuestions();
  await loadCategoryOptions();
  qmsg('Saved.');
});

/* ---------- add case ---------- */
$('#case-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const row = {
    id: $('#c-id').value.trim(), title: $('#c-title').value.trim(),
    site: $('#c-site').value.trim(), source_note: $('#c-source').value.trim() || null,
    license: licenseSelect.value, commercial_use_ok: LICENSES[licenseSelect.value] ?? false,
  };
  const say = (t) => ($('#c-msg').textContent = t);
  if (!row.id || !row.title || !row.site || !row.license) return say('Folder name, title, site and license are required.');
  const { error } = await supabase.from('cases').insert(row);
  if (error) return say(error.message);
  location.search = `?case=${encodeURIComponent(row.id)}`;
});

/* ---------- edit / delete case ---------- */
const editLicense = $('#e-license');
Object.keys(LICENSES).forEach((n) => editLicense.add(new Option(n, n)));
function fillEditForm() {
  $('#edit-case').hidden = false;
  $('#e-id').value = current.id;
  $('#e-title').value = current.title;
  $('#e-site').value = current.site;
  if (![...editLicense.options].some((o) => o.value === current.license)) {
    editLicense.add(new Option(current.license, current.license));
  }
  editLicense.value = current.license;
  $('#e-source').value = current.source_note ?? '';
}
function renderCaseMeta() {
  $('#case-meta').textContent = `${current.title}. ${current.site}, ${fileCount} slices, ${segments.length} segments. License: ${current.license}${current.commercial_use_ok ? '' : ' (not for paid use)'}`;
}
$('#edit-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const say = (t) => ($('#e-msg').textContent = t);
  const license = editLicense.value;
  const row = {
    title: $('#e-title').value.trim(),
    site: $('#e-site').value.trim(),
    source_note: $('#e-source').value.trim() || null,
    license,
    commercial_use_ok: license in LICENSES ? LICENSES[license] : false, // unrecognized licenses stay non-commercial
  };
  if (!row.title || !row.site) return say('Title and site are required.');
  say('Saving…');
  const { error } = await supabase.from('cases').update(row).eq('id', caseId);
  if (error) return say(error.message);
  Object.assign(current, row);
  $('#case-select').selectedOptions[0].textContent = `${current.id}: ${current.title}`;
  renderCaseMeta();
  say('Saved.');
});
$('#e-delete').addEventListener('click', async () => {
  const typed = prompt(`This deletes case "${caseId}" and its ${questions.length} question(s). The scan files in R2 are NOT deleted.\n\nType the folder name to confirm:`);
  if (typed !== caseId) return;
  const { error } = await supabase.from('cases').delete().eq('id', caseId);
  if (error) return ($('#e-msg').textContent = error.code === '23503' ? 'This is used in a saved quiz, so it cannot be deleted. Untick Active to keep it out of new quizzes.' : error.message);
  location.search = '';
});

/* ---------- start ---------- */
async function run() {
  // Convenience only: the real protection is the database rules (supabase/02_cases_questions.sql).
  if (!(await isAdmin())) { location.replace('./'); return; }

  const { data: cases, error } = await supabase.from('cases').select('id,title,site,license,commercial_use_ok,source_note').order('id');
  if (error) throw error;
  const select = $('#case-select');
  cases.forEach((c) => select.add(new Option(`${c.id}: ${c.title}`, c.id)));
  select.addEventListener('change', () => (location.search = `?case=${encodeURIComponent(select.value)}`));
  $('#wl').addEventListener('change', (e) => viewer.setWindowLevel(...WL[e.target.value]));

  if (!cases.length) {
    $('#add-case').open = true;
    setMsg('No cases yet. Add one in the sidebar (its folder must already exist in R2).');
    return;
  }
  const wanted = new URLSearchParams(location.search).get('case');
  current = cases.find((c) => c.id === wanted) ?? cases[0];
  caseId = current.id;
  select.value = caseId;

  const { manifest } = await viewer.loadCase(DATA_BASE, caseId);
  segments = manifest.segments || [];
  fileCount = manifest.files.length;
  fillEditForm();
  renderCaseMeta();
  if (!segments.length) { setMsg('This case has no segmentation.'); return; }
  if (!segments.some((s) => s.file)) {
    setMsg('No per-segment files yet: run tools/make_manifest.py and upload the result.');
    return;
  }
  sliceCounts = Object.fromEntries(segments.map((s) => [s.number, s.slices ?? (s.file ? 1 : 0)]));
  segmentFiles = Object.fromEntries(segments.filter((s) => s.file).map((s) => [s.number, s.file]));
  await loadCategoryOptions();
  await loadQuestions();
  setMsg('Ready. Tick a segment to load and show it.');
}
run().catch((err) => { console.error(err); setMsg(`Error: ${err.message} (see browser console)`); });