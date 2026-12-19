// The viewer's toolbar: window/level presets and the left-click tools. This is the same strip as on the quiz
// page (without Submit). Custom presets 1-3 and the starting tool come from the person's own settings.
import { loadSettings } from './prefs.js';

const MARKUP = `
    <div class="tools-row">
      <span class="wl-label">Window/Level Presets:</span>
      <div class="wl-group" role="group" aria-label="Window/level presets">
        <button class="ib wl active" data-w="400" data-l="40" aria-label="Soft tissue window" title="Soft tissue">
          <svg class="ic" width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10.5C3 7.5 7 6 12 6.5c5 .5 9 2 9 5.2 0 3.5-4.5 5.3-8 5.3-2.6 0-3.6-1.200-6-1.200C4.2 15.800 3 13.500 3 10.500z"/><path d="M13 6.600C13 9.500 11.800 12 9.500 14"/></svg>
        </button>
        <button class="ib wl" data-w="1800" data-l="400" aria-label="Bone window" title="Bone">
          <svg class="ic" width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><g transform="rotate(-45 12 12)"><rect x="6" y="10" width="12" height="4"/><circle class="mask" cx="6" cy="9.200" r="2"/><circle class="mask" cx="6" cy="14.800" r="2"/><circle class="mask" cx="18" cy="9.200" r="2"/><circle class="mask" cx="18" cy="14.800" r="2"/></g></svg>
        </button>
        <button class="ib wl" data-w="1500" data-l="-600" aria-label="Lung window" title="Lung">
          <svg class="ic" width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v6M12 9l-3 3M12 9l3 3"/><path d="M9 8C6.500 8 4.200 13 4 17c-.1 2 1.300 3 3 3 2 0 3-1.500 3-4v-6c0-1.200-.4-2-1-2z"/><path d="M15 8c2.500 0 4.800 5 5 9 .1 2-1.300 3-3 3-2 0-3-1.500-3-4v-6c0-1.200.4-2 1-2z"/></svg>
        </button>
        <button class="ib wl" data-w="80" data-l="40" aria-label="Brain window" title="Brain">
          <svg class="ic" width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4.500C10.500 3 7.500 3.500 6.800 6 5 6.500 4.200 8.500 5 10c-1 1.200-.8 3.200.5 4 .2 2.200 2.500 3.500 4.300 3 .6 1 1.500 1.500 2.200 1.500s1.600-.5 2.200-1.500c1.800.5 4.100-.8 4.300-3 1.300-.8 1.500-2.800.5-4 .8-1.500 0-3.500-1.800-4-.7-2.500-3.700-3-5.200-1.500z"/><path d="M12 4.500v14M8 9.500c1.500 0 2.500 1 2.500 2.500M16 9.500c-1.500 0-2.500 1-2.500 2.500"/></svg>
        </button>
        <button class="ib wl" data-custom="0" data-w="400" data-l="40" title="Custom preset 1: W 400 / L 40" aria-label="Custom preset 1">1</button>
        <button class="ib wl" data-custom="1" data-w="400" data-l="40" title="Custom preset 2: W 400 / L 40" aria-label="Custom preset 2">2</button>
        <button class="ib wl" data-custom="2" data-w="400" data-l="40" title="Custom preset 3: W 400 / L 40" aria-label="Custom preset 3">3</button>
      </div>

      <span class="wl-label">Left click:</span>
      <div class="tool-group" role="group" aria-label="What a left click does">
        <button class="ib tool active" data-tool="marker" title="Place marker (M)" aria-label="Place marker">
          <svg class="ic" width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="5"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4"/></svg>
        </button>
        <button class="ib tool" data-tool="scroll" title="Scroll through slices (S)" aria-label="Scroll through slices">
          <svg class="ic" width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 9l4-4 4 4M8 15l4 4 4-4M12 5v14"/></svg>
        </button>
        <button class="ib tool" data-tool="pan" title="Pan (P, or hold Space)" aria-label="Pan">
          <svg class="ic" width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/></svg>
        </button>
        <button class="ib tool" data-tool="zoom" title="Zoom (Z)" aria-label="Zoom">
          <svg class="ic" width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21M8 10.5h5M10.5 8v5"/></svg>
        </button>
      </div>
    </div>
`;

/** Fill `host` with the toolbar and wire it to `viewer`. Returns { setActiveTool } for the viewer's onToolChange. */
export function mountToolbar(host, viewer) {
  host.innerHTML = MARKUP;
  const tools = [...host.querySelectorAll('.tool')];
  const setActiveTool = (t) => tools.forEach((b) => b.classList.toggle('active', b.dataset.tool === t));

  tools.forEach((btn) => btn.addEventListener('click', () => viewer.setTool(btn.dataset.tool)));

  host.querySelectorAll('.wl[data-w]').forEach((btn) => btn.addEventListener('click', () => {
    host.querySelectorAll('.wl').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    viewer.setWindowLevel(+btn.dataset.w, +btn.dataset.l);
  }));

  loadSettings().then((s) => {
    host.querySelectorAll('[data-custom]').forEach((b) => {
      const p = s.presets[+b.dataset.custom];
      b.dataset.w = p.w;
      b.dataset.l = p.l;
      b.title = `Custom preset ${+b.dataset.custom + 1}: W ${p.w} / L ${p.l}`;
      if (b.classList.contains('active')) viewer.setWindowLevel(p.w, p.l);
    });
    viewer.setTool(s.defaultTool);
  });

  return { setActiveTool };
}
