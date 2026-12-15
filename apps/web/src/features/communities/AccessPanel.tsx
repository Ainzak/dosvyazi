import { useI18n } from '../../i18n/LocaleContext';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { communityKeys, getAccess, listMembers, saveAccess } from '../../api/communities';
import type { AccessPolicy, MemberSummary } from '../../api/communities';
import { ApiError } from '../../api/http';
import { ConfirmAction } from '../../layout/ConfirmAction';

type Rule = AccessPolicy['channelRules'][number];
const permissions = [{ bit: 1, name: 'ViewChannel' }, { bit: 2, name: 'SendMessage' }, { bit: 4, name: 'ManageMessages' }, { bit: 32, name: 'ManageChannels' }, { bit: 64, name: 'ManageRoles' }, { bit: 128, name: 'ManageInvites' }, { bit: 512, name: 'KickMembers' }, { bit: 1024, name: 'BanMembers' }, { bit: 2048, name: 'ConnectVoice' }, { bit: 4096, name: 'SpeakVoice' }, { bit: 8192, name: 'ModerateVoice' }, { bit: 16384, name: 'ShareScreen' }, { bit: 32768, name: 'UseCamera' }];

type Props = {
  community: string;
  user: string;
  channels: boolean;
  roleBack: RefObject<HTMLButtonElement | null>;
  onDirty: (dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
};
type EditorProps = Props & { initial: AccessPolicy; members: MemberSummary[]; reload: () => Promise<void> };

function PolicyEditor({ initial, members, community, user, channels, roleBack, reload, onDirty, onBusy }: EditorProps) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [policy, setPolicy] = useState(initial);
  const [role, setRole] = useState(community);
  const [kind, setKind] = useState<'channelRules' | 'categoryRules' | 'voiceRules'>('channelRules');
  const [resource, setResource] = useState(initial.channels[0]?.id ?? '');
  const command = useRef({ payload: '', id: crypto.randomUUID() });
  const [baseline, setBaseline] = useState(initial);
  const dirty = JSON.stringify(policy) !== JSON.stringify(baseline);
  const [detail, setDetail] = useState(false);
  const [assign, setAssign] = useState(false);
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);

  const save = useMutation({ mutationFn: () => {
    const payload = JSON.stringify(policy);
    if (command.current.payload !== payload) command.current = { payload, id: crypto.randomUUID() };
    return saveAccess(community, command.current.id, policy);
  }, onSuccess: async result => {
    const saved = { ...policy, version: result.appliedVersion };
    setBaseline(saved);
    setPolicy(saved);
    await client.invalidateQueries({ queryKey: communityKeys(user, community) });
  } });
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => { onBusy(save.isPending); }, [save.isPending, onBusy]);
  const selectedRole = policy.roles.find(r => r.id === role)!;
  const resources = kind === 'channelRules' ? policy.channels : kind === 'voiceRules' ? policy.voiceChannels ?? [] : policy.categories;
  const rule = (policy[kind] ?? []).find(r => r.resourceId === resource && r.roleId === role);
  const updateRule = (bit: number, value: string) => setPolicy(current => {
    const existing = (current[kind] ?? []).find(r => r.resourceId === resource && r.roleId === role) ?? { resourceId: resource, roleId: role, allow: 0, deny: 0 };
    const next: Rule = { ...existing, allow: Number(existing.allow) & ~bit, deny: Number(existing.deny) & ~bit };
    if (value === 'Allow') next.allow = Number(next.allow) | bit;
    if (value === 'Deny') next.deny = Number(next.deny) | bit;
    return { ...current, [kind]: [...(current[kind] ?? []).filter(r => r.resourceId !== resource || r.roleId !== role), next] };
  });
  const add = (type: 'roles' | 'categories' | 'channels' | 'voiceChannels', name: string, channelKind = 'Text') => {
    const id = crypto.randomUUID();
    if (!name.trim()) return;
    if (type === 'roles') { setRole(id); setDetail(true); setAssign(false); }
    setCreating(false);
    setPolicy(p => type === 'roles' ? { ...p, roles: [...p.roles, { id, name: name.trim(), grants: 0, rank: 1 }] }
      : type === 'categories' ? { ...p, categories: [...p.categories, { id, name: name.trim() }] }
        : type === 'voiceChannels' ? { ...p, voiceChannels: [...p.voiceChannels ?? [], { id, name: name.trim(), categoryId: null }] }
        : { ...p, channels: [...p.channels, { id, name: name.trim(), categoryId: null, kind: channelKind }] });
  };
  const stale = !save.isPending && baseline.version !== initial.version;
  const active = members.filter(member => member.status === 'Active' && !member.isOwner);
  const roleName = (item: AccessPolicy['roles'][number]) => item.id === community ? t('Everyone') : item.name;
  const sorted = [...policy.roles].sort((a, b) => Number(b.rank) - Number(a.rank))
    .filter(item => roleName(item).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  function toggleMember(userId: string, checked: boolean) {
    setPolicy(current => {
      const ids = current.members.find(member => member.userId === userId)?.roleIds ?? [];
      const roleIds = checked ? [...ids, role] : ids.filter(id => id !== role);
      return { ...current, members: [...current.members.filter(member => member.userId !== userId), { userId, roleIds }] };
    });
  }
  const voiceChanged = JSON.stringify([baseline.voiceRules, baseline.voiceChannels, baseline.voiceCategoryId]) !==
    JSON.stringify([policy.voiceRules, policy.voiceChannels, policy.voiceCategoryId]);
  return <div className="access-editor">
    {!channels && !detail && <>
      <div className="role-toolbar">
        <input type="search" aria-label={t('Search roles')} placeholder={t('Search roles')} value={search} onChange={event => setSearch(event.target.value)} />
        <button className="primary-button" aria-expanded={creating} onClick={() => setCreating(!creating)}>{t('Create role')}</button>
      </div>
      {creating && <form className="access-role-create" onSubmit={event => {
      event.preventDefault();
      const form = event.currentTarget;
      const name = String(new FormData(form).get('name') ?? '').trim();
      if (!name || policy.roles.length >= 20 || save.isPending) return;
      add('roles', name);
      form.reset();
    }}>
      <label htmlFor="new-roles">{t('New role')}</label>
      <div className="access-add"><input id="new-roles" name="name" required maxLength={80} disabled={save.isPending} /><button className="secondary-button" disabled={save.isPending || policy.roles.length >= 20}>{t('Add role')}</button></div>
    </form>}
      <div className="role-list">
        {sorted.map(item => <button key={item.id} onClick={() => { setRole(item.id); setDetail(true); setAssign(false); }}>
          <span><span>{roleName(item)}</span><small>{item.id === community ? t('Base role') : t('Assigned members: {value}', {
            value: active.filter(member => policy.members.some(entry => entry.userId === member.userId && entry.roleIds.includes(item.id))).length,
          })}</small></span><span aria-hidden="true">›</span>
        </button>)}
        {!sorted.length && <p>{t('No matching roles.')}</p>}
      </div>
    </>}
    {!channels && detail && <>
      <button ref={roleBack} className="about-link" onClick={() => setDetail(false)}>‹ {t('Roles')}</button>
      <strong>{roleName(selectedRole)}</strong>
      <div className="role-tabs">
        <button aria-pressed={!assign} onClick={() => setAssign(false)}>{t('Permissions')}</button>
        {role !== community && <button aria-pressed={assign} onClick={() => setAssign(true)}>{t('Members')}</button>}
      </div>
      {assign ? <fieldset disabled={save.isPending}><legend>{t('Member roles')}</legend>
        {active.map(member => <label className="access-checkbox" key={member.userId}>
          <input type="checkbox" aria-label={t('{value1} for {value2}', { value1: selectedRole.name, value2: member.displayName })}
            checked={policy.members.find(entry => entry.userId === member.userId)?.roleIds.includes(role) ?? false}
            onChange={event => toggleMember(member.userId, event.target.checked)} />{member.displayName}
        </label>)}
        {!active.length && <p>{t('No other active members.')}</p>}
      </fieldset> : <fieldset className="access-role-permissions" disabled={save.isPending}><legend>{t('Roles and base permissions')}</legend>
      <label>{t("Role rank")}<input aria-label={t("Role rank")} type="number" min={role === community ? 0 : 1} max={1000} value={selectedRole.rank} disabled={role === community} onChange={e => setPolicy(p => ({ ...p, roles: p.roles.map(r => r.id === role ? { ...r, rank: Number(e.target.value) } : r) }))} /></label>
      {permissions.map(p => <label className="access-checkbox" key={p.bit}><input type="checkbox" checked={(Number(selectedRole.grants) & p.bit) !== 0} onChange={e => setPolicy(current => ({ ...current, roles: current.roles.map(r => r.id === role ? { ...r, grants: e.target.checked ? Number(r.grants) | p.bit : Number(r.grants) & ~p.bit } : r) }))} />{t("Grant ")}{t(p.name)}</label>)}
      </fieldset>}
    </>}
    {channels && <>
      <details><summary>{t('Create channel or category')}</summary>
    <div className="access-create-resources">{(['categories', 'channels'] as const).map(type => <form key={type} onSubmit={e => { e.preventDefault(); const form = e.currentTarget; add(type, String(new FormData(form).get('name'))); form.reset(); }}>
      <label htmlFor={`new-${type}`}>{t(type === 'categories' ? 'New category' : 'New text channel')}</label><div className="access-add"><input id={`new-${type}`} name="name" required maxLength={80} disabled={save.isPending} /><button className="secondary-button" disabled={save.isPending || policy[type].length >= (type === 'channels' ? 50 : 20)}>{t(type === 'categories' ? 'Add category' : 'Add channel')}</button></div>
    </form>)}<form onSubmit={e => { e.preventDefault(); add('channels', String(new FormData(e.currentTarget).get('name')), 'Forum'); e.currentTarget.reset(); }}><label htmlFor="new-forum">{t('New forum')}</label><div className="access-add"><input id="new-forum" name="name" required maxLength={80} disabled={save.isPending} /><button className="secondary-button" disabled={save.isPending || policy.channels.length >= 50}>{t('Add forum')}</button></div></form><form onSubmit={e => { e.preventDefault(); add('voiceChannels', String(new FormData(e.currentTarget).get('name'))); e.currentTarget.reset(); }}><label htmlFor="new-voice-channel">{t('New voice channel')}</label><div className="access-add"><input id="new-voice-channel" name="name" required maxLength={80} disabled={save.isPending} /><button className="secondary-button" disabled={save.isPending || (policy.voiceChannels?.length ?? 0) >= 50}>{t('Add voice channel')}</button></div></form></div>
      </details>
      <fieldset className="access-resource-rules" disabled={save.isPending}><legend>{t('Channels and categories')}</legend>
        <label>{t('Resource type')}<select aria-label={t('Resource type')} value={kind} onChange={event => {
          const next = event.target.value as typeof kind;
          setKind(next);
          const items = next === 'voiceRules' ? policy.voiceChannels : next === 'channelRules' ? policy.channels : policy.categories;
          setResource(items?.[0]?.id ?? '');
        }}>
          <option value="channelRules">{t('Channel')}</option><option value="categoryRules">{t('Category')}</option><option value="voiceRules">{t('Voice')}</option>
        </select></label>
        <label>{t('Resource')}<select aria-label={t('Resource')} value={resource} onChange={event => setResource(event.target.value)}>
          {kind === 'categoryRules' ? policy.categories.map(item => <option key={item.id} value={item.id}>{item.name}</option>) :
            [...policy.categories, { id: '', name: t('No category') }].map(category => {
              const items = (kind === 'voiceRules' ? policy.voiceChannels ?? [] : policy.channels).filter(item => (item.categoryId ?? '') === category.id);
              return items.length > 0 && <optgroup key={category.id} label={category.name}>{items.map(item =>
                <option key={item.id} value={item.id}>{'kind' in item && item.kind === 'Forum' ? t('Forum') + ': ' : ''}{item.id === community ? t(item.name) : item.name}</option>)}</optgroup>;
            })}
        </select></label>
        {kind !== 'categoryRules' && resource && <label>{t('Category')}<select aria-label={t('Category')} value={(kind === 'voiceRules' ? policy.voiceChannels : policy.channels)?.find(item => item.id === resource)?.categoryId ?? ''}
          onChange={event => {
            const categoryId = event.target.value || null;
            if (kind === 'voiceRules') setPolicy(current => ({ ...current,
              voiceCategoryId: resource === community ? categoryId : current.voiceCategoryId ?? null,
              voiceChannels: (current.voiceChannels ?? []).map(item => item.id === resource ? { ...item, categoryId } : item),
            }));
            else setPolicy(current => ({ ...current, channels: current.channels.map(item => item.id === resource ? { ...item, categoryId } : item) }));
          }}><option value="">{t('No category')}</option>{policy.categories.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
        <label>{t('Selected role')}<select aria-label={t('Selected role')} value={role} onChange={event => setRole(event.target.value)}>
          {policy.roles.map(item => <option key={item.id} value={item.id}>{roleName(item)}</option>)}
        </select></label>
      {resources.length === 0 ? <p>{t("No categories yet.")}</p> : permissions.filter(p => (p.bit & (kind === 'channelRules' ? 39 : kind === 'voiceRules' ? 63521 : 63527)) !== 0).map(p => <label key={p.bit}>{t(p.name)} {t(" rule")}<select aria-label={t("{value} rule", { value: t(p.name) })} value={(Number(rule?.deny ?? 0) & p.bit) !== 0 ? 'Deny' : (Number(rule?.allow ?? 0) & p.bit) !== 0 ? 'Allow' : 'Inherit'} onChange={e => updateRule(p.bit, e.target.value)}><option value="Inherit">{t("Inherit")}</option><option value="Allow">{t("Allow")}</option><option value="Deny">{t("Deny")}</option></select></label>)}
    </fieldset>
    </>}
    <details className="access-help"><summary>{t('How permissions work')}</summary><p className="field-hint">{t("Everyone applies to all members. All role grants and resource allows combine, then every explicit Deny wins. The owner keeps management access. Voice access changes may reconnect everyone after confirmation.")}</p>
    <p className="field-hint">{t("Managers need ManageRoles and ManageChannels here. They can change lower-ranked roles and members, and grant only permissions they hold. Management permissions do not grant private message access.")}</p>
    <p className="field-hint">{t("For a private channel, remove ViewChannel from everyone, allow everyone on public channels, then allow an assigned role on the private channel. Denying everyone also denies assigned roles.")}</p></details>
    {save.isError && <p role="alert">{t(save.error.message)} {t(' Reload discards unsaved edits.')}</p>}
    {stale && <p role="alert">{t('Permissions changed elsewhere. Reload before editing.')}</p>}
    {(dirty || stale || save.isPending) && <div className="access-actions">
      {dirty && <span role="status">{t('Unsaved access changes')}</span>}
      <ConfirmAction label={t('Reload access')} title={t('Discard unsaved access changes?')} description={t('Reloading replaces your draft with the latest saved permissions.')} disabled={save.isPending} confirmLabel={t('Discard and reload')} onConfirm={() => void reload()} />
      {voiceChanged ? <ConfirmAction danger={false} label={t('Save access')} title={t('Apply voice changes?')} description={t('Voice changes may interrupt active calls.')} disabled={save.isPending || stale} onConfirm={() => save.mutate()} /> :
        <button className="primary-button" onClick={() => save.mutate()} disabled={save.isPending || stale}>{t(save.isPending ? 'Saving access…' : 'Save access')}</button>}
    </div>}
  </div>;
}

export function AccessPanel(props: Props) {
  const { t } = useI18n();
  const { community, user } = props;
  const [revision, setRevision] = useState(0);
  const policy = useQuery({ queryKey: [...communityKeys(user, community), 'access'], queryFn: ({ signal }) => getAccess(community, signal) });
  const members = useQuery({ queryKey: [...communityKeys(user, community), 'members'], queryFn: ({ signal }) => listMembers(community, signal) });
  const reload = async () => {
    const results = await Promise.all([policy.refetch(), members.refetch()]);
    if (results.every(result => !result.isError)) setRevision(value => value + 1);
  };
  const denied = [policy.error, members.error].some(error => error instanceof ApiError && [401, 403, 404].includes(error.status));
  return <section className="access-panel">
    {(policy.isPending || members.isPending) && <p role="status">{t('Loading text access…')}</p>}
    {(policy.isError || members.isError) && <p role="alert">{t(policy.error?.message ?? members.error?.message)}<button className="secondary-button" onClick={reload}>{t('Retry access')}</button></p>}
    {!denied && policy.data && members.data && <PolicyEditor key={revision} {...props} initial={policy.data} members={members.data} reload={reload} />}
  </section>;
}
