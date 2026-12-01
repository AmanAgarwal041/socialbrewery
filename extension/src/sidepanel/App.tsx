import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUp, Check, CircleStop, Clapperboard, Download, ExternalLink, History, KeyRound, Loader2, Mic, Paperclip, Play, Plus, Search, Settings as SettingsIcon, ShieldCheck, Trash2, Users, Video, X } from 'lucide-react'
import { AgentSession } from '@/agent/run'
import { CLAUDE_MODELS } from '@/agent/providers'
import type { ApprovalRequest } from '@/agent/tools'
import { syncLeads, syncRuns } from '@/sync'
import { Markdown } from './markdown'
import { cloneXaiVoice, OPENAI_VOICES, pickVoice, speakLines, SUPERTONIC_VOICES, VOICE_PROVIDERS, XAI_VOICES } from '@/agent/voice'
import { addFile, deleteRun, LEAD_STATUSES, listFiles, listLeads, listRuns, loadSettings, missingKey, PROVIDERS, providerInfo, removeFile, removeLeads, saveRun, saveSettings, updateLead, type Lead, type LeadStatus, type MediaFile, type Run, type Settings, type Step } from '@/storage'
import { useAccount } from './account'
import { PostVideoView, videoPrompt, type Handoff } from './post-video'
import { Button, cn, Field, inputClass } from './ui'

type View = 'chat' | 'video' | 'history' | 'leads' | 'settings'
type Pending = ApprovalRequest & { resolve: (ok: boolean) => void }

// ---------- approval ----------

function ApprovalCard({ pending }: { pending: Pending }) {
  return (
    <div className="space-y-2 rounded-xl border-2 border-p1 bg-card p-3 shadow-sm">
      <p className="flex items-center gap-1.5 font-medium">
        <ShieldCheck className="size-4" /> Ready to publish on {pending.site || 'this site'}
      </p>
      <p className="text-muted-foreground">
        The agent wants to {pending.action === 'click' ? 'click' : pending.action} <span className="font-medium text-foreground">“{pending.target}”</span>. Check the tab, or the screenshot below, before you approve.
      </p>
      {pending.screenshot && <img src={`data:image/jpeg;base64,${pending.screenshot}`} alt="What the page looks like now" className="max-h-56 w-full rounded-lg border border-border object-contain object-top" />}
      <div className="flex gap-2">
        <Button onClick={() => pending.resolve(true)} className="flex-1">
          <Check /> Approve
        </Button>
        <Button variant="outline" onClick={() => pending.resolve(false)} className="flex-1">
          <X /> Don’t publish
        </Button>
      </div>
    </div>
  )
}

// ---------- steps ----------

function StepView({ step }: { step: Step }) {
  if (step.kind === 'user') return <div className="ml-8 rounded-xl bg-p1-soft px-3 py-2 whitespace-pre-wrap">{step.text}</div>
  if (step.kind === 'assistant') return <Markdown text={step.text} className="mr-4 rounded-xl border border-border bg-card px-3 py-2" />
  if (step.kind === 'approval')
    return (
      <p className={cn('text-xs', step.approved ? 'text-p4-ink' : 'text-danger')}>
        {step.approved ? '✓ Approved:' : '✕ Declined:'} {step.text}
      </p>
    )
  return <p className={cn('truncate text-xs', step.error ? 'text-danger' : 'text-muted-foreground')}>• {step.text}</p>
}

// ---------- settings ----------

const SAMPLE_LINE = 'Hi! This is the voice your videos will use. Sounds good?'

