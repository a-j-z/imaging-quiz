import './style.css';
import { initNav } from './session.js';
import { loadSettings, saveSettings, clean, DEFAULT_SETTINGS, WL_LIMITS } from './prefs.js';

const $ = (s) => document.querySelector(s);
const say = (t) => ($('#s-msg').textContent = t);
const inputs = [...document.querySelectorAll('input[data-p]')];

initNav().then((user) => { if (!user) location.replace('login.html'); });

function fill(s) {
  inputs.forEach((el) => (el.value = s.presets[+el.dataset.p][el.dataset.k]));
  $('#s-tool').value = s.defaultTool;
}

function read() {
  const presets = [{}, {}, {}];
  for (const el of inputs) {
    const n = Number(el.value);
    const [lo, hi] = WL_LIMITS[el.dataset.k];
    if (el.value === '' || !Number.isFinite(n) || n < lo || n > hi) {
      el.focus();
      throw new Error(`${el.dataset.k === 'w' ? 'Window' : 'Level'} must be a number from ${lo} to ${hi}.`);
    }
    presets[+el.dataset.p][el.dataset.k] = Math.round(n);
  }
  return clean({ presets, defaultTool: $('#s-tool').value });
}

$('#settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const s = read();
    say('Saving…');
    await saveSettings(s);
    fill(s);
    say('Saved. Your quiz tab picks the new presets up when you switch back to it.');
  } catch (err) {
    say(err.message);
  }
});
$('#s-reset').addEventListener('click', () => { fill(DEFAULT_SETTINGS); say('Defaults restored. Press Save to keep them.'); });

loadSettings().then(fill);