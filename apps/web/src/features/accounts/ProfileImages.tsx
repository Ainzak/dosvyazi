import { sessionKey, type UserProfile } from '../../api/accounts';
import type { QueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, ImagePlus, UserRound } from 'lucide-react';
import { callApi, mutateApi, uploadMedia } from '../../api/http';
import { useI18n } from '../../i18n/LocaleContext';
import './profileImages.css';

type Kind = 'avatar' | 'cover';
const key = (client: QueryClient, id: string, kind: Kind) => ['private', client.getQueryData<UserProfile>(sessionKey)?.id, 'profile-image', id, kind];
const url = (id: string, kind: Kind) => '/api/v1/profiles/' + id + '/images/' + kind;

function useImage(id: string, kind: Kind, enabled = true) {
  const client = useQueryClient();
  return useQuery({
    queryKey: key(client, id, kind),
    enabled: enabled && /^[0-9a-f-]{36}$/i.test(id),
    staleTime: 60000,
    queryFn: async ({ signal }) => {
      const response = await callApi(url(id, kind), { signal });
      if (response.status === 204) return null;
      if (!response.ok) throw new Error('Cannot load profile image.');
      return response.blob();
    }
  });
}

function Picture({ blob }: { blob: Blob }) {
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const src = URL.createObjectURL(blob);
    if (ref.current) ref.current.src = src;
    return () => URL.revokeObjectURL(src);
  }, [blob]);
  return <img ref={ref} alt="" className="profile-picture" />;
}

export function Avatar({ id, children }: { id: string; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(item => item.isIntersecting)) { setVisible(true); observer.disconnect(); }
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const image = useImage(id, 'avatar', visible);
  return <span className="profile-avatar-inner" ref={ref}>{image.data ? <Picture blob={image.data} /> : children}</span>;
}

export function ProfileImages({ id, mine }: { id: string; mine: boolean }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const avatar = useImage(id, 'avatar');
  const cover = useImage(id, 'cover');
  const [editing, setEditing] = useState<Kind | null>(null);
  const [confirm, setConfirm] = useState<Kind | null>(null);
  const remove = useMutation({
    mutationFn: (kind: Kind) => mutateApi(url('me', kind), 'DELETE'),
    onSuccess: (_, kind) => { client.setQueryData(key(client, id, kind), null); setConfirm(null); }
  });
  return <div className="profile-images">
    <div className="profile-cover">{cover.data && <Picture blob={cover.data} />}</div>
    <div className="profile-portrait">{avatar.data ? <Picture blob={avatar.data} /> : <UserRound size={36} />}</div>
    {(cover.isError || avatar.isError) && <button type="button" className="secondary-button" onClick={() => {
      void cover.refetch(); void avatar.refetch();
    }}>{t('Reload images')}</button>}
    {mine && <div className="picture-actions">
      {(['avatar', 'cover'] as const).map(kind => <div key={kind}>
        <button type="button" className="secondary-button" disabled={remove.isPending}
          onClick={() => { setEditing(kind); setConfirm(null); }}>
          {kind === 'avatar' ? <Camera size={17} /> : <ImagePlus size={17} />}
          {t(kind === 'avatar' ? 'Change avatar' : 'Change cover')}
        </button>
        {(kind === 'avatar' ? avatar.data : cover.data) && <button type="button" className="picture-remove"
          onClick={() => setConfirm(kind)}>{t(kind === 'avatar' ? 'Remove avatar' : 'Remove cover')}</button>}
      </div>)}
    </div>}
    {confirm && <div className="picture-actions">
      <strong>{t(confirm === 'avatar' ? 'Remove avatar?' : 'Remove cover?')}</strong>
      <button className="secondary-button" disabled={remove.isPending} onClick={() => remove.mutate(confirm)}>{t('Delete')}</button>
      <button className="secondary-button" disabled={remove.isPending} onClick={() => setConfirm(null)}>{t('Cancel')}</button>
    </div>}
    {remove.error && <p role="alert">{t(remove.error.message)}</p>}
    {editing && <CropImage kind={editing} id={id} close={() => setEditing(null)} />}
  </div>;
}

function CropImage({ kind, id, close }: { kind: Kind; id: string; close: () => void }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [x, setX] = useState(50);
  const [y, setY] = useState(50);
  const [zoom, setZoom] = useState(100);
  const avatar = kind === 'avatar';
  const [width, height] = avatar ? [160, 160] as const : [720, 240] as const;
  const load = useMutation({ mutationFn: async (file: File) => {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024)
      throw new Error('Choose a PNG, JPEG or WebP up to 10 MiB.');
    const image = await createImageBitmap(file);
    if (image.width * image.height > 32000000) { image.close(); throw new Error('Choose an image up to 32 megapixels.'); }
    return image;
  } });
  const image = load.data;
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => () => image?.close(), [image]);
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx || !image) return;
    const scale = Math.max(width / image.width, height / image.height) * zoom / 100;
    ctx.clearRect(0, 0, width, height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, (width - image.width * scale) * x / 100, (height - image.height * scale) * y / 100,
      image.width * scale, image.height * scale);
  }, [image, width, height, x, y, zoom]);
  const save = useMutation({ mutationFn: async () => {
    const ctx = canvas.current!.getContext('2d')!;
    const form = new FormData();
    form.set('pixels', new Blob([ctx.getImageData(0, 0, width, height).data]), 'pixels.rgba');
    await uploadMedia(url('me', kind), 'PUT', form);
  }, onSuccess: async () => { await client.invalidateQueries({ queryKey: key(client, id, kind) }); close(); } });
  const title = t(avatar ? 'Change avatar' : 'Change cover');
  return <dialog className="picture-editor" aria-label={title} ref={dialog} onClose={close}
    onCancel={event => { if (save.isPending) event.preventDefault(); }}>
    <h2>{title}</h2>
    <p>{t('Choose a PNG, JPEG or WebP up to 10 MiB.')}</p>
    <input type="file" aria-label={t('Image file')} accept="image/png,image/jpeg,image/webp" disabled={save.isPending || load.isPending}
      onChange={event => {
        const file = event.target.files?.[0]; if (!file) return;
        setX(50); setY(50); setZoom(100); load.mutate(file);
      }} />
    {load.isPending && <p role="status">{t('Loading…')}</p>}
    {load.error && <p role="alert">{t(load.error instanceof DOMException ? 'Cannot read this image.' : load.error.message)}</p>}
    {image && <fieldset disabled={save.isPending}>
      <canvas className={avatar ? 'crop-round' : ''} width={width} height={height} ref={canvas} />
      <label>{t('Zoom')} · {zoom}%<input type="range" min="100" max="300" value={zoom} onChange={e => setZoom(Number(e.target.value))} /></label>
      <label>{t('Horizontal position')}<input type="range" value={x} onChange={e => setX(Number(e.target.value))} /></label>
      <label>{t('Vertical position')}<input type="range" value={y} onChange={e => setY(Number(e.target.value))} /></label>
    </fieldset>}
    {save.error && <p role="alert">{t(save.error.message)}</p>}
    <div className="picture-actions">
      <button type="button" className="secondary-button" disabled={save.isPending} onClick={close}>{t('Cancel')}</button>
      <button type="button" className="primary-button" disabled={!image || save.isPending} onClick={() => save.mutate()}>{t(save.isPending ? 'Saving…' : 'Save image')}</button>
    </div>
  </dialog>;
}
