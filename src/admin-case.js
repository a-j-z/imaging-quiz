// One case in the admin: the viewer on the left, a three-level panel on the right.
//   level 1  all segments of the case (cards, search, filters)
//   level 2  one segment: it is loaded into the viewer, with its question cards
//   level 3  one question (a basic form for now; the Markdown editor comes later)
// Only one segment is ever in memory (a case can have 80+), so opening another replaces it.
import './style.css';
import { createViewer, segmentColor } from './viewer.js';
import { mountToolbar } from './toolbar.js';
import { supabase } from './supabase.js';

const DATA_BASE =
  import.meta.env.VITE_DATA_BASE ||
  `${window.location.origin}${import.meta.env.BASE_URL}data`;

const $ = (s) => document.querySelector(s);
const setMsg = (t) => ($('#footer-msg').textContent = t);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

let toolbar = null;
const viewer = createViewer($('#viewer'), {
  onMessage: setMsg,
  onProgress: (n, t) => {
    if (n < t) return setMsg(`Loading slices ${n} / ${t}…`);
    // Finished: clear the progress text, but leave any other message (e.g. a segment loading) alone
    if ($('#footer-msg').textContent.startsWith('Loading slices')) setMsg('Ready.');
  },
  onToolChange: (t) => toolbar?.setActiveTool(t),
});
toolbar = mountToolbar($('#admin-tools'), viewer);

// Don't leave keyboard focus on a clicked button (Space would re-trigger it instead of panning)
document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b && e.detail > 0) b.blur();
});

let current = null, caseId = null, fileCount = 0;
let segments = [];          // [{ number, label, slices, file, openable }] sorted by number
let openable = [];          // numbers of segments that have a data file, in order (for previous/next)
let questions = [];         // every question of this case
let view = 'case', selectedSeg = null, editingId = null;
let caseScroll = 0;

const segByNum = (n) => segments.find((s) => s.number === n);
const questionsOf = (n) => questions.filter((q) => q.segment_number === n);
const segUrl = (n) => `${DATA_BASE}/${caseId}/${segByNum(n).file}`;

/* ---------- panel levels ---------- */
function show(page) {
  view = page;
  ['case', 'seg', 'q'].forEach((n) => ($(`#pg-${n}`).hidden = n !== page));
}

function backToCase() {
  clearSegmentFromViewer();
  viewer.resetView();
  selectedSeg = null;
  renderCasePage();
  show('case');
  $('#side').scrollTop = caseScroll;
}

function openSegment(n) {
  if (view === 'case') caseScroll = $('#side').scrollTop;
  selectedSeg = n;
  renderSegPage();
  show('seg');
  $('#side').scrollTop = 0;
  showSegmentInViewer(n);
}

function backToSegment() {
  if (view === 'q' && isDirty() && !confirm('Discard your unsaved changes to this question?')) return;
  renderSegPage();
  show('seg');
  $('#side').scrollTop = 0;
}

/* ---------- the viewer shows one segment at a time ---------- */
let segToken = 0, segChain = Promise.resolve();
const prefetched = new Set();
const setSegStatus = (t) => ($('#seg-status').textContent = t);

/** Load this segment into the viewer (replacing any other), show it and center on it. */
function showSegmentInViewer(n) {
  const mine = ++segToken; // a later request makes this one stale
  setSegStatus('Loading segment…');
  segChain = segChain.then(async () => {
    if (mine !== segToken) return; // clicked past it while it waited: skip the download
    setMsg(`Loading segment ${n}…`);
    await viewer.loadSegmentation(segUrl(n), [], { number: n });
    if (mine !== segToken) return; // the next request (or going back) will replace it
    await viewer.setSegmentVisible(n, true);
    viewer.centerOnSegment(n);
    setSegStatus('');
    setMsg('Ready.');
    prefetchNeighbors(n);
  }).catch((err) => {
    console.error(err);
    if (mine !== segToken) return;
    setSegStatus(`Could not load this segment: ${err.message}`);
    setMsg(`Error: ${err.message}`);
  });
}

/** Take the segment out of the viewer (after anything still loading has finished). */
function clearSegmentFromViewer() {
  segToken++;
  segChain = segChain.then(() => viewer.unloadSegmentation()).catch(() => {});
}

/** Warm the browser cache with the segments on either side, so stepping through is quick. */
function prefetchNeighbors(n) {
  try { // best effort: a failure here must never be reported as a problem with the segment on screen
    const i = openable.indexOf(n);
    [openable[i - 1], openable[i + 1]].filter((m) => m != null).forEach((m) => {
      const url = segUrl(m);
      if (prefetched.has(url)) return;
      prefetched.add(url);
      fetch(url).then((r) => r.arrayBuffer()).catch(() => prefetched.delete(url));
    });
  } catch (err) { console.warn('Prefetch skipped', err); }
}

function stepSegment(delta) {
  const i = openable.indexOf(selectedSeg) + delta;
  if (i >= 0 && i < openable.length) openSegment(openable[i]);
}