function VoiceSettings({ settings, set }: { settings: Settings; set: <K extends keyof Settings>(key: K, value: Settings[K]) => void }) {
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [sample, setSample] = useState<File | null>(null)
  const [cloneName, setCloneName] = useState('My voice')
  const [consent, setConsent] = useState(false)
  let using = ''
  try {
    using = pickVoice(settings).label
  } catch (err) {
    using = err instanceof Error ? err.message : String(err)
  }

  const test = async () => {
    setBusy(true)
    setStatus('')
    try {
      const { clips, voice, note } = await speakLines([SAMPLE_LINE], settings, settings.voiceSpeed || 1, new AbortController().signal, setStatus)
      const ctx = new AudioContext()
      const src = ctx.createBufferSource()
      src.buffer = clips[0]
      src.connect(ctx.destination)
      src.onended = () => ctx.close()
      src.start()
      setStatus(`Playing the ${voice.label}.${note ? ` ${note}` : ''}`)
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const clone = async () => {
    if (!sample || !consent) return
    setBusy(true)
    setStatus('Creating your voice with xAI…')
    try {
      const id = await cloneXaiVoice(settings.xaiKey, sample, cloneName.trim())
      set('xaiVoice', id)
      setStatus(`Created voice ${id}. Videos now use it whenever the xAI voice is picked.`)
      setSample(null)
      setConsent(false)
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const p = settings.voiceProvider
  const show = (id: string) => p === id || p === 'auto'
  return (
    <section className="space-y-3">
      <h2 className="flex items-center gap-1.5 font-semibold">
        <Mic className="size-4" /> Voiceover
      </h2>
      <p className="text-xs text-muted-foreground">Every motion video gets a voiceover. With no keys, a free open voice (Supertonic) runs on this computer: it downloads about 400 MB once.</p>
      <Field label="Voice" hint={`Videos use: ${using}`}>
        <select className={inputClass} value={p} onChange={(e) => set('voiceProvider', e.target.value as Settings['voiceProvider'])}>
          {VOICE_PROVIDERS.map((v) => (
            <option key={v.id} value={v.id}>
              {v.label}
            </option>
          ))}
        </select>
      </Field>
      <div className="grid grid-cols-2 gap-2">
        {show('supertonic') && (
          <Field label="Free voice">
            <select className={inputClass} value={settings.supertonicVoice} onChange={(e) => set('supertonicVoice', e.target.value)}>
              {SUPERTONIC_VOICES.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
          </Field>
        )}
        {show('openai') && (
          <Field label="OpenAI voice">
            <select className={inputClass} value={settings.openaiVoice} onChange={(e) => set('openaiVoice', e.target.value)}>
              {OPENAI_VOICES.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </Field>
        )}
        {show('xai') && (
          <Field label="xAI voice" hint="A built-in voice, or your clone's id.">
            <input className={inputClass} list="xai-voices" value={settings.xaiVoice} onChange={(e) => set('xaiVoice', e.target.value.trim())} />
            <datalist id="xai-voices">
              {XAI_VOICES.map((v) => (
                <option key={v} value={v} />
              ))}
            </datalist>
          </Field>
        )}
        <Field label="Speed">
          <input className={inputClass} type="number" min={0.7} max={1.5} step={0.05} value={settings.voiceSpeed} onChange={(e) => set('voiceSpeed', Number(e.target.value) || 1)} />
        </Field>
        <Field label="Language" hint="en, es, hi, de, fr…">
          <input className={inputClass} value={settings.voiceLanguage} onChange={(e) => set('voiceLanguage', e.target.value.trim().toLowerCase())} />
        </Field>
      </div>
      {show('openai') && (
        <Field label="How the OpenAI voice should sound">
          <textarea className={cn(inputClass, 'min-h-14')} value={settings.voiceStyle} onChange={(e) => set('voiceStyle', e.target.value)} />
        </Field>
      )}
      {show('elevenlabs') && (
        <div className="grid grid-cols-2 gap-2">
          <Field label="ElevenLabs API key">
            <input className={inputClass} type="password" autoComplete="off" value={settings.elevenlabsKey} onChange={(e) => set('elevenlabsKey', e.target.value.trim())} placeholder="sk_…" />
          </Field>
          <Field label="ElevenLabs voice id" hint="Your clone from elevenlabs.io → Voices.">
            <input className={inputClass} value={settings.elevenlabsVoiceId} onChange={(e) => set('elevenlabsVoiceId', e.target.value.trim())} />
          </Field>
        </div>
      )}
      {(p === 'xai' || p === 'auto') && settings.xaiKey && (
        <details className="rounded-lg border border-border bg-card p-2.5 text-xs">
          <summary className="cursor-pointer font-medium">Clone your voice with xAI</summary>
          <div className="mt-2 space-y-2">
            <p className="text-muted-foreground">Upload up to 120 seconds of clear speech. The sample goes to xAI with your xAI key, and the new voice id is saved here.</p>
            <input type="file" accept="audio/*" onChange={(e) => setSample(e.target.files?.[0] || null)} className="block w-full text-xs" />
            <input className={inputClass} value={cloneName} onChange={(e) => setCloneName(e.target.value)} placeholder="Voice name" />
            <label className="flex items-start gap-2">
              <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5" />
              <span>This is my own voice, or I have the speaker’s permission to clone it.</span>
            </label>
            <Button variant="outline" disabled={!sample || !consent || busy} onClick={clone}>
              <Mic /> Create voice
            </Button>
          </div>
        </details>
      )}
      <div className="flex items-center gap-2">
        <Button variant="outline" disabled={busy} onClick={test}>
          {busy ? <Loader2 className="animate-spin" /> : <Play />} Test the voice
        </Button>
        {status && <span className="min-w-0 text-[11px] text-muted-foreground">{status}</span>}
      </div>
    </section>
  )
}

function SettingsView({ settings, onChange }: { settings: Settings; onChange: (next: Settings) => void }) {
  const account = useAccount()
  const [files, setFiles] = useState<MediaFile[]>([])
  const refresh = useCallback(() => listFiles().then(setFiles), [])
  useEffect(() => {
    refresh()
  }, [refresh])
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => onChange({ ...settings, [key]: value })

  return (
    <div className="space-y-5 p-3">
      <section className="space-y-3">
        <h2 className="flex items-center gap-1.5 font-semibold">
          <KeyRound className="size-4" /> Your API keys
        </h2>
        <p className="text-xs text-muted-foreground">Kept only in this browser and sent only to Anthropic, xAI, OpenAI, or ElevenLabs. Signing in never uploads them.</p>
        <Field label="Anthropic API key (Claude)" hint="From console.anthropic.com → API keys.">
          <input className={inputClass} type="password" autoComplete="off" value={settings.anthropicKey} onChange={(e) => set('anthropicKey', e.target.value.trim())} placeholder="sk-ant-…" />
        </Field>
        <Field label="xAI API key (Grok)" hint="From console.x.ai. Video clips always use Grok Imagine, so this is needed for clips whichever assistant you chat with.">
          <input className={inputClass} type="password" autoComplete="off" value={settings.xaiKey} onChange={(e) => set('xaiKey', e.target.value.trim())} placeholder="xai-…" />
        </Field>
        <Field label="OpenAI API key" hint="From platform.openai.com → API keys.">
          <input className={inputClass} type="password" autoComplete="off" value={settings.openaiKey} onChange={(e) => set('openaiKey', e.target.value.trim())} placeholder="sk-…" />
        </Field>
      </section>

      <section className="space-y-3">
        <h2 className="font-semibold">Models</h2>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Claude model">
            <select className={inputClass} value={settings.claudeModel} onChange={(e) => set('claudeModel', e.target.value)}>
              {CLAUDE_MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Claude effort">
            <select className={inputClass} value={settings.claudeEffort} onChange={(e) => set('claudeEffort', e.target.value as Settings['claudeEffort'])}>
              {['low', 'medium', 'high', 'xhigh', 'max'].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </Field>
          <Field label="Grok model">
            <input className={inputClass} value={settings.grokModel} onChange={(e) => set('grokModel', e.target.value.trim())} />
          </Field>
          <Field label="Grok video model">
            <input className={inputClass} value={settings.grokVideoModel} onChange={(e) => set('grokVideoModel', e.target.value.trim())} />
          </Field>
          <Field label="OpenAI model">
            <input className={inputClass} value={settings.openaiModel} onChange={(e) => set('openaiModel', e.target.value.trim())} />
          </Field>
        </div>
      </section>

      <VoiceSettings settings={settings} set={set} />

      <section className="space-y-3">
        <h2 className="font-semibold">Saving your progress</h2>
        {!account.loaded ? (
          <p className="text-xs text-muted-foreground">Checking…</p>
        ) : account.signedIn ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card p-2.5">
            <span className="min-w-0 truncate text-xs">
              Saving to {account.orgName || 'your account'} as {account.email}
            </span>
            <Button variant="ghost" onClick={() => account.signOut()}>
              Sign out
            </Button>
          </div>
        ) : account.available ? (
          <div className="space-y-2 rounded-lg border border-border bg-card p-2.5 text-xs">
            <p className="text-muted-foreground">Everything works without an account. Sign in to Socialbrewery to keep your runs and posts on any device and in your team’s dashboard.</p>
            <Button onClick={account.signIn}>Sign in to save</Button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Couldn’t reach Socialbrewery at this address, so runs stay in this browser.</p>
        )}
        <Field label="Socialbrewery address">
          <input className={inputClass} value={settings.serverUrl} onChange={(e) => set('serverUrl', e.target.value.trim())} />
        </Field>
      </section>

      <section className="space-y-2">
        <h2 className="font-semibold">Files</h2>
        {!files.length && <p className="text-xs text-muted-foreground">Attach a video or image in the chat, or ask for a Grok clip.</p>}
        {files.map((f) => (
          <div key={f.id} className="flex items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs">
            <span className="min-w-0 flex-1 truncate">{f.name}</span>
            <span className="text-muted-foreground">{(f.size / 1024 / 1024).toFixed(1)} MB</span>
            <button aria-label={`Remove ${f.name}`} onClick={() => removeFile(f.id).then(refresh)}>
              <Trash2 className="size-3.5" />
            </button>
          </div>
        ))}
      </section>
    </div>
  )
}

// ---------- history ----------

function HistoryView({ onOpen, onChanged }: { onOpen: (run: Run) => void; onChanged: () => void }) {
  const [runs, setRuns] = useState<Run[]>([])
  const refresh = useCallback(() => listRuns().then(setRuns), [])
  useEffect(() => {
    refresh()
  }, [refresh])
  if (!runs.length) return <p className="p-4 text-center text-muted-foreground">No conversations yet.</p>
  return (
    <div className="space-y-2 p-3">
      {runs.map((run) => (
        <div key={run.id} className="flex items-start gap-2 rounded-xl border border-border bg-card p-2.5">
          <button className="min-w-0 flex-1 text-left" onClick={() => onOpen(run)}>
            <p className="truncate font-medium">{run.title || 'Untitled'}</p>
            <p className="text-xs text-muted-foreground">
              {run.source === 'dashboard' && <span className="mr-1 rounded bg-p1-soft px-1 py-px text-[10px] font-medium">Dashboard</span>}
              {new Date(run.updatedAt).toLocaleString()} · {providerInfo(run.provider).label}
              {run.posts.length ? ` · ${run.posts.length} posted` : ''}
            </p>
          </button>
          <button aria-label="Delete run" className="text-muted-foreground" onClick={() => deleteRun(run.id).then(refresh).then(onChanged)}>
            <Trash2 className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  )
}

// ---------- leads ----------

const FIT_STYLE: Record<Lead['fit'], string> = { high: 'bg-p4-soft text-p4-ink', medium: 'bg-p2-soft text-p2-ink', low: 'bg-muted text-muted-foreground' }

function csvCell(value: string) {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

function downloadCsv(leads: Lead[]) {
  const head = ['username', 'subreddit', 'fit', 'status', 'reason', 'post_title', 'post_url', 'notes']
  const rows = leads.map((l) => [l.username, l.subreddit, l.fit, l.status, l.reason, l.postTitle, l.postUrl, l.notes].map((v) => csvCell(String(v || ''))).join(','))
  const url = URL.createObjectURL(new Blob([[head.join(','), ...rows].join('\n')], { type: 'text/csv' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `reddit-leads-${new Date().toISOString().slice(0, 10)}.csv`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function LeadsView({ version, signedIn, onChanged, onAsk }: { version: number; signedIn: boolean; onChanged: () => void; onAsk: (text: string) => void }) {
  const [leads, setLeads] = useState<Lead[]>([])
  const [filter, setFilter] = useState<LeadStatus | 'open'>('open')
  const refresh = useCallback(() => listLeads().then(setLeads), [])
  useEffect(() => {
    refresh()
  }, [refresh, version])
  const shown = leads.filter((l) => (filter === 'open' ? l.status !== 'dismissed' : l.status === filter))

  async function setStatus(lead: Lead, status: LeadStatus) {
    await updateLead(lead.key, { status })
    await refresh()
    onChanged()
  }

  return (
    <div className="space-y-2 p-3">
      <div className="flex items-center gap-2">
        <select className={cn(inputClass, 'w-auto flex-1')} value={filter} onChange={(e) => setFilter(e.target.value as LeadStatus | 'open')} aria-label="Show">
          <option value="open">Open ({leads.filter((l) => l.status !== 'dismissed').length})</option>
          {LEAD_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s[0].toUpperCase() + s.slice(1)} ({leads.filter((l) => l.status === s).length})
            </option>
          ))}
        </select>
        <Button variant="outline" className="px-2" aria-label="Download as CSV" disabled={!shown.length} onClick={() => downloadCsv(shown)}>
          <Download />
        </Button>
      </div>
      {!leads.length && (
        <div className="space-y-2 rounded-xl border border-border bg-card p-4">
          <p className="font-medium">No leads yet.</p>
          <p className="text-xs text-muted-foreground">Ask the agent to look for people on Reddit who need what you make. It searches public posts in this browser, explains why each person fits, and saves the best ones here. It never messages anyone.</p>
          <Button variant="outline" onClick={() => onAsk('Find Reddit leads for my product: <what it does, who it is for>. Look in the past month.')}>
            <Search /> Start lead research
          </Button>
        </div>
      )}
      {shown.map((lead) => (
        <div key={lead.key} className="space-y-1.5 rounded-xl border border-border bg-card p-2.5">
          <div className="flex items-center gap-1.5">
            <a className="min-w-0 truncate font-medium underline-offset-2 hover:underline" href={`https://www.reddit.com/user/${lead.username}/`} target="_blank" rel="noreferrer">
              u/{lead.username}
            </a>
            {lead.subreddit && <span className="truncate text-xs text-muted-foreground">r/{lead.subreddit}</span>}
            <span className={cn('ml-auto shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium', FIT_STYLE[lead.fit])}>{lead.fit}</span>
          </div>
          {lead.reason && <p className="text-xs">{lead.reason}</p>}
          {lead.postTitle && <p className="truncate text-xs text-muted-foreground">“{lead.postTitle}”</p>}
          <div className="flex items-center gap-1.5">
            <select className={cn(inputClass, 'w-auto py-1 text-xs')} value={lead.status} onChange={(e) => void setStatus(lead, e.target.value as LeadStatus)} aria-label={`Status of u/${lead.username}`}>
              {LEAD_STATUSES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            <Button variant="ghost" className="px-2 text-xs" onClick={() => onAsk(`Look at u/${lead.username} and tell me whether they are a good lead and how I could help them in public.${lead.postUrl ? ` They came from ${lead.postUrl}` : ''}`)}>
              Research
            </Button>
            {lead.postUrl && (
              <a href={lead.postUrl} target="_blank" rel="noreferrer" aria-label="Open the post" className="ml-auto text-muted-foreground">
                <ExternalLink className="size-3.5" />
              </a>
            )}
            {!lead.id && !signedIn && (
              <button aria-label="Remove lead" className={cn('text-muted-foreground', !lead.postUrl && 'ml-auto')} onClick={() => removeLeads([lead.key]).then(refresh)}>
                <Trash2 className="size-3.5" />
              </button>
            )}
          </div>
        </div>
      ))}
      {leads.length > 0 && <p className="text-[11px] text-muted-foreground">{signedIn ? 'Leads are saved to your organisation and shown on the Reddit page in Socialbrewery.' : 'Leads stay in this browser. Sign in to share them with your team.'}</p>}
    </div>
  )
}

// ---------- app ----------

/** The tab the user is looking at; if that is this panel opened as a page, their most recent website tab. */
async function workTab() {
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  if (active?.url && !active.url.startsWith(chrome.runtime.getURL(''))) return active
  const tabs = (await chrome.tabs.query({})).filter((t) => t.id && /^https?:/.test(t.url || ''))
  return tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0] || active
}

export function App({ settings, setSettings }: { settings: Settings; setSettings: (s: Settings) => void }) {
  const account = useAccount()
  const [view, setView] = useState<View>('chat')
  const [run, setRun] = useState<Run | null>(null)
  // An earlier chat opened from History: the next message continues it.
  const [resumed, setResumed] = useState(false)
  const [input, setInput] = useState('')
  const [progress, setProgress] = useState('')
  const [pending, setPending] = useState<Pending | null>(null)
  const [error, setError] = useState('')
  const [syncNote, setSyncNote] = useState('')
  const [leadsVersion, setLeadsVersion] = useState(0)
  const session = useRef<AgentSession | null>(null)
  const runRef = useRef<Run | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const bottom = useRef<HTMLDivElement>(null)

  const keyMissing = Boolean(missingKey(settings))

  // "Post with the extension" on the dashboard's Videos page leaves a note here (see background.ts).
  const [handoff, setHandoff] = useState<Handoff | null>(null)
  useEffect(() => {
    const take = (value: unknown) => {
      const note = value as Handoff | undefined
      // Notes older than two minutes are from a click that never reached an open panel.
      if (!note?.mediaId || Date.now() - note.at > 120_000) return
      setHandoff(note)
      setView('video')
    }
    void chrome.storage.session.get('postVideoHandoff').then((data) => take(data.postVideoHandoff))
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'session' && changes.postVideoHandoff?.newValue) take(changes.postVideoHandoff.newValue)
    }
    chrome.storage.onChanged.addListener(onChange)
    return () => chrome.storage.onChanged.removeListener(onChange)
  }, [])

  const update = useCallback((fn: (r: Run) => Run) => {
    if (!runRef.current) return
    const next = fn(runRef.current)
    next.updatedAt = Date.now()
    runRef.current = next
    setRun(next)
    void saveRun(next)
  }, [])
  const push = useCallback((step: Step) => update((r) => ({ ...r, steps: [...r.steps, step] })), [update])

  const sync = useCallback(async () => {
    if (!account.signedIn) return
    try {
      await syncRuns(settings.serverUrl, account.getToken)
      await syncLeads(settings.serverUrl, account.getToken)
      setLeadsVersion((v) => v + 1)
      setSyncNote('Saved')
    } catch (err) {
      setSyncNote((err as Error).message)
    }
  }, [account, settings.serverUrl])

  useEffect(() => {
    void sync()
  }, [sync])

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' })
  }, [run?.steps.length, pending])

  // The library video the current run is posting, if it started from Post a video with one.
  const postingMedia = useRef('')

  function newChat() {
    postingMedia.current = ''
    session.current?.stop()
    session.current = null
    runRef.current = null
    setRun(null)
    setResumed(false)
    setError('')
    setView('chat')
  }

  async function send(override?: string) {
    const text = (override ?? input).trim()
    if (!text || session.current?.running) return
    setError('')
    try {
      if (!session.current) {
        const tab = await workTab()
        if (!tab?.id) throw new Error('Open a tab for the agent to work in.')
        if (runRef.current) {
          // Continuing a chat from History: a new conversation that starts from its transcript. Runs
          // from here keep their id; a dashboard Brew chat continues as a new run of this extension.
          const earlier = runRef.current
          session.current = new AgentSession(settings, tab.id, earlier)
          setResumed(false)
          if (earlier.source === 'dashboard') {
            const fork: Run = { id: crypto.randomUUID(), title: earlier.title, source: 'extension', provider: settings.provider, status: 'running', createdAt: Date.now(), updatedAt: Date.now(), steps: [...earlier.steps], posts: [] }
            runRef.current = fork
            setRun(fork)
          }
        } else {
          session.current = new AgentSession(settings, tab.id)
          const fresh: Run = { id: crypto.randomUUID(), title: text.slice(0, 80), source: 'extension', provider: settings.provider, status: 'running', createdAt: Date.now(), updatedAt: Date.now(), steps: [], posts: [] }
          runRef.current = fresh
          setRun(fresh)
        }
      } else {
        // Keys or models changed in Settings mid-chat apply from this message on.
        session.current.useSettings(settings)
      }
    } catch (err) {
      setError((err as Error).message)
      return
    }
    setInput('')
    update((r) => ({ ...r, status: 'running', steps: [...r.steps, { kind: 'user', text, at: Date.now() }] }))
    try {
      await session.current.send(text, {
        onText: (t) => push({ kind: 'assistant', text: t, at: Date.now() }),
        onAction: (t, isError) => push({ kind: 'action', text: t, at: Date.now(), error: isError }),
        onProgress: setProgress,
        // Posts made from a library video carry its id, so the dashboard's Videos page shows it as posted.
        onPost: (post) => update((r) => ({ ...r, posts: [...r.posts, postingMedia.current ? { ...post, mediaId: postingMedia.current } : post] })),
        onLeads: () => setLeadsVersion((v) => v + 1),
        approve: (request) =>
          new Promise<boolean>((resolve) => {
            setPending({
              ...request,
              resolve: (ok) => {
                setPending(null)
                push({ kind: 'approval', text: `${request.target} on ${request.site}`, at: Date.now(), approved: ok })
                resolve(ok)
              },
            })
          }),
      })
      update((r) => ({ ...r, status: 'done' }))
    } catch (err) {
      const message = (err as Error).message || String(err)
      update((r) => ({ ...r, status: message === 'Stopped.' ? 'stopped' : 'error' }))
      if (message !== 'Stopped.') setError(message)
    } finally {
      setProgress('')
      void sync()
    }
  }

  function stop() {
    pending?.resolve(false)
    session.current?.stop()
  }

  async function attach(files: FileList | null) {
    for (const file of Array.from(files || [])) {
      const saved = await addFile(file, file.name, 'upload')
      if (runRef.current) push({ kind: 'action', text: `Attached ${saved.name} (file id ${saved.id})`, at: Date.now() })
      setInput((v) => `${v}${v ? '\n' : ''}[Attached ${saved.name}, file id ${saved.id}]`)
    }
  }

  const running = !!progress || !!session.current?.running

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-2 border-b border-border px-3 py-2">
        <span className="bg-palette flex size-7 items-center justify-center rounded-lg text-ink">
          <Clapperboard className="size-4" />
        </span>
        <span className="font-semibold">Socialbrewery</span>
        <div className="ml-auto flex items-center gap-1">
          <div className="flex rounded-lg border border-border p-0.5" role="group" aria-label="Model">
            {PROVIDERS.map(({ id: p, label }) => (
              <button
                key={p}
                disabled={running}
                onClick={() => {
                  setSettings({ ...settings, provider: p })
                  newChat()
                }}
                className={cn('rounded-md px-2 py-0.5 text-xs font-medium', settings.provider === p ? 'bg-p1 text-ink' : 'text-muted-foreground')}
              >
                {label}
              </button>
            ))}
          </div>
          <Button variant="ghost" className="px-2" aria-label="New chat" onClick={newChat}>
            <Plus />
          </Button>
          <Button variant="ghost" className={cn('px-2', view === 'video' && 'bg-muted')} aria-label="Post a video" title="Post a video to several networks" onClick={() => setView(view === 'video' ? 'chat' : 'video')}>
            <Video />
          </Button>
          <Button variant="ghost" className={cn('px-2', view === 'leads' && 'bg-muted')} aria-label="Leads" onClick={() => setView(view === 'leads' ? 'chat' : 'leads')}>
            <Users />
          </Button>
          <Button variant="ghost" className={cn('px-2', view === 'history' && 'bg-muted')} aria-label="History" onClick={() => setView(view === 'history' ? 'chat' : 'history')}>
            <History />
          </Button>
          <Button variant="ghost" className={cn('px-2', view === 'settings' && 'bg-muted')} aria-label="Settings" onClick={() => setView(view === 'settings' ? 'chat' : 'settings')}>
            <SettingsIcon />
          </Button>
        </div>
      </header>

      {account.loaded && account.available && !account.signedIn && view === 'chat' && (
        <div className="flex items-center gap-2 border-b border-border bg-p2-soft px-3 py-1.5 text-xs text-p2-ink">
          <span className="flex-1">Works without an account. Sign in to save your runs.</span>
          <button className="font-medium underline" onClick={account.signIn}>
            Sign in
          </button>
        </div>
      )}

      <main className="min-h-0 flex-1 overflow-y-auto">
        {view === 'settings' && <SettingsView settings={settings} onChange={setSettings} />}
        {view === 'video' && (
          <PostVideoView
            serverUrl={settings.serverUrl}
            signedIn={account.signedIn}
            getToken={account.getToken}
            handoff={account.loaded ? handoff : null}
            onHandoffTaken={() => void chrome.storage.session.remove('postVideoHandoff')}
            blocked={keyMissing ? `Add your ${settings.provider === 'claude' ? 'Anthropic' : 'xAI'} key in Settings first` : running ? 'Finish the current run first' : ''}
            onStart={(plan) => {
              newChat()
              postingMedia.current = plan.file.libraryId || ''
                void send(videoPrompt(plan))
            }}
          />
        )}
        {view === 'leads' && (
          <LeadsView
            version={leadsVersion}
            signedIn={account.signedIn}
            onChanged={() => void sync()}
            onAsk={(text) => {
              if (!running) newChat()
              setInput(text)
              setView('chat')
            }}
          />
        )}
        {view === 'history' && (
          <HistoryView
            onOpen={(r) => {
              if (running) {
                setError('Stop the current run before opening another chat.')
                setView('chat')
                return
              }
              session.current = null
              // A run left "running" (the panel was closed mid-run) has stopped.
              const opened: Run = r.status === 'running' ? { ...r, status: 'stopped' } : r
              runRef.current = opened
              setRun(opened)
              setResumed(true)
              setError('')
              setInput('')
              setView('chat')
            }}
            onChanged={() => void sync()}
          />
        )}
        {view === 'chat' && (
          <div className="space-y-2 p-3">
            {!run && (
              <div className="space-y-3 rounded-xl border border-border bg-card p-4">
                <p className="font-medium">Tell {providerInfo(settings.provider).label} what to post, or who to find.</p>
                <p className="text-muted-foreground">
                  It works in this tab with the accounts you’re already signed in to: YouTube, LinkedIn, Instagram, X, Reddit, Slack, Hashnode, and DEV. It fills everything in, then waits for you to approve before anything is published. It can also search Reddit for people who need what you make and keep them under Leads.
                </p>
                <ul className="list-disc space-y-1 pl-4 text-xs text-muted-foreground">
                  <li>“Write a LinkedIn post about our launch and post it.”</li>
                  <li>“Make an 8-second clip of steam over coffee and upload it to YouTube as an unlisted Short.”</li>
                  <li>“Post this thread on X: …”</li>
                  <li>Or use <Video className="inline size-3.5" /> Post a video to send one video to YouTube, Instagram, LinkedIn, X, and Slack.</li>
                  <li>“Find Reddit leads for our open-source LLM observability tool in r/LocalLLaMA and r/devops.”</li>
                  <li>“Look at u/… and tell me whether they’d be a good fit.”</li>
                </ul>
                {keyMissing && (
                  <Button variant="outline" onClick={() => setView('settings')}>
                    <KeyRound /> Add your {providerInfo(settings.provider).keyName} key
                  </Button>
                )}
              </div>
            )}
            {run?.steps.map((step, i) => <StepView key={i} step={step} />)}
            {run?.posts.map((post) => (
              <a key={post.url} href={post.url} target="_blank" rel="noreferrer" className="block rounded-lg bg-p4-soft px-3 py-2 text-xs text-p4-ink underline">
                Posted on {post.network}: {post.title}
              </a>
            ))}
            {pending && <ApprovalCard pending={pending} />}
            {progress && (
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" /> {progress}
              </p>
            )}
            {error && <p className="rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger">{error}</p>}
            {syncNote && syncNote !== 'Saved' && <p className="text-[11px] text-muted-foreground">{syncNote}</p>}
            <div ref={bottom} />
          </div>
        )}
      </main>

      {view === 'chat' && (
        <footer className="border-t border-border p-2">
          {resumed && (
            <p className="mb-1.5 flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground">
              <History className="size-3" /> {run?.source === 'dashboard' ? 'A Brew chat from the dashboard. Your next message continues it here.' : 'Continuing an earlier chat. Your next message picks up where it left off.'}
              <button className="ml-auto underline" onClick={newChat}>
                New chat
              </button>
            </p>
          )}
          <div className="rounded-xl border border-border bg-card focus-within:ring-2 focus-within:ring-p1">
            <textarea
              rows={3}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void send()
                }
              }}
              placeholder={keyMissing ? 'Add your API key in Settings first' : resumed ? 'Continue this chat…' : 'What should it post, or who should it find?'}
              className="block w-full resize-none bg-transparent px-3 py-2 outline-none"
            />
            <div className="flex items-center gap-1 px-2 pb-2">
              <input ref={fileInput} type="file" accept="video/*,image/*" multiple hidden onChange={(e) => void attach(e.target.files).then(() => (e.target.value = ''))} />
              <Button variant="ghost" className="px-2" aria-label="Attach a video or image" onClick={() => fileInput.current?.click()}>
                <Paperclip />
              </Button>
              <span className="flex-1" />
              {running ? (
                <Button variant="danger" onClick={stop}>
                  <CircleStop /> Stop
                </Button>
              ) : (
                <Button onClick={() => void send()} disabled={!input.trim() || keyMissing} aria-label="Send">
                  <ArrowUp />
                </Button>
              )}
            </div>
          </div>
        </footer>
      )}
    </div>
  )
}

export function useSettings() {
  const [settings, setSettingsState] = useState<Settings | null>(null)
  useEffect(() => {
    loadSettings().then(setSettingsState)
  }, [])
  const setSettings = useCallback((next: Settings) => {
    setSettingsState(next)
    void saveSettings(next)
  }, [])
  return { settings, setSettings }
}
