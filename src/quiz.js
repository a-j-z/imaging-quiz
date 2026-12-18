import './style.css';
import { createViewer } from './viewer.js';
import { initNav, getUser } from './session.js';
import { supabase } from './supabase.js';
import { loadSettings } from './prefs.js';
import { mountSettingsForm } from './settingsForm.js';
import { renderMarkdown } from './markdown.js';

const DATA_BASE =
  import.meta.env.VITE_DATA_BASE ||
  `${window.location.origin}${import.meta.env.BASE_URL}data`;

const $ = (s) => document.querySelector(s);
const setMsg = (t) => ($('#footer-msg').textContent = t);
const DEFAULT_HELP = $('#q-help').innerHTML;

// The quiz is for signed-in users: send everyone else to the login page
initNav().then((user) => { if (!user) location.replace('login.html'); });

let questions = [], index = 0, loadedCaseId = null, manifest = null, busy = true, token = 0;
let currentSegKey = null, segReady = false, segChain = Promise.resolve();
let sliceProgress = [0, 0];
const results = new Map(); // question id -> { marker, hit, distance }
let quizId = null, saving = false, shownAt = 0;

const viewer = createViewer($('#viewer'), {
  onMessage: setMsg,
  onMarker: () => updateButtons(),
  onProgress: (n, t) => { sliceProgress = [n, t]; refreshStatus(); },
  onToolChange: (t) => document.querySelectorAll('.tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === t)),
});

// Left-click tool buttons
document.querySelectorAll('.tool').forEach((btn) => btn.addEventListener('click', () => {
  viewer.setTool(btn.dataset.tool);
  // Once answered, the marker button also brings all three views back to your marker
  const q = questions[index], res = results.get(q?.id);
  if (btn.dataset.tool === 'marker' && res && !busy && loadedCaseId === q.case_id) viewer.centerOnPoint(res.marker);
}));

// Instructions panel
const info = $('#info-dialog');
$('#info-btn').addEventListener('click', () => info.showModal());
$('#info-close').addEventListener('click', () => info.close());
info.addEventListener('click', (e) => { if (e.target === info) info.close(); }); // click outside the panel

// Personal settings: custom window/level presets 1-3 and the starting tool
function applySettings(s, first) {
  document.querySelectorAll('[data-custom]').forEach((b) => {
    const p = s.presets[+b.dataset.custom];
    b.dataset.w = p.w;
    b.dataset.l = p.l;
    b.title = `Custom preset ${+b.dataset.custom + 1}: W ${p.w} / L ${p.l}`;
    if (b.classList.contains('active')) viewer.setWindowLevel(p.w, p.l);
  });
  if (first) viewer.setTool(s.defaultTool);
}
loadSettings().then((s) => applySettings(s, true));

// Settings panel (same behavior as the instructions panel)
const settingsDlg = $('#settings-dialog');
const settingsUI = mountSettingsForm($('#settings-form'), {
  onSaved: (s) => { applySettings(s, false); settingsDlg.close(); },
});
$('#settings-btn').addEventListener('click', async () => { settingsDlg.showModal(); await settingsUI.reload(); });
$('#settings-close').addEventListener('click', () => settingsDlg.close());
settingsDlg.addEventListener('click', (e) => { if (e.target === settingsDlg) settingsDlg.close(); });

// Don't leave keyboard focus on a clicked button (Space would re-trigger it)
document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b && e.detail > 0) b.blur();
});

// Window/level presets
document.querySelectorAll('.wl[data-w]').forEach((btn) =>
  btn.addEventListener('click', () => {
    document.querySelectorAll('.wl').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    viewer.setWindowLevel(+btn.dataset.w, +btn.dataset.l);
  })
);

