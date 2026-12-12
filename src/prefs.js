// Per-user settings, stored in Supabase (table user_settings). Everything falls back to safe defaults.
import { supabase } from './supabase.js';
import { getUser } from './session.js';
import { TOOLS } from './tools.js';

export const WL_LIMITS = { w: [1, 10000], l: [-3000, 5000] };
export const DEFAULT_SETTINGS = {
  presets: [{ w: 400, l: 40 }, { w: 400, l: 40 }, { w: 400, l: 40 }], // soft tissue
  defaultTool: 'marker',
};

const num = (v, [lo, hi], fallback) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= lo && n <= hi ? Math.round(n) : fallback;
};

/** Always returns a complete, valid settings object, whatever was stored. */
export function clean(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    presets: DEFAULT_SETTINGS.presets.map((p, i) => ({
      w: num(r.presets?.[i]?.w, WL_LIMITS.w, p.w),
      l: num(r.presets?.[i]?.l, WL_LIMITS.l, p.l),
    })),
    defaultTool: TOOLS.includes(r.defaultTool) ? r.defaultTool : DEFAULT_SETTINGS.defaultTool,
  };
}

export async function loadSettings() {
  const user = await getUser();
  if (!user || !supabase) return clean(null);
  const { data, error } = await supabase.from('user_settings').select('settings').eq('user_id', user.id).maybeSingle();
  if (error) console.warn('Could not load settings:', error.message);
  return clean(data?.settings);
}

export async function saveSettings(settings) {
  const user = await getUser();
  if (!user) throw new Error('You need to be signed in to save settings.');
  const { error } = await supabase.from('user_settings').upsert({
    user_id: user.id, settings: clean(settings), updated_at: new Date().toISOString(),
  });
  if (error) throw error;
}