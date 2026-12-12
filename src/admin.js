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
const viewer = createViewer($('#viewer'), { onMessage: setMsg });

let caseId = null, segments = [], sliceCounts = {}, questions = [];
let selectedSeg = null, editingId = null;
const shown = new Set();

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
    cb.addEventListener('change', () => toggle(s.number, cb.checked));
    const btn = row.querySelector('.seg-btn');
    btn.textContent = `Questions (${count})`;
    btn.addEventListener('click', () => selectSegment(s.number));
    list.appendChild(row);
  });
}
function toggle(num, on) {
  if (on) shown.add(num); else shown.delete(num);
  viewer.setSegmentVisible(num, on);
}
function selectSegment(num) {
  selectedSeg = num;
  if (!shown.has(num)) toggle(num, true);
  resetForm();
  renderSegments();
  renderQuestionPanel();
}

/* ---------- question panel ---------- */
const qmsg = (t) => ($('#q-msg').textContent = t);
function resetForm() {
  editingId = null;
  ['#q-category', '#q-prompt', '#q-label', '#q-expl'].forEach((id) => ($(id).value = ''));
  $('#q-save').textContent = 'Save question';
}
function renderQuestionPanel() {
  $('#q-panel').hidden = selectedSeg == null;
  if (selectedSeg == null) return;
  const seg = segments.find((s) => s.number === selectedSeg);
  $('#q-title').textContent = `Segment #${selectedSeg}: ${seg?.label ?? ''}`;
  const ul = $('#q-existing');
  ul.textContent = '';
  questions.filter((q) => q.segment_number === selectedSeg).forEach((q) => {
    const li = document.createElement('li');
    li.className = 'q-item';
    const text = document.createElement('span');
    text.textContent = `[${q.category}] ${q.prompt}`;
    const edit = document.createElement('button');
    edit.type = 'button'; edit.className = 'mini'; edit.textContent = 'Edit';
    edit.addEventListener('click', () => {
      editingId = q.id;
      $('#q-category').value = q.category;
      $('#q-prompt').value = q.prompt;
      $('#q-label').value = q.answer_label ?? '';
      $('#q-expl').value = q.explanation ?? '';
      $('#q-save').textContent = 'Update question';
      qmsg('');
    });
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'mini'; del.textContent = 'Delete';
    del.addEventListener('click', async () => {
      if (!confirm('Delete this question?')) return;
      const { error } = await supabase.from('questions').delete().eq('id', q.id);
      if (error) return qmsg(error.message);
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
    segment_number: selectedSeg,
    category: $('#q-category').value.trim(),
    prompt: $('#q-prompt').value.trim(),
    answer_label: $('#q-label').value.trim() || null,
    explanation: $('#q-expl').value.trim() || null,
  };
  if (!row.category || !row.prompt) return qmsg('Category and question are required.');
  qmsg('Saving…');
  const { error } = editingId
    ? await supabase.from('questions').update({ ...row, updated_at: new Date().toISOString() }).eq('id', editingId)
    : await supabase.from('questions').insert(row);
  if (error) return qmsg(error.message);
  resetForm();
  await loadQuestions();
  qmsg('Saved.');
});

/* ---------- add case ---------- */
$('#case-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const row = {
    id: $('#c-id').value.trim(), title: $('#c-title').value.trim(),
    site: $('#c-site').value.trim(), source_note: $('#c-source').value.trim() || null,
  };
  const say = (t) => ($('#c-msg').textContent = t);
  if (!row.id || !row.title || !row.site) return say('Folder name, title and site are required.');
  const { error } = await supabase.from('cases').insert(row);
  if (error) return say(error.message);
  location.search = `?case=${encodeURIComponent(row.id)}`;
});

/* ---------- start ---------- */
async function run() {
  // Convenience only: the real protection is the database rules (supabase/02_cases_questions.sql).
  if (!(await isAdmin())) { location.replace('./'); return; }

  const { data: cases, error } = await supabase.from('cases').select('id,title,site').order('id');
  if (error) throw error;
  const select = $('#case-select');
  cases.forEach((c) => select.add(new Option(`${c.id}: ${c.title}`, c.id)));
  select.addEventListener('change', () => (location.search = `?case=${encodeURIComponent(select.value)}`));
  $('#wl').addEventListener('change', (e) => viewer.setWindowLevel(...WL[e.target.value]));

  if (!cases.length) {
    $('.add-case').open = true;
    setMsg('No cases yet. Add one in the sidebar (its folder must already exist in R2).');
    return;
  }
  const wanted = new URLSearchParams(location.search).get('case');
  const current = cases.find((c) => c.id === wanted) ?? cases[0];
  caseId = current.id;
  select.value = caseId;

  const { manifest } = await viewer.loadCase(DATA_BASE, caseId);
  segments = manifest.segments || [];
  $('#case-meta').textContent = `${current.site}, ${manifest.files.length} slices, ${segments.length} segments`;
  if (!manifest.seg) { setMsg('This case has no segmentation file.'); return; }

  const seg = await viewer.loadSegmentation(`${DATA_BASE}/${caseId}/${manifest.seg}`, segments, { countSlices: true });
  sliceCounts = seg.sliceCounts;
  await loadQuestions();
  setMsg(`Loaded ${manifest.files.length} slices and ${segments.length} segments.`);
}
run().catch((err) => { console.error(err); setMsg(`Error: ${err.message} (see browser console)`); });