function updateButtons() {
  $('#results-btn').hidden = !isComplete();
  const q = questions[index];
  $('#btn-prev').disabled = busy || saving || index <= 0;
  $('#btn-next').disabled = busy || saving || index >= questions.length - 1;
  // Submit needs a marker AND the answer data (the segmentation) to be loaded
  $('#submit-btn').disabled = busy || saving || !q || results.has(q.id) || !viewer.getMarker() || !segReady;
}

function scoreText() {
  const done = [...results.values()];
  const right = done.filter((r) => r.hit).length;
  if (questions.length && done.length === questions.length) return `Quiz complete: ${right} of ${done.length} correct.`;
  return `Answered ${done.length} of ${questions.length}, ${right} correct.`;
}

/** One footer line that combines what is still loading, or the score once everything is ready. */
function refreshStatus() {
  const parts = [];
  if (sliceProgress[1] && sliceProgress[0] < sliceProgress[1]) parts.push(`Loading slices ${sliceProgress[0]} / ${sliceProgress[1]}`);
  if (currentSegKey && !segReady) parts.push('Loading answer data');
  setMsg(parts.length ? `${parts.join(', ')}…` : scoreText());
}

/** Load the CT for a case (fast path to a usable viewer). The segmentation loads separately. */
async function loadCaseFor(caseId) {
  loadedCaseId = null;
  ({ manifest } = await viewer.loadCase(DATA_BASE, caseId));
  loadedCaseId = caseId;
  showCredit(caseId);
}

/** Dataset attribution for the case on screen (edited on the admin page). */
async function showCredit(caseId) {
  $('#credit-text').textContent = 'Loading…';
  const { data, error } = await supabase.from('cases').select('license, source_note').eq('id', caseId).maybeSingle();
  if (loadedCaseId !== caseId) return;
  const text = error ? 'Could not load the image credit.'
    : [data?.source_note, data?.license && `License: ${data.license}`].filter(Boolean).join('\n\n') || 'No credit has been entered for this case.';
  // Odd-numbered pieces of the split are web addresses: make them links
  $('#credit-text').replaceChildren(...text.split(/(https?:\/\/[^\s)\]]+[^\s)\].,;])/).map((s, i) =>
    i % 2 ? Object.assign(document.createElement('a'), { href: s, textContent: s, target: '_blank', rel: 'noopener' }) : s));
}
$('#credit-btn').addEventListener('click', () => $('#credit-dialog').showModal());

// Finished-quiz summary
const isComplete = () => questions.length > 0 && results.size === questions.length;
function openResults() {
  const right = [...results.values()].filter((r) => r.hit).length;
  $('#res-score').textContent = `${right} of ${questions.length} correct (${((100 * right) / questions.length).toFixed(1)}%)`;
  $('#res-list').replaceChildren(...questions.map((q, i) => {
    const hit = results.get(q.id).hit;
    const b = Object.assign(document.createElement('button'), {
      type: 'button', className: `res-row ${hit ? 'good' : 'bad'}`,
      textContent: `${i + 1}. ${hit ? 'Correct' : 'Incorrect'}: ${q.prompt}`,
    });
    b.addEventListener('click', () => { $('#results-dialog').close(); showQuestion(i); });
    return b;
  }));
  $('#results-dialog').showModal();
}
$('#results-btn').addEventListener('click', openResults);

// Phone menu: the button toggles it, a click anywhere else closes it
document.addEventListener('click', (e) => {
  const open = $('#menu-btn').contains(e.target) && !$('#menu').classList.contains('open');
  $('#menu').classList.toggle('open', open);
  $('#menu-btn').setAttribute('aria-expanded', String(open));
});

