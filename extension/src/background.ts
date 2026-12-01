// Clicking the toolbar icon opens the side panel, where everything happens.
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {})
  void syncBridge()
})
chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {})
  void syncBridge()
})

// ---------- hand-off from the dashboard: "Post with the extension" on the Videos page ----------
// public/bridge.js is a content script registered for the dashboard's origin only (the server address
// in Settings). It relays one message, { type: 'post-video', mediaId, name, title }. The side panel is
// opened and the video is noted for it; the panel downloads it from the library and shows the
// Post a video form. Nothing is posted from here.

const BRIDGE_ID = 'socialbrewery-bridge'
const HANDOFF_KEY = 'postVideoHandoff'

async function serverOrigin() {
  const { settings } = await chrome.storage.local.get('settings')
  const url = (settings as { serverUrl?: string } | undefined)?.serverUrl || 'https://socialbrewery.agarwal-aman041.workers.dev'
  try {
    const parsed = new URL(url)
    return /^https?:$/.test(parsed.protocol) ? parsed.origin : ''
  } catch {
    return ''
  }
}

// One at a time: two runs side by side would both try to register the same script.
let bridgeQueue: Promise<void> = Promise.resolve()
function syncBridge() {
  bridgeQueue = bridgeQueue.then(registerBridge)
  return bridgeQueue
}

async function registerBridge() {
  try {
    const origin = await serverOrigin()
    const matches = origin ? [`${origin}/*`] : []
    const [current] = await chrome.scripting.getRegisteredContentScripts({ ids: [BRIDGE_ID] })
    if (current && current.matches?.join() === matches.join()) return
    if (current) await chrome.scripting.unregisterContentScripts({ ids: [BRIDGE_ID] })
    if (!matches.length) return
    await chrome.scripting.registerContentScripts([{ id: BRIDGE_ID, matches, js: ['bridge.js'], runAt: 'document_start' }])
    // Dashboard tabs that are already open get it now, without a reload.
    for (const tab of await chrome.tabs.query({ url: matches })) {
      if (tab.id) chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['bridge.js'] }).catch(() => {})
    }
  } catch {
    // Without the bridge the dashboard just does not offer the hand-off.
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) void syncBridge()
})

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== 'post-video' || !sender.tab?.id) return
  // Opened first and without waiting, while the click still counts as the user's action.
  const opened = chrome.sidePanel.open({ tabId: sender.tab.id }).then(() => true, () => false)
  ;(async () => {
    const origin = await serverOrigin()
    if (!origin || sender.origin !== origin) return sendResponse({ ok: false, error: 'This page is not the Socialbrewery address set in the extension.' })
    const mediaId = String(message.mediaId || '')
    if (!/^[0-9a-f-]{36}$/i.test(mediaId)) return sendResponse({ ok: false, error: 'That video could not be read.' })
    await chrome.storage.session.set({
      [HANDOFF_KEY]: { mediaId, name: String(message.name || '').slice(0, 200), title: String(message.title || '').slice(0, 120), at: Date.now() },
    })
    sendResponse((await opened) ? { ok: true } : { ok: true, closed: true })
  })().catch(() => sendResponse({ ok: false, error: 'The extension could not take the video.' }))
  return true
})
