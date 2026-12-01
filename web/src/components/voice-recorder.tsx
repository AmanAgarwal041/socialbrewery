import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, Loader2, Mic, Pause, Pencil, Play, RotateCcw, Square, Timer, Video, Wand2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { authedFetch, mediaSrc, sendJson } from '@/lib/api'
import { CameraPainter, LOOKS, loadSegmenter, type Backdrop, type CameraStyle, type Look } from '@/lib/camera-effects'
import { cn } from '@/lib/utils'

// Record your own voice over a library video. The video plays muted while a read-along script lights up
// line by line, with the gaps between lines left as pauses, so the recording lines up with the picture.
// The take is then laid over the video on the server and saved as a new video. The camera is optional:
// when it is on, your picture is recorded too and placed over the video as a small shaped inset that
// you can drag, resize, and reshape before and after recording.

export type Cue = { start: number; end: number; text: string }
export type VoiceCut = { id: string; name: string; label: string; script?: Cue[] }
type Phase = 'idle' | 'countdown' | 'recording' | 'paused' | 'review' | 'saving'
type Take = { blob: Blob; url: string; offset: number; camera: boolean }
type InsetShape = 'circle' | 'square' | 'wide' | 'tall'
type Placement = { x: number; y: number; size: number; shape: InsetShape; rim: boolean }

// Keep in step with CAMERA_SHAPES and cameraBox in src/media-voice.js: the preview must match the merge.
const SHAPES: { id: InsetShape; label: string; aspect: number; round: number }[] = [
  { id: 'circle', label: 'Circle', aspect: 1, round: 0.5 },
  { id: 'square', label: 'Square', aspect: 1, round: 0.16 },
  { id: 'wide', label: 'Wide', aspect: 16 / 9, round: 0.12 },
  { id: 'tall', label: 'Tall', aspect: 3 / 4, round: 0.12 },
]
const CORNERS = [
  { label: 'Top left', x: 0, y: 0 },
  { label: 'Top right', x: 1, y: 0 },
  { label: 'Bottom left', x: 0, y: 1 },
  { label: 'Bottom right', x: 1, y: 1 },
]

function insetBox(width: number, height: number, place: Placement) {
  const shape = SHAPES.find((item) => item.id === place.shape) || SHAPES[0]
  const short = Math.min(width, height)
  const margin = short * 0.04
  let h = short * Math.min(0.6, Math.max(0.1, place.size))
  let w = h * shape.aspect
  if (w > width - 2 * margin) {
    w = width - 2 * margin
    h = w / shape.aspect
  }
  const roomX = Math.max(1, width - w - 2 * margin)
  const roomY = Math.max(1, height - h - 2 * margin)
  return { w, h, margin, roomX, roomY, left: margin + place.x * roomX, top: margin + place.y * roomY, radius: Math.min(w, h) * shape.round, rim: place.rim ? Math.max(2, short * 0.006) : 0 }
}

const WORDS_PER_SECOND = 2.6
const speakSeconds = (text: string) => Math.max(1.2, text.split(/\s+/).filter(Boolean).length / WORDS_PER_SECOND)

export function clock(seconds: number) {
  const s = Math.max(0, seconds)
  const rest = (s % 60).toFixed(1).padStart(4, '0')
  return `${Math.floor(s / 60)}:${rest}`
}

export function formatScript(cues: Cue[]) {
  return cues.map((cue) => `${clock(cue.start)} ${cue.text}`).join('\n')
}

/**
 * One line per thing to say, each optionally starting with the moment to begin it (`0:12` or `0:12.5`).
 * Lines without a time share the room between the timed lines around them, in proportion to their
 * length. Each line ends when it should be finished at a natural pace, so spare room becomes a pause.
 */