/* ---------- level 1: segments ---------- */
const filters = { text: '', with: false, without: false };

function renderCasePage() {
  $('#case-title').textContent = current.title;
  const withQ = segments.filter((s) => questionsOf(s.number).length).length;
  $('#case-meta').textContent = `${current.site}. ${plural(fileCount, 'slice')}, ${plural(segments.length, 'segment')} (${withQ} with questions).`;

  const text = filters.text.trim().toLowerCase();
  const shownSegs = segments.filter((s) => {
    const n = questionsOf(s.number).length;
    if (filters.with && n === 0) return false;
    if (filters.without && n > 0) return false;
    return !text || `${s.label} #${s.number}`.toLowerCase().includes(text);
  });
  $('#seg-count').textContent = `Showing ${shownSegs.length} of ${segments.length} segments.`;

  const list = $('#seg-list');
  list.replaceChildren(...shownSegs.map((s) => {
    const [r, g, b] = segmentColor(caseId, s.number);
    const n = questionsOf(s.number).length;
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'seg-card';
    card.disabled = !s.openable;
    card.innerHTML = '<span class="swatch"></span><span class="sc-name"></span><span class="sc-count"></span><span class="sc-sub"></span>';
    card.querySelector('.swatch').style.background = `rgb(${r},${g},${b})`;
    card.querySelector('.sc-name').textContent = s.label;
    const count = card.querySelector('.sc-count');
    count.textContent = plural(n, 'question');
    count.classList.toggle('has', n > 0);
    card.querySelector('.sc-sub').textContent = s.openable ? `#${s.number}${s.slices ? `, ${plural(s.slices, 'slice')}` : ''}` : `#${s.number}, empty (no data file)`;
    card.addEventListener('click', () => openSegment(s.number));
    return card;
  }));
}

$('#seg-search').addEventListener('input', (e) => { filters.text = e.target.value; renderCasePage(); });
// The two checkboxes exclude each other (ticking both would always show nothing)
$('#f-with').addEventListener('change', (e) => {
  filters.with = e.target.checked;
  if (filters.with) { filters.without = false; $('#f-without').checked = false; }
  renderCasePage();
});
$('#f-without').addEventListener('change', (e) => {
  filters.without = e.target.checked;
  if (filters.without) { filters.with = false; $('#f-with').checked = false; }
  renderCasePage();
});

