import './style.css';
import { initNav } from './session.js';
import { supabase } from './supabase.js';

const $ = (s) => document.querySelector(s);
const openQuiz = (id) => (location.href = `quiz.html?quiz=${id}`);

async function loadHistory() {
  const { data, error } = await supabase.from('quizzes')
    .select('id, number, title, status, question_count, quiz_questions(attempts(correct))')
    .order('number', { ascending: false });
  if (error) throw error;
  $('#dash-msg').textContent = data.length ? '' : 'No quizzes yet. Press New quiz to start one.';
  $('#history').hidden = !data.length;
  $('#rows').replaceChildren(...data.map((z) => {
    const answers = z.quiz_questions.flatMap((q) => [].concat(q.attempts || []));
    const right = answers.filter((a) => a.correct).length;
    const done = z.status === 'complete';
    const link = Object.assign(document.createElement('a'), { href: `quiz.html?quiz=${z.id}`, textContent: z.title });
    const tr = document.createElement('tr');
    [z.number, link, done ? 'Complete' : 'In progress', z.question_count, right, answers.length - right,
      done ? `${((100 * right) / z.question_count).toFixed(1)}%` : ''].forEach((v, i) => {
      const td = document.createElement('td');
      td.dataset.label = ['Quiz', 'Title', 'Status', 'Questions', 'Correct', 'Incorrect', 'Score'][i];
      td.append(v instanceof Node ? v : String(v));
      tr.append(td);
    });
    tr.addEventListener('click', (e) => { if (!e.target.closest('a')) openQuiz(z.id); });
    return tr;
  }));
}

// Ring chart: each active question's most recent answer, from completed quizzes only
async function loadStats() {
  const [questions, latest] = await Promise.all([
    supabase.from('questions').select('id, specialty, anatomy_type').eq('active', true).eq('question_type', 'mark_inside_mask'),
    supabase.from('latest_attempts').select('question_id, correct'),
  ]);
  if (questions.error || latest.error) throw questions.error || latest.error;
  const active = new Set(questions.data.map((q) => q.id));
  if (!active.size) return ($('#stats-msg').textContent = 'No questions are available yet.');
  const answered = latest.data.filter((a) => active.has(a.question_id));
  const right = answered.filter((a) => a.correct).length;
  const parts = [['Correct', right, 'good'], ['Incorrect', answered.length - right, 'bad'], ['Unattempted', active.size - answered.length, 'steel']];
  const score = answered.length ? `${((100 * right) / answered.length).toFixed(1)}%` : '–';

  // Radius 15.9155 gives a circumference of 100, so each arc length is its percentage
  let start = 0;
  const arcs = parts.map(([, n, color]) => {
    const len = (100 * n) / active.size;
    const arc = len ? `<circle cx="21" cy="21" r="15.9155" stroke="var(--${color})" stroke-dasharray="${len} ${100 - len}" stroke-dashoffset="${25 - start}"/>` : '';
    start += len;
    return arc;
  }).join('');
  const summary = parts.map(([name, n]) => `${name}: ${n}`).join(', ');
  $('#ring').innerHTML = `
    <svg width="220" height="220" viewBox="0 0 42 42" role="img" aria-label="${score} correct of attempted. ${summary}">
      <g fill="none" stroke-width="4">${arcs}</g>
      <text class="ring-score" x="21" y="21.5">${score}</text>
      <text class="ring-sub" x="21" y="26">${answered.length ? 'correct' : 'no finished quizzes'}</text>
    </svg>
    <figcaption>${parts.map(([name, n, color]) => `<span><i style="background:var(--${color})"></i>${name} ${n}</span>`).join('')}</figcaption>`;
  $('#ring').hidden = false;

  const results = new Map(latest.data.map((a) => [a.question_id, a.correct]));
  const tabs = [...document.querySelectorAll('[data-column]')];
  const show = (column) => {
    tabs.forEach((t) => t.setAttribute('aria-pressed', String(t.dataset.column === column)));
    drawBars(questions.data, results, column);
  };
  tabs.forEach((t) => (t.onclick = () => show(t.dataset.column)));
  show('specialty');
  $('#bar-box').hidden = false;
}