/** Load only this question's segment, in the background. Resolves when it is ready for grading. */
function startSegment(q) {
  const key = `${q.case_id}:${q.segment_number}`;
  currentSegKey = key;
  segReady = false;
  segChain = segChain.then(async () => {
    if (currentSegKey !== key) return; // the student already moved on
    const entry = (manifest.segments || []).find((s) => s.number === q.segment_number);
    const small = !!entry?.file;       // small per-segment file (see tools/make_manifest.py)
    const file = entry?.file ?? manifest.seg;
    if (!file) throw new Error('This case has no segmentation file.');
    if (!small) console.warn('No per-segment file for this segment in the manifest, so loading the full SEG (slow). Found:', entry, 'segments:', manifest.segments);
    await viewer.loadSegmentation(`${DATA_BASE}/${q.case_id}/${file}`, manifest.segments || [], { countSlices: !small });
    if (currentSegKey === key) { segReady = true; refreshStatus(); updateButtons(); }
  }).catch((err) => {
    console.error(err);
    setMsg(`Could not load the answer data: ${err.message}`);
  });
  return segChain;
}

// Explanation panel: shown after answering; the arrow tab hides/shows it (remembered between visits)
let explainAvailable = false, explainCollapsed = false;
try { explainCollapsed = localStorage.getItem('explainCollapsed') === '1'; } catch (e) { /* storage unavailable */ }
function applyExplainState() {
  const open = !explainCollapsed;
  $('#explain').hidden = !(explainAvailable && open);
  $('#ex-strip').hidden = !explainAvailable;
  const tab = $('#ex-toggle');
  const label = open ? 'Hide explanation' : 'Show explanation';
  tab.setAttribute('aria-expanded', String(open));
  tab.setAttribute('aria-label', label);
  tab.title = label;
}
$('#ex-toggle').addEventListener('click', () => {
  explainCollapsed = !explainCollapsed;
  try { localStorage.setItem('explainCollapsed', explainCollapsed ? '1' : '0'); } catch (e) { /* storage unavailable */ }
  applyExplainState();
});

/** The right-hand panel: structure name and the written explanation (Markdown). */
function showExplanation(q, res) {
  const aside = $('#explain');
  aside.classList.toggle('correct', res.hit);
  aside.classList.toggle('wrong', !res.hit);
  $('#ex-title').textContent = q.answer_label || 'Explanation';
  const body = $('#ex-content');
  if (q.explanation && q.explanation.trim()) body.innerHTML = renderMarkdown(q.explanation);
  else body.textContent = 'No explanation has been written for this question yet.';
  explainAvailable = true;
  applyExplainState();
  aside.querySelector('.ex-body').scrollTop = 0;
}

/** After submitting: show the structure, jump to it, and explain. */
const GOOD = [76, 181, 150], BAD = [199, 94, 62]; // #4cb596 and #c75e3e
const fmtMm = (d) => (d == null ? 'an unknown distance' : d < 10 ? `${d.toFixed(1)} mm` : `${Math.round(d)} mm`);
function reveal(q, res) {
  const box = $('.qbox');
  box.classList.toggle('correct', res.hit);
  box.classList.toggle('wrong', !res.hit);
  viewer.setSegmentVisible(q.segment_number, true, res.hit ? GOOD : BAD);
  // Correct: stay with the student's marker. Incorrect: show where the structure really is.
  if (res.hit) viewer.centerOnPoint(res.marker); else viewer.centerOnSegment(q.segment_number);
  const name = q.answer_label || 'the structure';
  const strong = document.createElement('strong');
  strong.className = 'fb-word';
  strong.textContent = res.hit ? 'Correct.' : 'Incorrect.';
  const detail = res.hit
    ? `You marked ${name}.`
    : `Your marker was ${fmtMm(res.distance)} from the nearest edge of ${name}.`;
  const help = $('#q-help');
  help.textContent = '';
  help.append(strong, detail);
  showExplanation(q, res);
}

