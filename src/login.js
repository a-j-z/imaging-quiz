import './style.css';
import { supabase } from './supabase.js';
import { getUser } from './session.js';

const $ = (id) => document.getElementById(id);
const say = (t) => ($('login-msg').textContent = t);
const creds = () => ({ email: $('email').value.trim(), password: $('password').value });

if (!supabase) say('Supabase is not configured yet (see .env).');
getUser().then((u) => { if (u) location.replace('./'); });

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!supabase) return;
  const { email, password } = creds();
  if (!email || !password) return say('Enter your email and password.');
  say('Logging in…');
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return say(error.message);
  location.href = './';
});

$('signup-btn').addEventListener('click', async () => {
  if (!supabase) return;
  const { email, password } = creds();
  if (!email || password.length < 6) return say('Enter an email and a password of at least 6 characters.');
  say('Creating account…');
  const { data, error } = await supabase.auth.signUp({
    email, password,
    options: { emailRedirectTo: `${location.origin}${import.meta.env.BASE_URL}` },
  });
  if (error) return say(error.message);
  if (data.session) location.href = './';        // email confirmation is off: already signed in
  else say('Account created. Check your email for a confirmation link, then log in.');
});

$('google-btn').addEventListener('click', async () => {
  if (!supabase) return;
  say('Opening Google…');
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: `${location.origin}${import.meta.env.BASE_URL}` }, // back to the home page afterwards
  });
  if (error) say(error.message);
});