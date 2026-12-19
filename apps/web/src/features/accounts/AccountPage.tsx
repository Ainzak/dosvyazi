import { Avatar } from './ProfileImages';
import { useI18n } from '../../i18n/LocaleContext';
import { LanguageSwitcher } from '../../i18n/LanguageProvider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate } from 'react-router';
import { ArrowRight, LogOut, ShieldCheck, UserRound } from 'lucide-react';
import { login, logout, register, sessionKey, updateProfile } from '../../api/accounts';
import type { UserProfile } from '../../api/accounts';
import { useSession } from './useSession';
import { useEffect } from 'react';
import { callApi, mutateApi, readJson } from '../../api/http';
import type { components } from '../../api/schema';

function mcpReturnPath(search: string) {
  const path = new URLSearchParams(search).get('mcpReturn');
  return path && path.length < 4096 && path.startsWith('/oauth/mcp/authorize?') ? path : null;
}

function AccountAiConnections({ user }: { user: string }) {
  const { t, locale } = useI18n();
  const cache = useQueryClient();
  const key = ['private', user, 'account-mcp-grants'];
  const path = '/api/v1/account/mcp-grants';
  const connections = useQuery({ queryKey: key,
    queryFn: ({ signal }) => callApi(path, { signal }).then(readJson<components['schemas']['McpAccountGrantsResult']>), retry: false });
  const revoke = useMutation({
    mutationFn: (id: string) => mutateApi<void>(`${path}/${id}`, 'DELETE'),
    onSuccess: async () => { await cache.invalidateQueries({ queryKey: key }); },
  });
  if (!connections.data?.enabled && !connections.error) return null;
  return <section className="settings-surface integration-stack" aria-label={t('AI chat access')}>
    <h2>{t('AI chat access')}</h2>
    {(connections.error || revoke.error) && <p role="alert">{t((connections.error ?? revoke.error)!.message)}</p>}
    {connections.data?.grants.length === 0 && <p>{t('No AI clients can read your community chats.')}</p>}
    <ul className="integration-stack integration-bot-list">{connections.data?.grants.map(grant =>
      <li key={grant.id} className="integration-stack integration-card">
        <strong>{grant.clientName}</strong>
        {grant.communityNames.length > 0 && <p>{grant.communityNames.join(', ')}</p>}
        <p>{t('Key expires')} <time dateTime={grant.expiresAt}>{new Date(grant.expiresAt).toLocaleString(locale)}</time></p>
        <div className="integration-actions"><button type="button" className="secondary-button" disabled={revoke.isPending}
          onClick={() => revoke.mutate(grant.id)}>{t('Disconnect AI client')}</button></div>
      </li>)}</ul>
  </section>;
}

function Profile({ user }: { user: UserProfile }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const update = useMutation({ mutationFn: updateProfile, onSuccess: profile => queryClient.setQueryData(sessionKey, profile) });
  const signOut = useMutation({ mutationFn: logout, onSuccess: async () => {
    await queryClient.cancelQueries({ queryKey: sessionKey });
    queryClient.setQueryData(sessionKey, null);
    navigate('/login');
  } });
  return <section className="account-card account-settings"><header className="settings-page-heading"><div className="account-avatar"><Avatar id={user.id}><UserRound size={28} aria-hidden="true" /></Avatar></div><div>
    <p className="eyebrow">{t("YOUR ACCOUNT")}</p><h1>{t("Welcome, ")}{user.displayName}.</h1>
    <p className="account-intro">{t("Your profile is ready. ")}<Link to="/communities">{t("Explore your communities.")}</Link></p></div></header>
    <div className="account-settings-grid"><section className="settings-surface"><h2>{t('Account details')}</h2><div className="account-email"><span>{t("Email address")}</span><strong>{user.email}</strong><p className="field-hint">{t('Only you can see your account email.')}</p></div>
    <form onSubmit={event => { event.preventDefault(); if (update.isPending || signOut.isPending) return; const data = new FormData(event.currentTarget); update.mutate({ displayName: String(data.get('displayName') ?? '') }); }}>
      <label htmlFor="displayName">{t("Display name")}</label>
      <input key={user.displayName} id="displayName" name="displayName" autoComplete="nickname" minLength={2} maxLength={40} defaultValue={user.displayName} required />
      <p className="field-hint">{t("2–40 characters. This is how others will see you.")}</p>
      {update.isError && <p role="alert" className="form-error">{t(update.error.message)}</p>}
      {update.isSuccess && <p role="status" className="form-success">{t("Profile saved.")}</p>}
      <button className="primary-button" disabled={update.isPending || signOut.isPending}>{update.isPending ? t("Saving…") : t("Save profile")}</button>
    </form></section><aside className="account-settings-aside"><section className="settings-surface"><h2>{t('Your public profile')}</h2><p className="field-hint">{t('Change your avatar, cover, games and interests. Signed-in users can see your profile.')}</p><Link className="secondary-button profile-edit-link" to={`/profiles/${user.id}`}>{t('Edit games, interests and profile details')}<ArrowRight size={18} aria-hidden="true" /></Link></section>
    <section className="settings-surface"><h2>{t('Account security')}</h2><Link className="settings-text-link" to="/forgot-password">{t('Forgot your password?')}</Link><div className="account-security"><ShieldCheck size={17} aria-hidden="true" /><span>{t("Sign out when you finish on a shared device.")}</span></div>
    {signOut.isError && <p role="alert" className="form-error">{t(signOut.error.message)}</p>}
    <button className="sign-out-button" onClick={() => signOut.mutate()} disabled={signOut.isPending || update.isPending}><LogOut size={16} aria-hidden="true" />{signOut.isPending ? t("Signing out…") : t("Sign out")}</button></section>
    <AccountAiConnections user={user.id} /></aside></div>
  </section>;
}