// One full-height bar per category: red (bottom), green, blue-gray (top)
function drawBars(questions, results, column) {
  const groups = new Map();
  for (const q of questions) {
    const name = q[column] || 'Untagged';
    const g = groups.get(name) || { wrong: 0, right: 0, none: 0 };
    const r = results.get(q.id);
    g[r === undefined ? 'none' : r ? 'right' : 'wrong'] += 1;
    groups.set(name, g);
  }
  const el = (className, text = '') => Object.assign(document.createElement('div'), { className, textContent: text });
  $('#bars').replaceChildren(...[...groups].sort(([a], [b]) => a.localeCompare(b)).map(([name, g]) => {
    const tried = g.right + g.wrong;
    const col = el('bar-col'), bar = el('bar');
    col.title = name;
    bar.title = `${name}: ${g.right} correct, ${g.wrong} incorrect, ${g.none} unattempted`;
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', bar.title);
    for (const [n, color] of [[g.wrong, 'bad'], [g.right, 'good'], [g.none, 'steel']]) {
      const part = el('');
      part.style.cssText = `flex: ${n} 0 0; background: var(--${color})`;
      bar.append(part);
    }
    col.append(el('bar-score', tried ? `${((100 * g.right) / tried).toFixed(1)}%` : '–'), bar, el('bar-name', name.slice(0, 6)));
    return col;
  }));
}

// New quiz panel
const dlg = $('#new-dialog');
const groups = [['#f-specialty', 'specialty'], ['#f-type', 'anatomy_type']];
const boxes = (id) => [...document.querySelectorAll(`${id} input`)];
const syncToggle = (id) => ($(`${id} button`).textContent = boxes(id).every((b) => b.checked) ? 'Deselect all' : 'Select all');

groups.forEach(([id]) => {
  $(`${id} button`).addEventListener('click', () => {
    const on = !boxes(id).every((b) => b.checked);
    boxes(id).forEach((b) => (b.checked = on));
    syncToggle(id);
  });
  $(id).addEventListener('change', () => syncToggle(id));
});

async function openPanel() {
  $('#new-msg').textContent = '';
  $('#create-btn').disabled = true;
  dlg.showModal();
  const { data, error } = await supabase.from('questions').select('specialty, anatomy_type')
    .eq('active', true).eq('question_type', 'mark_inside_mask');
  if (error) return ($('#new-msg').textContent = error.message);
  groups.forEach(([id, column]) => {
    const values = [...new Set(data.map((q) => q[column]).filter(Boolean))].sort();
    $(`${id} .checks`).replaceChildren(...values.map((v) => {
      const label = document.createElement('label');
      const box = Object.assign(document.createElement('input'), { type: 'checkbox', value: v, checked: true });
      label.append(box, ` ${v}`);
      return label;
    }));
    syncToggle(id);
  });
  if (!data.length) return ($('#new-msg').textContent = 'No questions are available yet.');
  $('#create-btn').disabled = false;
}
$('#new-btn').addEventListener('click', openPanel);
$('#new-close').addEventListener('click', () => dlg.close());
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

$('#new-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const say = (t) => ($('#new-msg').textContent = t);
  // null means "everything", which also keeps questions that have no tag
  const [specialties, types] = groups.map(([id]) => {
    const all = boxes(id), picked = all.filter((b) => b.checked).map((b) => b.value);
    return picked.length === all.length ? null : picked;
  });
  const count = Number($('#count').value);
  if (specialties?.length === 0 || types?.length === 0) return say('Select at least one specialty and one anatomical type.');
  if (!Number.isInteger(count) || count < 5 || count > 40) return say('Enter a whole number from 5 to 40.');
  $('#create-btn').disabled = true;
  say('Creating your quiz…');
  const { data, error } = await supabase.rpc('create_quiz', {
    p_specialties: specialties, p_anatomy_types: types,
    p_mode: new FormData(e.target).get('mode'), p_count: count,
  });
  if (error) { $('#create-btn').disabled = false; return say(error.message); }
  openQuiz(data);
});

// Coming back with the browser's Back button: refresh the table
window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

initNav().then((user) => {
  if (!user) return location.replace('login.html');
  loadStats().catch((err) => { console.error(err); $('#stats-msg').textContent = `Could not load your statistics: ${err.message}`; });
  return loadHistory();
}).catch((err) => { console.error(err); $('#dash-msg').textContent = `Could not load your quizzes: ${err.message}`; });
