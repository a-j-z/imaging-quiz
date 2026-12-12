import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_KEY; // the PUBLISHABLE (anon) key, never the service_role key

export const supabase = url && key ? createClient(url, key) : null;
if (!supabase) console.warn('Supabase is not configured: add VITE_SUPABASE_URL and VITE_SUPABASE_KEY to .env');