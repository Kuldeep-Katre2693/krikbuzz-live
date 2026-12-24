const originalFetch = globalThis.fetch;
globalThis.fetch = async (source, init) => {
  if (source === 'https://fcm.googleapis.com/fcm/send/krikbuzz-integration-fixture'
    || source === 'https://fcm.googleapis.com/fcm/send/krikbuzz-browser-fixture') {
    // The CI subscription is synthetic. Verify the production transport reaches
    // the encrypted request and return locally without contacting the provider.
    const headers = new Headers(init?.headers);
    if (init?.method !== 'POST' || headers.get('Content-Encoding') !== 'aes128gcm' || !headers.has('Authorization')) {
      throw new Error('Invalid fixture push request');
    }
    console.info('Wicket push transport fixture accepted one encrypted request.');
    return new Response(null, { status: 201 });
  }
  return originalFetch(source, init);
};