async function showQuestion(i) {
  const mine = ++token;
  busy = true;
  index = i;
  currentSegKey = null;  // anything still loading for the previous question is now stale
  segReady = false;
  updateButtons();
  const q = questions[i];
  $('#q-num').textContent = `Question ${i + 1} of ${questions.length}.`;
  $('#q-text').textContent = q.prompt;
  $('#q-help').innerHTML = DEFAULT_HELP;
  $('.qbox').classList.remove('correct', 'wrong');
  explainAvailable = false;
  applyExplainState();
  viewer.setMarkerEnabled(false);
  try {
    await segChain;                       // let an in-flight answer-data load finish first
    if (mine !== token) return;
    viewer.unloadSegmentation();          // the previous question's structure must disappear
    if (loadedCaseId !== q.case_id) await loadCaseFor(q.case_id);
    if (mine !== token) return;
    viewer.resetView();
    const res = results.get(q.id);
    if (res) viewer.setMarker(res.marker); else viewer.setMarkerEnabled(true);

    // The CT is ready: let the student look around and place a marker right away.
    busy = false;
    shownAt = performance.now();
    const ready = startSegment(q);
    refreshStatus();
    updateButtons();
    const key = currentSegKey;
    if (res) ready.then(() => { if (mine === token && currentSegKey === key && segReady) reveal(q, res); });

    // Preload the next different case in the quiz, however far ahead (answered ones too, for reviewing)
    const next = [...questions.slice(i + 1), ...questions.slice(0, i)].find((n) => n.case_id !== loadedCaseId);
    if (next) viewer.prefetchCase(DATA_BASE, next.case_id);
  } catch (err) {
    console.error(err);
    setMsg(`Error: ${err.message} (see browser console)`);
    if (mine === token) busy = false;
  } finally {
    if (mine === token) updateButtons();
  }
}

$('#btn-prev').addEventListener('click', () => showQuestion(index - 1));
$('#btn-next').addEventListener('click', () => showQuestion(index + 1));
$('#submit-btn').addEventListener('click', async () => {
  const q = questions[index];
  const marker = viewer.getMarker();
  if (saving || !q || !marker || !segReady || results.has(q.id)) return;
  const res = { marker, ...viewer.gradeMarker(q.segment_number, marker) };
  // Save first, so a result is only shown once it is recorded
  saving = true;
  viewer.setMarkerEnabled(false);
  updateButtons();
  setMsg('Saving your answer…');
  const { error } = await supabase.from('attempts').insert({
    quiz_id: quizId, position: index, question_id: q.id, correct: res.hit, marker,
    distance_mm: Number.isFinite(res.distance) ? res.distance : null,
    time_ms: Math.round(performance.now() - shownAt),
  });
  saving = false;
  if (error?.code === '23505') return location.reload(); // already answered in another tab
  if (error) {
    viewer.setMarkerEnabled(true);
    updateButtons();
    return setMsg(`Your answer was not saved (${error.message}). Press Submit to try again.`);
  }
  results.set(q.id, res);
  reveal(q, res);
  setMsg(scoreText());
  updateButtons();
});

async function run() {
  if (!(await getUser())) return; // initNav sends them to the login page
  quizId = new URLSearchParams(location.search).get('quiz');
  if (!quizId) return location.replace('dashboard.html');
  const [quiz, rows, saved] = await Promise.all([
    supabase.from('quizzes').select('title').eq('id', quizId).maybeSingle(),
    supabase.from('quiz_questions').select('position, question:questions(*)').eq('quiz_id', quizId).order('position'),
    supabase.from('attempts').select('question_id, correct, marker, distance_mm').eq('quiz_id', quizId),
  ]);
  const failed = quiz.error || rows.error || saved.error;
  if (failed) throw failed;
  if (!quiz.data) throw new Error('Quiz not found.');
  $('.title').textContent = quiz.data.title;
  questions = rows.data.map((r) => r.question);
  saved.data.forEach((a) => results.set(a.question_id, { marker: a.marker, hit: a.correct, distance: a.distance_mm }));
  await showQuestion(Math.max(0, questions.findIndex((q) => !results.has(q.id))));
  if (isComplete()) openResults();
}
run().catch((err) => {
  console.error(err);
  $('#q-num').textContent = 'Could not open the quiz.';
  $('#q-help').textContent = err.message;
  setMsg('');
});
