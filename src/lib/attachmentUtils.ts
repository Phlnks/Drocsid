export function isImageAttachment(attachment: any): boolean {
  if (!attachment || !attachment.url) return false;
  const type = String(attachment.type || '').toLowerCase();
  if (type === 'image' || type.startsWith('image/')) return true;
  if (type === 'poll' || type === 'voice' || type === 'audio' || type === 'video') {
    return false;
  }
  const url = String(attachment.url || '');
  const name = String(attachment.name || '');
  return (
    /\.(png|jpg|jpeg|gif|webp|bmp|heic|tiff|svg)(\?.*)?$/i.test(url) ||
    /\.(png|jpg|jpeg|gif|webp|bmp|heic|tiff|svg)$/i.test(name)
  );
}
