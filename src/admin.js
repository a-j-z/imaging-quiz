// Admin entry point. With no ?case= it shows the dashboard of case cards; with ?case=<id> it opens that
// case in the viewer (admin-case.js, loaded only then so the dashboard never pulls in Cornerstone).
import './style.css';
import { isAdmin } from './session.js';
import { supabase } from './supabase.js';

const DATA_BASE =
  import.meta.env.VITE_DATA_BASE ||
  `${window.location.origin}${import.meta.env.BASE_URL}data`;

const $ = (s) => document.querySelector(s);
const setMsg = (t) => ($('#footer-msg').textContent = t);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// License -> may it be used in paid features? (non-commercial licenses never may)
const LICENSES = {
  'CC BY 3.0': true, 'CC BY 4.0': true, 'CC0 1.0': true, 'Own work': true,
  'CC BY-NC 3.0': false, 'CC BY-NC 4.0': false, 'Other / unknown': false,
};

const GEAR = '<svg class="ic" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">'
  + [0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<use href="#tooth" transform="rotate(${a} 12 12)"/>`).join('')
  + '<circle class="mask" cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.6"/></svg>';

/* ---------- all cases ---------- */
// Each case: { id, title, site, license, commercial_use_ok, source_note, questionCount,
//              segmentCount: undefined while loading, null if manifest.json cannot be read }
let cases = [];
const cards = new Map(); // case id -> its card element

async function fetchManifest(id) {
  const res = await fetch(`${DATA_BASE}/${encodeURIComponent(id)}/manifest.json`, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
const countSegments = (m) => (Array.isArray(m.segments) ? m.segments.length : 0);

function fillCard(el, c) {
  const link = el.querySelector('.case-open');
  link.textContent = c.title;
  link.href = `?case=${encodeURIComponent(c.id)}`;
  el.querySelector('.case-gear').setAttribute('aria-label', `Settings for ${c.title}`);
  el.querySelector('.case-site').textContent = c.site;
  const seg = el.querySelector('.n-seg');
  seg.classList.toggle('warn', c.segmentCount === null);
  seg.textContent = c.segmentCount === undefined ? 'Segments: …'
    : c.segmentCount === null ? 'No manifest found' : plural(c.segmentCount, 'segment');
  el.querySelector('.n-q').textContent = plural(c.questionCount, 'question');
  const lic = el.querySelector('.case-license');
  lic.textContent = c.license;
  lic.title = c.commercial_use_ok ? 'May be used in paid features' : 'Not for paid features';
}

function makeCard(c) {
  const el = document.createElement('article');
  el.className = 'case-card';
  el.innerHTML = `
    <div class="case-top">
      <h3 class="case-title"><a class="case-open"></a></h3>
      <button type="button" class="ib case-gear" title="Case settings">${GEAR}</button>
    </div>
    <p class="case-site"></p>
    <p class="case-stats"><span class="n-seg"></span><span class="n-q"></span></p>
    <span class="case-license"></span>`;
  el.querySelector('.case-gear').addEventListener('click', () => openDialog(c));
  fillCard(el, c);
  return el;
}

function renderGrid() {
  cases.sort((a, b) => a.id.localeCompare(b.id));
  cards.clear();
  $('#case-grid').replaceChildren(...cases.map((c) => {
    const el = makeCard(c);
    cards.set(c.id, el);
    return el;
  }));
  $('#dash-msg').textContent = cases.length ? '' : 'No cases yet. Press Add case (its folder must already exist in R2).';
}
const updateCard = (c) => { const el = cards.get(c.id); if (el) fillCard(el, c); };

async function startDashboard() {
  $('#dash-view').hidden = false;
  const { data, error } = await supabase.from('cases')
    .select('id,title,site,license,commercial_use_ok,source_note,questions(count)').order('id');
  if (error) throw error;
  cases = data.map(({ questions, ...c }) => ({ ...c, questionCount: questions?.[0]?.count ?? 0, segmentCount: undefined }));
  renderGrid();
  setMsg(cases.length ? 'Ready.' : 'No cases yet.');
  // Segment counts come from each case's manifest.json; fill them in as they arrive
  cases.forEach(async (c) => {
    try { c.segmentCount = countSegments(await fetchManifest(c.id)); } catch (err) {
      console.warn(`Could not read the manifest of ${c.id}`, err);
      c.segmentCount = null;
    }
    updateCard(c);
  });
}

/* ---------- add a case / case settings (one dialog, two modes) ---------- */
const dlg = $('#case-dialog');
const licenseSelect = $('#cd-license');
const say = (t) => ($('#cd-msg').textContent = t);
let editing = null; // the case being edited, or null when adding

function openDialog(c = null) {
  editing = c;
  const adding = !c;
  $('#cd-title').textContent = adding ? 'Add case' : 'Case settings';
  $('#cd-id-label').textContent = adding ? 'Folder name in R2 (e.g. ct003)' : 'Folder name (cannot be changed)';
  $('#cd-id').disabled = !adding;
  $('#cd-id').value = c?.id ?? '';
  $('#cd-title-input').value = c?.title ?? '';
  $('#cd-site').value = c?.site ?? '';
  $('#cd-source').value = c?.source_note ?? '';
  licenseSelect.replaceChildren();
  if (adding) licenseSelect.add(new Option('Choose a license…', ''));
  const names = Object.keys(LICENSES);
  if (c && !names.includes(c.license)) names.push(c.license); // keep a license that is not in the list
  names.forEach((n) => licenseSelect.add(new Option(n, n)));
  licenseSelect.value = c?.license ?? '';
  $('#cd-save').textContent = adding ? 'Add case' : 'Save changes';
  $('#cd-save').disabled = false;
  $('#cd-delete').hidden = adding;
  say('');
  dlg.showModal();
  (adding ? $('#cd-id') : $('#cd-title-input')).focus();
}
$('#add-case-btn').addEventListener('click', () => openDialog());
$('#cd-close').addEventListener('click', () => dlg.close());
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); }); // click outside the panel

$('#case-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const saveBtn = $('#cd-save');
  if (saveBtn.disabled) return;
  const license = licenseSelect.value;
  const row = {
    title: $('#cd-title-input').value.trim(),
    site: $('#cd-site').value.trim(),
    source_note: $('#cd-source').value.trim() || null,
    license,
    commercial_use_ok: Object.hasOwn(LICENSES, license) ? LICENSES[license] : false, // unrecognized licenses stay non-commercial
  };
  saveBtn.disabled = true;
  try {
    if (editing) {
      if (!row.title || !row.site) return say('Title and site are required.');
      say('Saving…');
      const { error } = await supabase.from('cases').update(row).eq('id', editing.id);
      if (error) return say(error.message);
      Object.assign(editing, row);
      updateCard(editing);
      dlg.close();
      return;
    }
    const id = $('#cd-id').value.trim();
    if (!id || !row.title || !row.site || !row.license) return say('Folder name, title, site and license are required.');
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return say('The folder name can only use letters, numbers, dashes and underscores.');
    if (cases.some((c) => c.id === id)) return say('A case with that folder name already exists.');
    say('Checking the scan folder in R2…');
    let manifest;
    try { manifest = await fetchManifest(id); } catch (err) {
      return say(`Could not read ${id}/manifest.json from the data bucket (${err.message}). Upload the case folder first, then add it here.`);
    }
    say('Saving…');
    const { error } = await supabase.from('cases').insert({ id, ...row });
    if (error) return say(error.code === '23505' ? 'A case with that folder name already exists.' : error.message);
    const added = { id, ...row, questionCount: 0, segmentCount: countSegments(manifest) };
    cases.push(added);
    renderGrid();
    dlg.close();
    cards.get(id)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    setMsg(`Added ${id}.`);
  } finally {
    saveBtn.disabled = false;
  }
});

$('#cd-delete').addEventListener('click', async () => {
  if (!editing) return;
  const c = editing;
  const typed = prompt(`This deletes case "${c.id}" and its ${plural(c.questionCount, 'question')}. The scan files in R2 are NOT deleted.\n\nType the folder name to confirm:`);
  if (typed !== c.id) return;
  const { error } = await supabase.from('cases').delete().eq('id', c.id);
  if (error) return say(error.code === '23503' ? 'This case is used in a saved quiz, so it cannot be deleted. Untick Active on its questions to keep them out of new quizzes.' : error.message);
  cases = cases.filter((x) => x.id !== c.id);
  renderGrid();
  dlg.close();
  setMsg(`Deleted ${c.id}.`);
});

/* ---------- start ---------- */
async function run() {
  // Convenience only: the real protection is the database rules (supabase/02_cases_questions.sql).
  if (!(await isAdmin())) { location.replace('./'); return; }
  const wanted = new URLSearchParams(location.search).get('case');
  if (!wanted) return startDashboard();
  $('#case-view').hidden = false;
  const { start } = await import('./admin-case.js'); // brings in the viewer (Cornerstone) only now
  await start(wanted);
}
run().catch((err) => { console.error(err); setMsg(`Error: ${err.message} (see browser console)`); });
