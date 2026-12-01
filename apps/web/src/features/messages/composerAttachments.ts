import { useState } from 'react';
import type { ClipboardEvent } from 'react';

const maxAttachmentBytes = 5 * 1024 * 1024;
const imageExtensions = new Map([['image/png', '.png'], ['image/jpeg', '.jpg'], ['image/gif', '.gif']]);
const imageName = /\.(png|jpe?g|gif)$/i;

export function validComposerFile(file: File | null) {
  return !file || (file.size > 0 && file.size <= maxAttachmentBytes && /\.(txt|png|jpe?g|gif|pdf)$/i.test(file.name));
}

function clipboardImage(data: DataTransfer) {
  const fromFiles = Array.from(data.files).find(file => file.type.startsWith('image/') || (!file.type && imageName.test(file.name)));
  if (fromFiles) return fromFiles;
  return Array.from(data.items).find(item => item.kind === 'file' && item.type.startsWith('image/'))?.getAsFile() ?? null;
}

export function useComposerImagePaste(busy: boolean, select: (file: File) => void) {
  const [pasted, setPasted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reset = () => { setPasted(false); setError(null); };
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const image = clipboardImage(event.clipboardData);
    if (!image) return;
    event.preventDefault();
    if (busy) return;
    const extension = imageExtensions.get(image.type) ?? (!image.type ? imageName.exec(image.name)?.[0] : undefined);
    if (!extension || image.size === 0 || image.size > maxAttachmentBytes) {
      setError('Paste a PNG, JPEG or GIF image up to 5 MiB.');
      return;
    }
    const name = image.name.toLowerCase();
    const hasExtension = name.endsWith(extension.toLowerCase()) || (extension === '.jpg' && name.endsWith('.jpeg'));
    select(hasExtension ? image : new File([image], `clipboard-image${extension}`, { type: image.type }));
    setPasted(true); setError(null);
  };
  return { pasted, error, onPaste, reset };
}
