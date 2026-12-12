import './style.css';
import { createViewer } from './viewer.js';
import { initNav } from './session.js';

// The quiz is for signed-in users: send everyone else to the login page
initNav().then((user) => { if (!user) location.replace('login.html'); });

const DATA_BASE =
  import.meta.env.VITE_DATA_BASE ||
  `${window.location.origin}${import.meta.env.BASE_URL}data`;
const CASE_ID = 'ct001';

const $ = (s) => document.querySelector(s);
const setMsg = (t) => ($('#footer-msg').textContent = t);
const viewer = createViewer($('#viewer'), { onMessage: setMsg });

// Don't leave keyboard focus on a clicked button (Space would re-trigger it)
document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b && e.detail > 0) b.blur();
});

async function run() {
  const { imageIds } = await viewer.loadCase(DATA_BASE, CASE_ID);
  document.querySelectorAll('.wl[data-w]').forEach((btn) =>
    btn.addEventListener('click', () => {
      document.querySelectorAll('.wl').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      viewer.setWindowLevel(+btn.dataset.w, +btn.dataset.l);
    })
  );
  setMsg(`Loaded ${imageIds.length} slices.`);
}
run().catch((err) => { console.error(err); setMsg(`Error: ${err.message} (see browser console)`); });