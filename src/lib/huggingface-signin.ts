// Public OAuth client for Genomewalk's GitHub Pages site and loopback previews.
const CLIENT_ID = import.meta.env.VITE_HF_CLIENT_ID || '5a84feb8-ae0c-45f0-ae54-037a82b71ddd';

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

export async function signInForDownload(signal: AbortSignal): Promise<string> {
  // Open during the original click. Hugging Face uses opener isolation, so the
  // callback sends the one-time code over a same-origin channel instead.
  const popup = window.open('about:blank', '_blank', 'popup,width=650,height=760');
  if (!popup) throw new Error('Allow the Hugging Face sign-in window, then try again.');
  popup.opener = null;
  const state = crypto.randomUUID();
  const channel = new BroadcastChannel('genomewalk-hf-' + state);
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const redirect = new URL(import.meta.env.BASE_URL + 'hf-callback.html', location.origin).href;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(5 * 60_000)]);
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    deadline.throwIfAborted();
    const params = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: redirect,
      response_type: 'code',
      scope: 'gated-repos',
      code_challenge: base64url(new Uint8Array(digest)),
      code_challenge_method: 'S256',
      state,
    });
    const code = await new Promise<string>((resolve, reject) => {
      deadline.addEventListener('abort', () => reject(deadline.reason), { once: true });
      channel.onmessage = ({ data }) => {
        if (data?.state !== state) return;
        if (typeof data.code === 'string' && data.code && !data.error) resolve(data.code);
        else reject(new Error('Hugging Face sign-in was declined. You can try again.'));
      };
      popup.location.replace('https://huggingface.co/oauth/authorize?' + params);
    });
    const response = await fetch('https://huggingface.co/oauth/token', {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: deadline,
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: CLIENT_ID,
        redirect_uri: redirect,
        code_verifier: verifier,
        code,
      }),
    });
    if (!response.ok) throw new Error('Hugging Face could not complete sign-in. Please try again.');
    const token = await response.json();
    if (typeof token.access_token !== 'string' || !token.access_token)
      throw new Error('Hugging Face returned no download authorization.');
    return token.access_token;
  } finally {
    channel.close();
    popup.close();
  }
}