export function parseScript(text: string, duration: number, keepTimes = true): Cue[] {
  const lines = text
    .split('\n')
    .map((raw) => {
      const match = /^\s*\[?(\d+):(\d{1,2}(?:\.\d+)?)\]?\s+(.*)$/.exec(raw)
      const body = (match ? match[3] : raw).replace(/\s+/g, ' ').trim()
      return { start: match && keepTimes ? Number(match[1]) * 60 + Number(match[2]) : null, text: body }
    })
    .filter((line) => line.text)
  if (!lines.length) return []
  if (lines[0].start == null) lines[0].start = 0.4
  const total = duration > 0 ? duration : lines.reduce((sum, line) => sum + speakSeconds(line.text) + 0.6, 0.4)
  let i = 0
  while (i < lines.length) {
    let j = i + 1
    while (j < lines.length && lines[j].start == null) j += 1
    const from = lines[i].start as number
    const to = Math.max(from + 0.5, j < lines.length ? (lines[j].start as number) : total)
    const run = lines.slice(i, j)
    const weight = run.reduce((sum, line) => sum + speakSeconds(line.text), 0)
    let before = 0
    for (const line of run) {
      line.start = from + ((to - from) * before) / weight
      before += speakSeconds(line.text)
    }
    i = j
  }
  const sorted = lines.map((line) => ({ start: line.start as number, text: line.text })).sort((a, b) => a.start - b.start)
  return sorted.map((line, index) => {
    const next = index + 1 < sorted.length ? sorted[index + 1].start : total
    const end = Math.max(line.start + 0.5, Math.min(line.start + speakSeconds(line.text), next - 0.25))
    return { start: Math.round(line.start * 100) / 100, end: Math.round(end * 100) / 100, text: line.text }
  })
}

function recorderMime(camera: boolean) {
  if (typeof MediaRecorder === 'undefined') return null
  const types = camera
    ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/mp4', 'video/webm']
    : ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus']
  return types.find((type) => MediaRecorder.isTypeSupported(type)) ?? ''
}

