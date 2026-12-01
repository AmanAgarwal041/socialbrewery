// Runs only on the Socialbrewery dashboard (the server address in the extension's Settings; the service
// worker registers it for that one origin). It lets a click on the dashboard's Videos page hand a library
// video to the side panel. It carries a video id and its names, nothing else, and it cannot post:
// the side panel still asks before every publish.
(() => {
  if (globalThis.__socialbreweryBridge) return
  globalThis.__socialbreweryBridge = true
  // Tells the dashboard the extension is here, so it can offer "Post with the extension".
  document.documentElement.dataset.socialbreweryExtension = chrome.runtime.getManifest().version

  const reply = (detail) => document.dispatchEvent(new CustomEvent('socialbrewery:post-video-result', { detail: JSON.stringify(detail) }))

  document.addEventListener('socialbrewery:post-video', (event) => {
    let ask = null
    try {
      ask = JSON.parse(String(event.detail || ''))
    } catch {
      ask = null
    }
    if (!ask || typeof ask.mediaId !== 'string') return reply({ ok: false, error: 'That video could not be read.' })
    // Sent inside the click, so Chrome lets the service worker open the side panel.
    chrome.runtime
      .sendMessage({ type: 'post-video', mediaId: ask.mediaId, name: String(ask.name || '').slice(0, 200), title: String(ask.title || '').slice(0, 120) })
      .then((result) => reply(result || { ok: false, error: 'The extension did not answer.' }))
      .catch(() => reply({ ok: false, error: 'The extension was updated. Reload this page and try again.' }))
  })
})()