/* ---------- level 2: questions of a segment ---------- */
/** A Markdown text as plain text (the card clamps it to two lines). */
function plainText(md) {
  return String(md || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function questionCard(q) {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'q-card';
  card.innerHTML = '<span class="qc-top"><span class="qc-cat"></span><span class="dot" role="img"></span></span><span class="qc-prompt"></span><span class="qc-label"></span><span class="qc-expl"></span>';
  card.querySelector('.qc-cat').textContent = `${q.specialty || '?'} · ${q.anatomy_type || '?'}`;
  const dot = card.querySelector('.dot');
  dot.classList.toggle('on', q.active);
  dot.setAttribute('aria-label', q.active ? 'Active' : 'Inactive');
  dot.title = q.active ? 'Active: included in new quizzes' : 'Inactive: left out of new quizzes';
  card.querySelector('.qc-prompt').textContent = q.prompt;
  const label = card.querySelector('.qc-label');
  label.textContent = q.answer_label || 'No structure name';
  label.classList.toggle('none', !q.answer_label);
  const expl = card.querySelector('.qc-expl');
  expl.textContent = plainText(q.explanation) || 'No explanation yet';
  expl.classList.toggle('none', !q.explanation);
  card.addEventListener('click', () => openQuestion(q));
  return card;
}

function renderSegPage() {
  const s = segByNum(selectedSeg);
  const [r, g, b] = segmentColor(caseId, s.number);
  $('#seg-title').textContent = s.label;
  $('#seg-swatch').style.background = `rgb(${r},${g},${b})`;
  $('#seg-sub').textContent = `#${s.number}${s.slices ? `, ${plural(s.slices, 'slice')}` : ''}`;
  const i = openable.indexOf(s.number);
  $('#seg-prev').disabled = i <= 0;
  $('#seg-next').disabled = i < 0 || i >= openable.length - 1;
  const qs = questionsOf(s.number);
  const list = $('#q-list');
  if (!qs.length) {
    const p = document.createElement('p');
    p.className = 'meta';
    p.textContent = 'No questions for this segment yet.';
    list.replaceChildren(p);
  } else {
    list.replaceChildren(...qs.map(questionCard));
  }
}

$('#seg-back').addEventListener('click', backToCase);
$('#seg-prev').addEventListener('click', () => stepSegment(-1));
$('#seg-next').addEventListener('click', () => stepSegment(1));
$('#add-q').addEventListener('click', () => openQuestion(null));

/* ---------- category suggestions ---------- */
// Sensible starting suggestions plus whatever is already in use (case-insensitive, no duplicates)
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

/* ---------- level 3: one question ---------- */
const qmsg = (t) => ($('#q-msg').textContent = t);
const formState = () => JSON.stringify(['#q-specialty', '#q-anatomy', '#q-prompt', '#q-label', '#q-expl']
  .map((id) => $(id).value).concat($('#q-active').checked));
let baseline = '';
const isDirty = () => formState() !== baseline;
window.addEventListener('beforeunload', (e) => { if (view === 'q' && isDirty()) e.preventDefault(); });

/** Open the form for an existing question, or (q = null) for a new one in the selected segment. */
function openQuestion(q) {
  editingId = q?.id ?? null;
  $('#q-specialty').value = q?.specialty ?? '';
  $('#q-anatomy').value = q?.anatomy_type ?? '';
  $('#q-active').checked = q?.active ?? true;
  $('#q-prompt').value = q?.prompt ?? '';
  $('#q-label').value = q?.answer_label ?? '';
  $('#q-expl').value = q?.explanation ?? '';
  $('#q-title').textContent = q ? 'Edit question' : 'New question';
  $('#q-sub').textContent = `${segByNum(selectedSeg).label} (#${selectedSeg})`;
  $('#q-save').textContent = q ? 'Update question' : 'Save question';
  $('#q-save').disabled = false;
  $('#q-delete').hidden = !q;
  qmsg('');
  baseline = formState();
  show('q');
  $('#side').scrollTop = 0;
}

$('#q-back').addEventListener('click', backToSegment);

$('#q-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const saveBtn = $('#q-save');
  if (saveBtn.disabled) return;
  const row = {
    case_id: caseId,
    segment_number: selectedSeg,
    specialty: canonical($('#q-specialty').value.trim(), specialtyList),
    anatomy_type: canonical($('#q-anatomy').value.trim(), anatomyList),
    active: $('#q-active').checked,
    prompt: $('#q-prompt').value.trim(),
    answer_label: $('#q-label').value.trim() || null,
    explanation: $('#q-expl').value.trim() || null,
  };
  if (!row.specialty || !row.anatomy_type || !row.prompt) return qmsg('Specialty, anatomical type and question are required.');
  saveBtn.disabled = true;
  qmsg('Saving…');
  try {
    const { error } = editingId
      ? await supabase.from('questions').update({ ...row, updated_at: new Date().toISOString() }).eq('id', editingId)
      : await supabase.from('questions').insert(row);
    if (error) return qmsg(error.message);
    await loadQuestions();
    await loadCategoryOptions();
    baseline = formState(); // saved, so going back asks nothing
    backToSegment();
    setMsg('Question saved.');
  } finally {
    saveBtn.disabled = false;
  }
});

$('#q-delete').addEventListener('click', async () => {
  if (!editingId) return;
  if (!confirm('Delete this question permanently?\n\nTo keep it in existing quizzes but stop it appearing in new ones, press Cancel and untick "Active" instead.')) return;
  const { error } = await supabase.from('questions').delete().eq('id', editingId);
  if (error) return qmsg(error.code === '23503' ? 'This is used in a saved quiz, so it cannot be deleted. Untick Active to keep it out of new quizzes.' : error.message);
  await loadQuestions();
  baseline = formState();
  backToSegment();
  setMsg('Question deleted.');
});

async function loadQuestions() {
  const { data, error } = await supabase.from('questions').select('*').eq('case_id', caseId).order('created_at');
  if (error) { setMsg(`Error: ${error.message}`); return; }
  questions = data;
}

/* ---------- start ---------- */
/** Open one case. Called by admin.js after it has confirmed the person is an admin. */
export async function start(wantedId) {
  const status = $('#case-status');
  const { data: found, error } = await supabase.from('cases')
    .select('id,title,site,license,commercial_use_ok,source_note').eq('id', wantedId).maybeSingle();
  if (error) throw error;
  if (!found) { status.textContent = `There is no case called "${wantedId}". Use the back arrow to return to all cases.`; setMsg('Case not found.'); return; }
  current = found;
  caseId = current.id;
  $('#case-title').textContent = current.title;

  const { manifest } = await viewer.loadCase(DATA_BASE, caseId);
  viewer.setMarkerEnabled(true); // the marker tool just drops a marker here (handy for checking positions)
  fileCount = manifest.files.length;
  segments = (manifest.segments || []).map((s) => ({
    number: s.number, label: s.label || `Segment ${s.number}`, slices: s.slices ?? null, file: s.file,
    openable: !!s.file && s.slices !== 0,
  })).sort((a, b) => a.number - b.number);
  openable = segments.filter((s) => s.openable).map((s) => s.number);
  if (!segments.length) { status.textContent = 'This case has no segmentation.'; setMsg('This case has no segmentation.'); return; }
  if (!openable.length) {
    status.textContent = 'No per-segment files yet: run tools/make_manifest.py and upload the result.';
    setMsg(status.textContent);
    return;
  }
  await loadCategoryOptions();
  await loadQuestions();
  status.textContent = '';
  $('#case-tools').hidden = false;
  renderCasePage();
  setMsg('Ready. Choose a segment to show it.');
}