export function VoiceRecorder({
  title,
  cuts,
  cutId,
  canMerge,
  onClose,
  onSaved,
}: {
  title: string
  cuts: VoiceCut[]
  cutId: string
  canMerge: boolean
  onClose: () => void
  onSaved: () => void
}) {
  const cut = cuts.find((c) => c.id === cutId) || cuts[0]
  const saved = useMemo(() => cuts.find((c) => c.id === cut.id && c.script?.length)?.script || cuts.find((c) => c.script?.length)?.script || [], [cuts, cut.id])
  const [cues, setCues] = useState<Cue[]>(saved)
  const [editing, setEditing] = useState(!saved.length)
  const [draft, setDraft] = useState(formatScript(saved))
  const [tapping, setTapping] = useState<number | null>(null)
  const [savingScript, setSavingScript] = useState(false)
  const [phase, setPhase] = useState<Phase>('idle')
  const [count, setCount] = useState(0)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [take, setTake] = useState<Take | null>(null)
  const [keepOriginal, setKeepOriginal] = useState(false)
  const [clean, setClean] = useState(true)
  const [allCuts, setAllCuts] = useState(true)
  const [progress, setProgress] = useState('')
  const [camera, setCamera] = useState(false)
  const [camLive, setCamLive] = useState(false)
  const [place, setPlace] = useState<Placement>({ x: 1, y: 1, size: 0.28, shape: 'circle', rim: true })
  const [style, setStyle] = useState<CameraStyle>({ backdrop: 'none', color: '#1e1f33', look: 'none' })
  const [effect, setEffect] = useState<'off' | 'loading' | 'ready'>('off')
  const [natural, setNatural] = useState({ w: 16, h: 9 })
  const [frame, setFrame] = useState({ w: 0, h: 0 })

  const videoRef = useRef<HTMLVideoElement>(null)
  const takeRef = useRef<HTMLVideoElement>(null)
  const outerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const camVideoRef = useRef<HTMLVideoElement>(null)
  const painterRef = useRef<CameraPainter | null>(null)
  const styleRef = useRef(style)
  const camLiveRef = useRef(false)
  const dragRef = useRef<{ px: number; py: number; x: number; y: number } | null>(null)
  styleRef.current = style
  camLiveRef.current = camLive
  const meterRef = useRef<HTMLDivElement>(null)
  const activeRef = useRef<HTMLLIElement>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const contextRef = useRef<AudioContext | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const offsetRef = useRef(0)
  const timerRef = useRef<number | null>(null)
  const takeUrlRef = useRef('')

  const live = phase === 'recording' || phase === 'paused' || phase === 'countdown'
  const busy = live || phase === 'saving'

  // Follow the video clock and the microphone level every frame.
  useEffect(() => {
    let frame = 0
    let analyser: AnalyserNode | null = null
    let samples = new Uint8Array(0)
    const tick = () => {
      const video = videoRef.current
      if (video) setTime((current) => (Math.abs(current - video.currentTime) > 0.04 ? video.currentTime : current))
      const context = contextRef.current
      if (context && streamRef.current && !analyser) {
        analyser = context.createAnalyser()
        analyser.fftSize = 512
        samples = new Uint8Array(analyser.fftSize)
        context.createMediaStreamSource(streamRef.current).connect(analyser)
      }
      if (!streamRef.current) analyser = null
      if (camLiveRef.current && canvasRef.current && camVideoRef.current) {
        painterRef.current ??= new CameraPainter()
        painterRef.current.paint(canvasRef.current, camVideoRef.current, styleRef.current)
      }
      if (meterRef.current) {
        let peak = 0
        if (analyser) {
          analyser.getByteTimeDomainData(samples)
          for (const sample of samples) peak = Math.max(peak, Math.abs(sample - 128) / 128)
        }
        meterRef.current.style.width = `${Math.min(100, Math.round(peak * 140))}%`
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [])

  // The video is shown at its own shape, as large as the column and half the window allow, so the
  // camera inset can be placed in the picture's own coordinates.
  useEffect(() => {
    const outer = outerRef.current
    if (!outer) return
    const fit = () => {
      const ratio = natural.w / natural.h
      const w = Math.min(outer.clientWidth, window.innerHeight * 0.5 * ratio)
      setFrame({ w: Math.round(w), h: Math.round(w / ratio) })
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(outer)
    window.addEventListener('resize', fit)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', fit)
    }
  }, [natural])

  async function openStream(withCamera: boolean) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true },
      video: withCamera ? { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' } : false,
    })
    streamRef.current = stream
    if (withCamera && camVideoRef.current) {
      camVideoRef.current.srcObject = new MediaStream(stream.getVideoTracks())
      await camVideoRef.current.play().catch(() => {})
      setCamLive(true)
    }
    return stream
  }

  async function toggleCamera(on: boolean) {
    setCamera(on)
    releaseMic()
    if (!on) return
    if (!navigator.mediaDevices?.getUserMedia) return void (toast.error('This browser cannot use a camera.'), setCamera(false))
    try {
      await openStream(true)
    } catch {
      setCamera(false)
      toast.error('Allow the camera and microphone for this site to record yourself.')
    }
  }

  // Background effects need the person model; it is fetched the first time one is chosen.
  function chooseBackdrop(backdrop: Backdrop) {
    setStyle((current) => ({ ...current, backdrop }))
    if (backdrop === 'none' || painterRef.current?.segmenter) return
    setEffect('loading')
    loadSegmenter().then(
      (segmenter) => {
        painterRef.current ??= new CameraPainter()
        painterRef.current.segmenter = segmenter
        setEffect('ready')
      },
      () => {
        setEffect('off')
        setStyle((current) => ({ ...current, backdrop: 'none' }))
        toast.error('The background effect could not be loaded. Check your connection and try again.')
      },
    )
  }

  function releaseMic() {
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    if (camVideoRef.current) camVideoRef.current.srcObject = null
    setCamLive(false)
    contextRef.current?.close().catch(() => {})
    contextRef.current = null
  }

  useEffect(
    () => () => {
      if (timerRef.current) window.clearTimeout(timerRef.current)
      const recorder = recorderRef.current
      if (recorder && recorder.state !== 'inactive') {
        recorder.onstop = null
        recorder.stop()
      }
      releaseMic()
      if (takeUrlRef.current) URL.revokeObjectURL(takeUrlRef.current)
    },
    [],
  )

  const activeIndex = cues.findIndex((cue) => time >= cue.start && time < cue.end)
  const nextIndex = cues.findIndex((cue) => cue.start > time)
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [activeIndex, nextIndex])

  function discardTake() {
    if (takeUrlRef.current) URL.revokeObjectURL(takeUrlRef.current)
    takeUrlRef.current = ''
    setTake(null)
  }

  async function record() {
    const mime = recorderMime(camera)
    if (mime == null || !navigator.mediaDevices?.getUserMedia) return void toast.error('This browser cannot record.')
    const video = videoRef.current
    if (!video) return
    // A camera preview that is already running is reused; otherwise ask for what this take needs.
    let stream = streamRef.current
    if (!stream || stream.getVideoTracks().length > 0 !== camera) {
      releaseMic()
      try {
        stream = await openStream(camera)
      } catch {
        return void toast.error(camera ? 'Allow the camera and microphone for this site to record.' : 'Allow the microphone for this site to record.')
      }
    }
    discardTake()
    const source = stream
    const withCamera = camera
    try {
      contextRef.current = new AudioContext()
    } catch {
      contextRef.current = null
    }
    video.pause()
    video.muted = true
    video.currentTime = 0
    setEditing(false)
    setPhase('countdown')
    const begin = async () => {
      // With the camera on, the take is the painted canvas (mirror, look, background) plus the microphone.
      const feed = withCamera && canvasRef.current ? new MediaStream([...canvasRef.current.captureStream(30).getVideoTracks(), ...source.getAudioTracks()]) : source
      const recorder = new MediaRecorder(feed, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 128000, ...(withCamera ? { videoBitsPerSecond: 2_500_000 } : {}) })
      recorderRef.current = recorder
      chunksRef.current = []
      recorder.ondataavailable = (event) => event.data.size && chunksRef.current.push(event.data)
      // Where the picture was when sound started arriving: the take is delayed by this much on merge.
      recorder.onstart = () => (offsetRef.current = video.currentTime)
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || mime || (withCamera ? 'video/webm' : 'audio/webm') })
        releaseMic()
        if (!blob.size) {
          setPhase('idle')
          return void toast.error('Nothing was recorded.')
        }
        takeUrlRef.current = URL.createObjectURL(blob)
        setTake({ blob, url: takeUrlRef.current, offset: offsetRef.current, camera: withCamera })
        video.pause()
        video.currentTime = 0
        setPhase('review')
      }
      try {
        await video.play()
        recorder.start(1000)
        setPhase('recording')
      } catch {
        releaseMic()
        setPhase('idle')
        toast.error('The video could not start playing.')
      }
    }
    const step = (left: number) => {
      setCount(left)
      if (!left) return void begin()
      timerRef.current = window.setTimeout(() => step(left - 1), 1000)
    }
    step(3)
  }

  function finish() {
    if (timerRef.current) window.clearTimeout(timerRef.current)
    const recorder = recorderRef.current
    videoRef.current?.pause()
    if (recorder && recorder.state !== 'inactive') recorder.stop()
    else {
      releaseMic()
      setPhase('idle')
      // Cancelled during the countdown: bring the camera preview back.
      if (camera) void toggleCamera(true)
    }
  }

  function togglePause() {
    const recorder = recorderRef.current
    const video = videoRef.current
    if (!recorder || !video) return
    if (recorder.state === 'recording') {
      recorder.pause()
      video.pause()
      setPhase('paused')
    } else if (recorder.state === 'paused') {
      video.play().then(() => {
        recorder.resume()
        setPhase('recording')
      })
    }
  }

  // In review the video stays muted and the take plays beside it, kept on the same clock.
  function syncTake(play?: boolean) {
    const video = videoRef.current
    const audio = takeRef.current
    if (!video || !audio || !take) return
    const at = Math.max(0, video.currentTime - take.offset)
    if (Math.abs(audio.currentTime - at) > 0.15) audio.currentTime = at
    if (play === true) audio.play().catch(() => {})
    if (play === false) audio.pause()
  }

  function seek(seconds: number) {
    if (live || !videoRef.current) return
    videoRef.current.currentTime = seconds
  }

  async function saveScript(next: Cue[]) {
    setSavingScript(true)
    try {
      for (const target of cuts) await sendJson(`/api/media/${target.id}`, 'PATCH', { script: next })
      setCues(next)
      setDraft(formatScript(next))
      setEditing(false)
      setTapping(null)
      toast.success('Script saved.')
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setSavingScript(false)
    }
  }

  // Tap timing: the video plays with its sound and each tap sets where the next line begins.
  function startTapping() {
    const lines = parseScript(draft, duration)
    if (!lines.length || !videoRef.current) return
    setDraft(lines.map((line) => line.text).join('\n'))
    videoRef.current.muted = false
    videoRef.current.currentTime = 0
    videoRef.current.play().catch(() => {})
    setTapping(0)
  }
  function tap() {
    if (tapping == null || !videoRef.current) return
    const lines = draft.split('\n')
    const now = videoRef.current.currentTime
    lines[tapping] = `${clock(now)} ${lines[tapping].replace(/^\s*\[?\d+:\d{1,2}(?:\.\d+)?\]?\s+/, '')}`
    setDraft(lines.join('\n'))
    if (tapping + 1 >= lines.length) {
      videoRef.current.pause()
      setTapping(null)
    } else setTapping(tapping + 1)
  }

  async function merge() {
    if (!take) return
    const targets = allCuts ? cuts : [cut]
    setPhase('saving')
    videoRef.current?.pause()
    try {
      for (const [index, target] of targets.entries()) {
        setProgress(targets.length > 1 ? `Adding your take to ${target.label} (${index + 1} of ${targets.length})` : 'Adding your take to the video')
        const inset = take.camera ? `&cam=1&x=${place.x.toFixed(4)}&y=${place.y.toFixed(4)}&size=${place.size.toFixed(4)}&shape=${place.shape}&rim=${place.rim ? 1 : 0}` : ''
        const res = await authedFetch(`/api/media/${target.id}/voice?offset=${take.offset.toFixed(3)}&keep=${keepOriginal ? 1 : 0}&clean=${clean ? 1 : 0}${inset}`, {
          method: 'POST',
          headers: { 'Content-Type': take.blob.type.split(';')[0] || (take.camera ? 'video/webm' : 'audio/webm') },
          body: take.blob,
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'The voice track could not be added.')
      }
      toast.success(targets.length > 1 ? 'Your take was added. The new videos are in the library.' : 'Your take was added. The new video is in the library.')
      onSaved()
    } catch (err) {
      toast.error((err as Error).message)
      setPhase('review')
    } finally {
      setProgress('')
    }
  }

  const showInset = frame.w > 0 && (camLive || Boolean(take?.camera && (phase === 'review' || phase === 'saving')))
  const box = insetBox(frame.w || 1, frame.h || 1, place)
  function drag(event: React.PointerEvent<HTMLDivElement>) {
    const from = dragRef.current
    if (!from) return
    const clamp = (value: number) => Math.min(1, Math.max(0, value))
    setPlace((current) => ({ ...current, x: clamp(from.x + (event.clientX - from.px) / box.roomX), y: clamp(from.y + (event.clientY - from.py) / box.roomY) }))
  }

  const next = nextIndex >= 0 ? cues[nextIndex] : null
  const status =
    phase === 'countdown'
      ? `Get ready: ${count}`
      : phase === 'paused'
        ? 'Paused. The video waits with you.'
        : phase === 'recording'
          ? activeIndex >= 0
            ? 'Speak now'
            : next
              ? `Pause. Next line in ${(next.start - time).toFixed(1)} s`
              : 'Last line done. Recording until the video ends.'
          : phase === 'review'
            ? 'Play the video to hear your take.'
            : phase === 'saving'
              ? progress
              : cues.length
                ? 'Press Record, then read each line as it lights up.'
                : 'Add your script to begin.'

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[94vh] overflow-y-auto sm:max-w-5xl" onEscapeKeyDown={(e) => busy && e.preventDefault()} onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>Record your voice{camera || take?.camera ? ' and camera' : ''}</DialogTitle>
          <DialogDescription>
            {title} · {cut.label}. The video plays without sound while you read each line as it lights up.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <div ref={outerRef} className="w-full">
              <div className="relative mx-auto overflow-hidden rounded-xl border bg-black" style={{ width: frame.w || undefined, height: frame.h || undefined }}>
                <video
                  ref={videoRef}
                  src={mediaSrc(cut.id)}
                  muted={tapping == null}
                  playsInline
                  controls={!live && phase !== 'saving'}
                  onLoadedMetadata={(e) => {
                    setDuration(e.currentTarget.duration || 0)
                    if (e.currentTarget.videoWidth && e.currentTarget.videoHeight) setNatural({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })
                  }}
                  onEnded={() => (phase === 'recording' ? finish() : tapping != null && setTapping(null))}
                  onPlay={() => phase === 'review' && syncTake(true)}
                  onPause={() => phase === 'review' && syncTake(false)}
                  onSeeked={() => phase === 'review' && syncTake()}
                  className="h-full w-full object-contain"
                />
                {/* Your picture, where it will sit in the finished video. Drag it to move it. */}
                <div
                  role="img"
                  aria-label="Your camera picture. Drag to move it."
                  onPointerDown={(e) => {
                    if (phase === 'saving') return
                    e.currentTarget.setPointerCapture(e.pointerId)
                    dragRef.current = { px: e.clientX, py: e.clientY, x: place.x, y: place.y }
                  }}
                  onPointerMove={drag}
                  onPointerUp={() => (dragRef.current = null)}
                  onPointerCancel={() => (dragRef.current = null)}
                  className={cn('absolute cursor-grab touch-none overflow-hidden bg-black active:cursor-grabbing', !showInset && 'hidden')}
                  style={{ left: box.left, top: box.top, width: box.w, height: box.h, borderRadius: box.radius, boxShadow: box.rim ? `0 0 0 ${box.rim}px #fff` : undefined }}
                >
                  <canvas ref={canvasRef} className={cn('pointer-events-none h-full w-full object-cover', !camLive && 'hidden')} />
                  {take?.camera && !camLive && <video ref={takeRef} src={take.url} preload="auto" playsInline className="pointer-events-none h-full w-full object-cover" />}
                </div>
              </div>
            </div>
            <video ref={camVideoRef} muted playsInline className="hidden" />
            {take && !take.camera && <video ref={takeRef} src={take.url} preload="auto" playsInline className="hidden" />}
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="font-mono tabular-nums">
                {clock(time)} / {clock(duration)}
              </span>
              <span className="flex items-center gap-1.5" aria-hidden={!live}>
                <Mic className={cn('size-3.5', phase === 'recording' && 'text-destructive')} />
                <span className="block h-1.5 w-24 overflow-hidden rounded-full bg-muted">
                  <span ref={meterRef} className="block h-full w-0 rounded-full bg-p1" />
                </span>
              </span>
              {phase === 'recording' && <span className="font-medium text-destructive">Recording</span>}
            </div>

            <div className="space-y-2.5 rounded-xl border p-3">
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor="voice-camera" className="flex items-center gap-2 text-sm font-normal">
                  <Video className="size-4" />
                  Show me on camera too
                </Label>
                <Switch id="voice-camera" checked={camera} disabled={phase !== 'idle' && phase !== 'review'} onCheckedChange={(on) => (phase === 'review' ? setCamera(on) : void toggleCamera(on))} />
              </div>
              {phase === 'review' && take && camera !== take.camera && <p className="text-xs text-muted-foreground">This applies to the next take. Press Record again to use it.</p>}
              {showInset && (
                <>
                  <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Shape">
                    <span className="w-16 text-xs text-muted-foreground">Shape</span>
                    {SHAPES.map((shape) => (
                      <Button key={shape.id} size="sm" variant={place.shape === shape.id ? 'secondary' : 'ghost'} aria-pressed={place.shape === shape.id} onClick={() => setPlace((current) => ({ ...current, shape: shape.id }))}>
                        {shape.label}
                      </Button>
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    <Label htmlFor="voice-size" className="w-16 text-xs font-normal text-muted-foreground">
                      Size
                    </Label>
                    <input id="voice-size" type="range" min={0.14} max={0.55} step={0.01} value={place.size} onChange={(e) => setPlace((current) => ({ ...current, size: Number(e.target.value) }))} className="flex-1 accent-[var(--p1)]" />
                  </div>
                  <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Position">
                    <span className="w-16 text-xs text-muted-foreground">Position</span>
                    {CORNERS.map((corner) => (
                      <Button key={corner.label} size="sm" variant={place.x === corner.x && place.y === corner.y ? 'secondary' : 'ghost'} onClick={() => setPlace((current) => ({ ...current, x: corner.x, y: corner.y }))}>
                        {corner.label}
                      </Button>
                    ))}
                    <span className="text-xs text-muted-foreground">or drag your picture</span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="voice-rim" className="text-xs font-normal text-muted-foreground">
                      White rim
                    </Label>
                    <Switch id="voice-rim" checked={place.rim} onCheckedChange={(rim) => setPlace((current) => ({ ...current, rim }))} />
                  </div>
                  {camLive && phase === 'idle' ? (
                    <>
                      <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Background">
                        <span className="w-16 text-xs text-muted-foreground">Behind me</span>
                        {(['none', 'blur', 'color'] as Backdrop[]).map((id) => (
                          <Button key={id} size="sm" variant={style.backdrop === id ? 'secondary' : 'ghost'} aria-pressed={style.backdrop === id} onClick={() => chooseBackdrop(id)}>
                            {id === 'none' ? 'As it is' : id === 'blur' ? 'Blur' : 'Plain color'}
                          </Button>
                        ))}
                        {style.backdrop === 'color' && <input type="color" aria-label="Background color" value={style.color} onChange={(e) => setStyle((current) => ({ ...current, color: e.target.value }))} className="size-7 cursor-pointer rounded border bg-transparent" />}
                        {effect === 'loading' && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Loading the background effect" />}
                      </div>
                      <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Look">
                        <span className="w-16 text-xs text-muted-foreground">Look</span>
                        {LOOKS.map((look) => (
                          <Button key={look.id} size="sm" variant={style.look === look.id ? 'secondary' : 'ghost'} aria-pressed={style.look === look.id} onClick={() => setStyle((current) => ({ ...current, look: look.id as Look }))}>
                            {look.label}
                          </Button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <p className="text-xs text-muted-foreground">The background and look are part of the take. Shape, size, and position can still change.</p>
                  )}
                </>
              )}
            </div>
          </div>

          <div className="flex min-h-0 flex-col gap-2">
            <p role="status" aria-live="polite" className={cn('rounded-lg px-3 py-2 text-sm font-medium', phase === 'recording' && activeIndex >= 0 ? 'bg-p1-soft text-p1-ink' : 'bg-muted text-muted-foreground')}>
              {status}
            </p>

            {editing ? (
              <div className="space-y-2">
                <Label htmlFor="voice-script">Script, one line per thing to say</Label>
                <Textarea
                  id="voice-script"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  readOnly={tapping != null}
                  rows={12}
                  placeholder={'0:00.5 The first line you will say.\n0:06 Start a line with a time to pin it to that moment.\nLines without a time are spread over the gaps.'}
                  className="font-mono text-xs"
                />
                {tapping != null ? (
                  <div className="space-y-2">
                    <p className="text-xs text-muted-foreground">
                      Line {tapping + 1} of {draft.split('\n').length}: {draft.split('\n')[tapping]?.slice(0, 80)}
                    </p>
                    <div className="flex gap-2">
                      <Button onClick={tap} className="flex-1">
                        <Timer className="size-4" />
                        This line starts now
                      </Button>
                      <Button variant="outline" onClick={() => (videoRef.current?.pause(), setTapping(null))}>
                        Stop
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" disabled={!draft.trim() || savingScript} onClick={() => saveScript(parseScript(draft, duration))}>
                      {savingScript && <Loader2 className="size-4 animate-spin" />}
                      Save script
                    </Button>
                    <Button size="sm" variant="outline" disabled={!draft.trim()} onClick={() => setDraft(formatScript(parseScript(draft, duration, false)))}>
                      <Wand2 className="size-4" />
                      Spread evenly
                    </Button>
                    <Button size="sm" variant="outline" disabled={!draft.trim() || !duration} onClick={startTapping}>
                      <Timer className="size-4" />
                      Time by tapping
                    </Button>
                    {cues.length > 0 && (
                      <Button size="sm" variant="ghost" onClick={() => (setDraft(formatScript(cues)), setEditing(false))}>
                        Cancel
                      </Button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <ol className="max-h-[46vh] min-h-40 flex-1 space-y-1 overflow-y-auto rounded-xl border p-2">
                {cues.map((cue, index) => {
                  const active = index === activeIndex
                  const upNext = !active && activeIndex < 0 && index === nextIndex
                  const done = time >= cue.end
                  const words = cue.text.split(' ')
                  const spoken = active ? Math.ceil(((time - cue.start) / (cue.end - cue.start)) * words.length) : 0
                  return (
                    <li key={`${cue.start}-${index}`} ref={active || upNext ? activeRef : undefined}>
                      <button
                        type="button"
                        disabled={live}
                        onClick={() => seek(cue.start)}
                        className={cn(
                          'flex w-full gap-2 rounded-lg px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                          active ? 'bg-p1-soft text-lg leading-snug font-medium' : done ? 'text-sm text-muted-foreground/60' : 'text-sm text-muted-foreground',
                          upNext && 'bg-muted',
                          !live && 'hover:bg-muted',
                        )}
                      >
                        <span className="w-12 shrink-0 pt-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">{clock(cue.start)}</span>
                        <span className="min-w-0 flex-1">
                          {active
                            ? words.map((word, w) => (
                                <span key={w} className={w < spoken ? 'text-p1-ink' : 'text-p1-ink/45'}>
                                  {word}{' '}
                                </span>
                              ))
                            : cue.text}
                        </span>
                        {upNext && <span className="shrink-0 rounded-md bg-background px-1.5 py-0.5 font-mono text-[11px] tabular-nums">in {(cue.start - time).toFixed(1)} s</span>}
                      </button>
                    </li>
                  )
                })}
              </ol>
            )}

            {phase === 'review' && take && (
              <div className="space-y-2 rounded-xl border p-3">
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="voice-keep" className="text-sm font-normal">
                    Keep the video's original sound quietly underneath
                  </Label>
                  <Switch id="voice-keep" checked={keepOriginal} onCheckedChange={setKeepOriginal} />
                </div>
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="voice-clean" className="text-sm font-normal">
                    Remove background noise from the recording
                  </Label>
                  <Switch id="voice-clean" checked={clean} onCheckedChange={setClean} />
                </div>
                {cuts.length > 1 && (
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="voice-all" className="text-sm font-normal">
                      Add to every cut ({cuts.map((c) => c.label).join(', ')})
                    </Label>
                    <Switch id="voice-all" checked={allCuts} onCheckedChange={setAllCuts} />
                  </div>
                )}
                {!canMerge && <p className="text-xs text-muted-foreground">This server cannot merge a take into video. Download the recording instead.</p>}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {phase === 'idle' && (
            <>
              <Button onClick={record} disabled={!cues.length || editing}>
                <Mic className="size-4" />
                Record
              </Button>
              {!editing && (
                <Button variant="outline" onClick={() => (setDraft(formatScript(cues)), setEditing(true))}>
                  <Pencil className="size-4" />
                  Edit script and timing
                </Button>
              )}
            </>
          )}
          {live && (
            <>
              <Button variant="destructive" onClick={finish}>
                <Square className="size-4" />
                {phase === 'countdown' ? 'Cancel' : 'Stop'}
              </Button>
              {phase !== 'countdown' && (
                <Button variant="outline" onClick={togglePause}>
                  {phase === 'paused' ? <Play className="size-4" /> : <Pause className="size-4" />}
                  {phase === 'paused' ? 'Resume' : 'Pause'}
                </Button>
              )}
            </>
          )}
          {(phase === 'review' || phase === 'saving') && take && (
            <>
              <Button onClick={merge} disabled={phase === 'saving' || !canMerge}>
                {phase === 'saving' ? <Loader2 className="size-4 animate-spin" /> : <Wand2 className="size-4" />}
                Add to video
              </Button>
              <Button variant="outline" onClick={record} disabled={phase === 'saving'}>
                <RotateCcw className="size-4" />
                Record again
              </Button>
              <Button asChild variant="ghost">
                <a href={take.url} download={`take-${cut.name.replace(/\.\w+$/, '')}.${take.blob.type.includes('mp4') ? (take.camera ? 'mp4' : 'm4a') : take.blob.type.includes('ogg') ? 'ogg' : 'webm'}`}>
                  <Download className="size-4" />
                  Recording
                </a>
              </Button>
            </>
          )}
          <Button variant="ghost" className="ml-auto" onClick={onClose} disabled={busy}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
