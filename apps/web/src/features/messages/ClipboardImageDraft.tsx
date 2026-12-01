import { useEffect, useState } from 'react';
import { useI18n } from '../../i18n/LocaleContext';
import { previewType } from './rasterPreview';

export function ClipboardImageDraft({ file, busy, remove }: { file: File; busy: boolean; remove: () => void }) {
  const { t } = useI18n();
  const [preview, setPreview] = useState<{ file: File; url: string | null }>();
  useEffect(() => {
    let active = true;
    let url: string | undefined;
    void file.arrayBuffer().then(bytes => {
      if (!active) return;
      const type = previewType(new Uint8Array(bytes));
      url = URL.createObjectURL(new Blob([file], { type }));
      setPreview({ file, url });
    }).catch(() => { if (active) setPreview({ file, url: null }); });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [file]);

  const url = preview?.file === file ? preview.url : undefined;
  return <div className="clipboard-image-draft">
    {url && <img src={url} alt={t('Pasted image preview')} onError={() => setPreview({ file, url: null })} />}
    {url === null && <p className="field-hint">{t('Image preview unavailable.')}</p>}
    <button type="button" className="secondary-button" disabled={busy} onClick={remove}>{t('Remove selected file')}</button>
  </div>;
}
