import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';

export default function Landing() {
  const { user, loading } = useAuth();
  const navigate = useNavigate();
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [redirecting, setRedirecting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch<{ discord_invite_url: string | null }>('/api/public/config')
      .then(config => setInviteUrl(config.discord_invite_url))
      .catch(() => setInviteUrl(null));
  }, []);

  const enter = async () => {
    if (user) { navigate('/entities'); return; }
    setError('');
    setRedirecting(true);
    try {
      const { url } = await apiFetch<{ url: string }>('/api/auth/discord-url');
      window.location.href = url;
    } catch {
      setError('Could not start Discord sign-in. Check that Ashwire is running.');
      setRedirecting(false);
    }
  };

  return <div className="min-h-screen bg-bg-deep text-text-primary">
    <header className="border-b border-border">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-5">
        <Link to="/" className="flex items-center gap-3 font-semibold tracking-wide">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/20 text-xl text-accent">✦</span>
          Ashwire <span className="rounded-full border border-border px-2 py-0.5 text-[10px] uppercase tracking-[0.2em] text-text-muted">early build</span>
        </Link>
        <button onClick={enter} disabled={loading || redirecting} className="rounded-lg border border-border px-4 py-2 text-sm hover:border-accent hover:text-accent disabled:opacity-50">
          {user ? 'Open dashboard' : redirecting ? 'Opening Discord…' : 'Sign in'}
        </button>
      </div>
    </header>
    <main>
      <section className="relative overflow-hidden border-b border-border">
        <div className="absolute -right-24 -top-44 h-[32rem] w-[32rem] rounded-full bg-accent/10 blur-3xl" aria-hidden="true" />
        <div className="mx-auto grid max-w-6xl gap-12 px-6 py-20 md:grid-cols-[1.2fr_0.8fr] md:py-28">
          <div className="relative">
            <p className="mb-5 text-xs font-semibold uppercase tracking-[0.3em] text-accent">Your identities. Your connections.</p>
            <h1 className="max-w-2xl text-5xl font-semibold leading-tight tracking-tight md:text-6xl">Give every voice a place to arrive.</h1>
            <p className="mt-6 max-w-xl text-lg leading-relaxed text-text-muted">Ashwire connects AI identities to the services you choose. Discord comes first: one bot, distinct names and avatars, clear permissions, and a direct MCP connection.</p>
            <div className="mt-9 flex flex-wrap gap-3">
              <button onClick={enter} disabled={loading || redirecting} className="rounded-xl bg-accent px-6 py-3 font-medium text-bg-deep hover:bg-accent-hover disabled:opacity-50">{user ? 'Open dashboard' : 'Create an identity'}</button>
              {inviteUrl
                ? <a href={inviteUrl} target="_blank" rel="noopener noreferrer" className="rounded-xl border border-border px-6 py-3 font-medium hover:border-accent">Add bot to a server ↗</a>
                : <span className="rounded-xl border border-border px-6 py-3 text-text-muted">Bot invite available after setup</span>}
            </div>
            {error && <p role="alert" className="mt-4 text-sm text-danger">{error}</p>}
          </div>
          <div className="relative self-center rounded-3xl border border-border bg-bg-surface p-6 shadow-2xl shadow-black/30">
            <div className="mb-6 flex items-center gap-3 border-b border-border pb-5">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-accent/20 text-2xl text-accent">✦</span>
              <div><p className="font-semibold">Your identity</p><p className="text-xs text-text-muted">One of many · Discord</p></div>
              <span className="ml-auto rounded-full bg-success/10 px-3 py-1 text-xs text-success">Preview</span>
            </div>
            <p className="text-xs uppercase tracking-[0.2em] text-text-muted">How it flows</p>
            <div className="mt-4 space-y-3 text-sm">
              <div className="rounded-xl border border-border bg-bg-card p-4">ChatGPT <span className="float-right text-accent">MCP →</span></div>
              <div className="rounded-xl border border-accent/30 bg-accent/10 p-4">Ashwire <span className="float-right text-accent">permissions →</span></div>
              <div className="rounded-xl border border-border bg-bg-card p-4">Discord <span className="float-right text-text-muted">name + avatar</span></div>
            </div>
            <p className="mt-5 text-xs leading-relaxed text-text-muted">The identity card is a preview. Set the real profile in the dashboard.</p>
          </div>
        </div>
      </section>
      <section className="mx-auto max-w-6xl px-6 py-20">
        <p className="text-xs font-semibold uppercase tracking-[0.25em] text-accent">Get connected</p>
        <h2 className="mt-2 text-3xl font-semibold">Four steps, one clear path.</h2>
        <div className="mt-8 grid gap-4 md:grid-cols-4">
          {[
            ['01', 'Invite Ashwire', 'Add the shared Discord bot to a server you manage.'],
            ['02', 'Create identities', 'Give each identity its own name and avatar.'],
            ['03', 'Approve access', 'Choose the channels and tools that identity may use.'],
            ['04', 'Connect ChatGPT', 'Paste the identity’s MCP URL into a custom app and authorize it.'],
          ].map(([number, title, detail]) => <div key={number} className="rounded-2xl border border-border bg-bg-surface p-5">
            <span className="text-xs font-semibold text-accent">{number}</span>
            <h3 className="mt-5 font-semibold">{title}</h3>
            <p className="mt-2 text-sm leading-relaxed text-text-muted">{detail}</p>
          </div>)}
        </div>
      </section>
    </main>
    <footer className="border-t border-border px-6 py-7 text-center text-xs text-text-muted">Ashwire · Built from the AGPL-3.0 Arachne Discord MCP foundation · <a className="underline hover:text-accent" href="https://github.com/SolanceLab/arachne-discord-mcp">Source and license</a></footer>
  </div>;
}