function SignInForm({ mode }: { mode: 'login' | 'register' }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const navigate = useNavigate(); const location = useLocation();
  const destination = (location.state as { returnTo?: unknown } | null)?.returnTo;
  const returnTo = typeof destination === 'string' && (/^\/invite\/[a-f0-9]{64}$/.test(destination) ||
    /^\/voice-guest\/[a-f0-9-]{36}\/[a-f0-9-]{36}(?:#[A-F0-9]{48})?$/.test(destination) ||
    /^\/bot-applications\/[a-f0-9-]{36}\/install$/.test(destination)) ? destination : '/account';
  const isRegister = mode === 'register';
  const submit = useMutation({ mutationFn: (data: FormData) => {
    const credentials = { email: String(data.get('email') ?? ''), password: String(data.get('password') ?? '') };
    return isRegister ? register({ ...credentials, displayName: String(data.get('displayName') ?? '') }) : login(credentials);
  }, onSuccess: async profile => {
    await queryClient.cancelQueries({ queryKey: sessionKey });
    queryClient.setQueryData(sessionKey, profile);
    const mcpReturn = mcpReturnPath(location.search);
    if (mcpReturn) window.location.assign(mcpReturn);
    else navigate(returnTo);
  } });
  return <section className="account-card"><div className="account-avatar"><UserRound size={28} aria-hidden="true" /></div>
    <p className="eyebrow">{isRegister ? t("MAKE YOURSELF AT HOME") : t("GOOD TO SEE YOU")}</p>
    <h1>{isRegister ? t("Create your account.") : t("Welcome back.")}</h1>
    <p className="account-intro">{isRegister ? t("Your first step toward a shared space.") : t("Sign in to your Dosvyazi account.")}</p>
    <form onSubmit={event => { event.preventDefault(); submit.mutate(new FormData(event.currentTarget)); }}>
      {isRegister && <><label htmlFor="displayName">{t("Display name")}</label><input id="displayName" name="displayName" autoComplete="nickname" minLength={2} maxLength={40} required /></>}
      <label htmlFor="email">{t("Email address")}</label><input id="email" name="email" type="email" autoComplete="email" maxLength={254} required />
      <label htmlFor="password">{t("Password")}</label><input id="password" name="password" type="password" autoComplete={isRegister ? 'new-password' : 'current-password'} minLength={isRegister ? 12 : 1} maxLength={128} required />
      {isRegister && <p className="field-hint">{t("Use 12–128 characters with at least 4 different characters. A long passphrase works well.")}</p>}
      {submit.isError && <p role="alert" className="form-error">{t(submit.error.message)}</p>}
      <button className="primary-button" disabled={submit.isPending}>{submit.isPending ? t("Please wait…") : isRegister ? t("Create account") : t("Sign in")}</button>
    </form>
    <p className="account-switch">{isRegister ? t("Already have an account? ") : t("New to Dosvyazi? ")}<Link to={isRegister ? '/login' : '/register'} state={{ returnTo }}>{isRegister ? t("Sign in") : t("Create an account")}</Link></p>
    {!isRegister && <p className="account-switch"><Link to="/forgot-password">{t('Forgot your password?')}</Link></p>}
  </section>;
}

export function AccountPage({ mode = 'login' }: { mode?: 'login' | 'register' }) {
  const { t } = useI18n();
  const session = useSession();
  const location = useLocation();
  useEffect(() => {
    const destination = mcpReturnPath(location.search);
    if (session.data && destination) window.location.assign(destination);
  }, [session.data, location.search]);
  return <div className="account-page">
    <section className="account-language" aria-label={t('Interface language')}><LanguageSwitcher /></section>
    {session.isPending ? <section className="account-card"><p role="status">{t("Checking your session…")}</p></section> : session.isError ? <section className="account-card"><h1>{t("Connection interrupted.")}</h1><p role="alert" className="form-error">{t("We could not check your session. Check your connection and try again.")}</p><button className="primary-button" onClick={() => void session.refetch()} disabled={session.isFetching}>{session.isFetching ? t("Checking…") : t("Try again")}</button></section> : session.data ? <Profile key={session.data.id} user={session.data} /> : <SignInForm key={mode} mode={mode} />}
  </div>;
}
