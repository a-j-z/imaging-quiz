import { supabase } from './supabase.js';

export async function getUser() {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.user ?? null;
}

/** True if the signed-in user has a row in the `admins` table (users can only see their own row). */
export async function isAdmin() {
  const user = await getUser();
  if (!user) return false;
  const { data, error } = await supabase.from('admins').select('user_id').eq('user_id', user.id).maybeSingle();
  console.info('Admin check:', { userId: user.id, email: user.email, row: data, error });
  return !error && !!data;
}

/** Show/hide page elements for the current login state. Call once per page. */
export async function initNav() {
  const user = await getUser();
  document.querySelectorAll('[data-when="out"]').forEach((el) => (el.hidden = !!user));
  document.querySelectorAll('[data-when="in"]').forEach((el) => (el.hidden = !user));
  document.querySelectorAll('[data-user-email]').forEach((el) => (el.textContent = user?.email ?? ''));
  document.querySelectorAll('[data-logout]').forEach((el) =>
    el.addEventListener('click', async () => { await supabase.auth.signOut(); location.href = './'; })
  );
  if (await isAdmin()) document.querySelectorAll('[data-admin-only]').forEach((el) => (el.hidden = false));
  return user;
}