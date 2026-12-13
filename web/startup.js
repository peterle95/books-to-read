// Callback documents must never initialize storage, editors or automatic sync.
if (window.readingPasswordSetup === false) {
  for (const source of document.querySelectorAll('script[type="application/x-reading-app"]')) {
    const script = document.createElement('script');
    script.src = source.src;
    script.async = false;
    document.body.append(script);
  }
}
