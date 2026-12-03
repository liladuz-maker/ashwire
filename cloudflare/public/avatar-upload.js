document.addEventListener('submit', async (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || !form.matches('[data-avatar-upload]')) return;
  event.preventDefault();
  const input = form.querySelector('input[type="file"]');
  const status = form.querySelector('[data-upload-status]');
  const button = form.querySelector('button[type="submit"]');
  const file = input?.files?.[0];
  if (!file || !input || !status || !button) return;
  button.disabled = true;
  status.textContent = 'Preparing your image…';
  try {
    const image = await createImageBitmap(file);
    try {
      const canvas = document.createElement('canvas');
      const side = Math.min(image.width, image.height);
      const x = Math.floor((image.width - side) / 2);
      const y = Math.floor((image.height - side) / 2);
      let prepared = null;
      for (const size of [512, 384, 256, 192, 128]) {
        canvas.width = size;
        canvas.height = size;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('This browser could not prepare the image.');
        context.fillStyle = '#0e1721';
        context.fillRect(0, 0, size, size);
        context.drawImage(image, x, y, side, side, 0, 0, size, size);
        for (const quality of [0.85, 0.7, 0.55]) {
          const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
          if (blob && blob.size <= 240_000) { prepared = blob; break; }
        }
        if (prepared) break;
      }
      if (!prepared) throw new Error('The image could not be compressed enough. Try a different image.');
      const files = new DataTransfer();
      files.items.add(new File([prepared], 'ashwire-avatar.jpg', { type: 'image/jpeg' }));
      input.files = files.files;
      status.textContent = 'Image ready. Uploading…';
      form.submit();
    } finally { image.close(); }
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : 'Could not read this image.';
    button.disabled = false;
  }
});

document.addEventListener('click', async (event) => {
  const button = event.target.closest?.('[data-copy]');
  if (!button) return;
  try {
    await navigator.clipboard.writeText(button.dataset.copy);
    button.textContent = 'Copied';
    window.setTimeout(() => { button.textContent = 'Copy'; }, 1800);
  } catch { button.textContent = 'Select the URL to copy'; }
});

document.addEventListener('click', async (event) => {
  const button = event.target.closest?.('[data-check-connection]');
  if (!button) return;
  const result = button.parentElement.querySelector('[data-check-result]');
  if (!result) return;
  button.disabled = true;
  result.textContent = 'Checking Ashwire…';
  try {
    const [health, metadata] = await Promise.all([
      fetch('/health', { cache: 'no-store' }),
      fetch('/.well-known/oauth-authorization-server', { cache: 'no-store' }),
    ]);
    const info = metadata.ok ? await metadata.json() : null;
    if (!health.ok || !info?.authorization_endpoint || !info?.token_endpoint || !info?.registration_endpoint) {
      throw new Error('Ashwire or its OAuth metadata is unavailable. Try again shortly.');
    }
    result.textContent = '✓ Ashwire and OAuth discovery are online. Your AI app still needs its own sign-in.';
  } catch (error) {
    result.textContent = error instanceof Error ? error.message : 'Could not reach Ashwire.';
  } finally { button.disabled = false; }
});
