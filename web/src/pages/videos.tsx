import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { CheckCircle2, Clapperboard, Download, Link2, Loader2, Mic, MoreHorizontal, PanelRight, Pencil, Play, Search, Send, Trash2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { EmptyState, PageHeader } from '@/components/common'
import { VoiceRecorder, type Cue } from '@/components/voice-recorder'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { api, mediaSrc, postNetwork, safeLink, sendJson, timeAgo, uploadMedia, type Post } from '@/lib/api'
import { useAppState } from '@/lib/app-state'
import { networkById } from '@/lib/networks'
import { cn } from '@/lib/utils'

// The organisation's video library as a hub: every upload, Studio render, and generated clip, with the
// landscape and vertical cuts of one video shown as a single card.

type LibraryItem = { id: string; name: string; title?: string; mime: string; bytes: number; createdAt: string; source?: string; prompt?: string; script?: Cue[]; postIds?: string[] }
type Shape = 'landscape' | 'vertical' | 'square'
type Version = 'camera' | 'voice' | 'original'
type Cut = LibraryItem & { shape: Shape | null; version: Version }
type Video = { key: string; title: string; note: string; cuts: Cut[]; createdAt: string; source: string; posts: Post[] }
type Filter = 'all' | Shape
type Status = 'all' | 'posted' | 'unposted'

const SOURCE_LABEL: Record<string, string> = { studio: 'Video Studio', upload: 'Upload', grok: 'Grok clip', extension: 'Extension', voiceover: 'Your voice' }
const SHAPE_LABEL: Record<Shape, string> = { landscape: '16:9', vertical: '9:16', square: '1:1' }
const CUT_SUFFIX = /[-_ ](16x9|9x16|1x1|landscape|vertical|square)$/i
// A take recorded over a video is saved as `<name>-on-camera` or `<name>-my-voice` (src/media-voice.js).
// It is a version of that video, shown on the same card; the newest kind of take is shown first.
const TAKE_TAG = /-(my-voice|on-camera)$/i
const VERSION_LABEL: Record<Version, string> = { camera: 'On camera', voice: 'My voice', original: 'Original' }
const VERSION_ORDER: Version[] = ['camera', 'voice', 'original']

function megabytes(bytes: number) {
  return `${(bytes / 1024 / 1024).toFixed(bytes > 10 * 1024 * 1024 ? 0 : 1)} MB`
}

function shapeFromName(name: string): Shape | null {
  const cut = CUT_SUFFIX.exec(name.replace(/\.\w+$/, ''))?.[1].toLowerCase()
  if (!cut) return null
  if (cut === '16x9' || cut === 'landscape') return 'landscape'
  if (cut === '9x16' || cut === 'vertical') return 'vertical'
  return 'square'
}

function versionOf(name: string): Version {
  const tag = TAKE_TAG.exec(name.replace(/\.\w+$/, '').replace(CUT_SUFFIX, ''))?.[1].toLowerCase()
  return tag === 'on-camera' ? 'camera' : tag === 'my-voice' ? 'voice' : 'original'
}

function versionsOf(video: { cuts: Cut[] }) {
  return VERSION_ORDER.filter((version) => video.cuts.some((cut) => cut.version === version))
}

/** "16:9", or "On camera 16:9" when the video has more than one version. */
function cutLabel(cut: Cut, video: { cuts: Cut[] }) {
  const shape = cut.shape ? SHAPE_LABEL[cut.shape] : ''
  if (versionsOf(video).length < 2) return shape || cut.name
  return `${VERSION_LABEL[cut.version]}${shape ? ` ${shape}` : ''}`
}

function readable(name: string) {
  const base = name.replace(/\.\w+$/, '').replace(CUT_SUFFIX, '').replace(TAKE_TAG, '').replace(/[-_]+/g, ' ').trim()
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : name
}

/** Files that differ only by their cut suffix (-16x9, -9x16) or their take tag (-on-camera, -my-voice) are one video. */
function groupVideos(items: LibraryItem[], measured: Record<string, Shape>, posts: Post[]): Video[] {
  const groups = new Map<string, Video>()
  for (const item of items) {
    const key = item.name.replace(/\.\w+$/, '').replace(CUT_SUFFIX, '').replace(TAKE_TAG, '').toLowerCase() || item.id
    const cut: Cut = { ...item, shape: measured[item.id] || shapeFromName(item.name), version: versionOf(item.name) }
    const found = groups.get(key)
    if (found) {
      found.cuts.push(cut)
      if (item.createdAt > found.createdAt) found.createdAt = item.createdAt
      if (!found.note && item.prompt) found.note = item.prompt
      if (item.title && !found.cuts.some((other) => other !== cut && other.title)) found.title = item.title
    } else {
      groups.set(key, { key, title: item.title || readable(item.name), note: item.prompt || '', cuts: [cut], createdAt: item.createdAt, source: item.source || 'upload', posts: [] })
    }
  }
  const order: Record<string, number> = { landscape: 0, vertical: 1, square: 2 }
  // A video is posted when a post was made from one of its files, or was linked to it by hand.
  for (const video of groups.values()) {
    const ids = new Set(video.cuts.map((cut) => cut.id))
    const linked = new Set(video.cuts.flatMap((cut) => cut.postIds || []))
    video.posts = posts.filter((post) => (post.mediaId && ids.has(post.mediaId)) || linked.has(post.id))
  }
  for (const video of groups.values()) {
    video.cuts.sort((a, b) => VERSION_ORDER.indexOf(a.version) - VERSION_ORDER.indexOf(b.version) || (order[a.shape || 'landscape'] ?? 0) - (order[b.shape || 'landscape'] ?? 0))
    // The card is labelled like the version it shows first.
    video.source = video.cuts[0].source || 'upload'
  }
  return [...groups.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export function VideosPage() {
  const { guest, health, canManage } = useAppState()
  const fileRef = useRef<HTMLInputElement>(null)
  const [items, setItems] = useState<LibraryItem[] | null>(null)
  const [measured, setMeasured] = useState<Record<string, Shape>>({})
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [uploading, setUploading] = useState(false)
  const [playing, setPlaying] = useState<{ video: Video; cut: Cut } | null>(null)
  const [posts, setPosts] = useState<Post[]>([])
  const [status, setStatus] = useState<Status>('all')
  const [recording, setRecording] = useState<{ video: Video; cut: Cut } | null>(null)
  const [linking, setLinking] = useState<Video | null>(null)
  const [linked, setLinked] = useState<Set<string>>(new Set())
  const [removing, setRemoving] = useState<{ video: Video; cut: Cut } | null>(null)
  const [working, setWorking] = useState(false)
  const [renaming, setRenaming] = useState<Video | null>(null)
  const [newTitle, setNewTitle] = useState('')
  const maxMb = health?.maxUploadMb ?? 200

  function load() {
    return api<{ media: LibraryItem[] }>('/api/media')
      .then(({ media }) => setItems(media))
      .catch((err) => {
        setItems([])
        if (!guest) toast.error((err as Error).message)
      })
  }
  useEffect(() => {
    load()
    api<{ posts: Post[] }>('/api/posts')
      .then((data) => setPosts(data.posts || []))
      .catch(() => setPosts([]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const videos = useMemo(() => groupVideos(items || [], measured, posts), [items, measured, posts])
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return videos.filter((video) => {
      if (filter !== 'all' && !video.cuts.some((cut) => cut.shape === filter)) return false
      if (status !== 'all' && (status === 'posted') !== video.posts.length > 0) return false
      const text = `${video.title} ${video.note} ${video.cuts.map((cut) => cut.name).join(' ')}`.toLowerCase()
      return words.every((word) => text.includes(word))
    })
  }, [videos, query, filter, status])
  const totalBytes = useMemo(() => (items || []).reduce((sum, item) => sum + item.bytes, 0), [items])

  async function upload(file: File | null) {
    if (!file) return
    if (!/\.(mp4|mov|webm)$/i.test(file.name) && !/^video\/(mp4|quicktime|webm)$/.test(file.type)) return void toast.error('Use an mp4, mov, or webm file.')
    if (file.size > maxMb * 1024 * 1024) return void toast.error(`That video is over ${maxMb} MB.`)
    setUploading(true)
    try {
      await uploadMedia(file)
      await load()
      toast.success('Added to your videos.')
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  function openLinking(video: Video) {
    setLinked(new Set(video.cuts.flatMap((cut) => cut.postIds || [])))
    setLinking(video)
  }

  async function saveLinks() {
    if (!linking) return
    setWorking(true)
    try {
      for (const cut of linking.cuts) await sendJson(`/api/media/${cut.id}`, 'PATCH', { postIds: [...linked] })
      await load()
      setLinking(null)
      toast.success('Posted status updated.')
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setWorking(false)
    }
  }

  async function saveTitle() {
    if (!renaming) return
    setWorking(true)
    try {
      for (const cut of renaming.cuts) await sendJson(`/api/media/${cut.id}`, 'PATCH', { title: newTitle })
      await load()
      setRenaming(null)
      toast.success(newTitle.trim() ? 'Title updated.' : 'Title cleared. The file name is shown again.')
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setWorking(false)
    }
  }

  // Hands the video to the Socialbrewery Chrome extension, which opens its side panel on the Post a
  // video form with this video picked. The extension marks the page when it is installed and pointed
  // at this address (see extension/public/bridge.js); nothing is posted by this click.
  function postWithExtension(video: Video, cut: Cut) {
    if (!document.documentElement.dataset.socialbreweryExtension) {
      return void toast.error('The Socialbrewery extension was not found here.', {
        description: `Open this page in Chrome with the extension installed, and set its server address (Settings in the side panel) to ${window.location.origin}.`,
      })
    }
    let answered = false
    const onResult = (event: Event) => {
      answered = true
      document.removeEventListener('socialbrewery:post-video-result', onResult)
      let result: { ok?: boolean; error?: string; closed?: boolean } = {}
      try {
        result = JSON.parse(String((event as CustomEvent).detail || '{}'))
      } catch {
        result = {}
      }
      if (!result.ok) toast.error(result.error || 'The extension could not take the video.')
      else if (result.closed) toast.success('Sent to the extension.', { description: 'Click the Socialbrewery icon in the toolbar to open it.' })
      else toast.success('Opened in the extension.', { description: 'Pick the networks there and start. You approve every publish.' })
    }
    document.addEventListener('socialbrewery:post-video-result', onResult)
    document.dispatchEvent(new CustomEvent('socialbrewery:post-video', { detail: JSON.stringify({ mediaId: cut.id, name: cut.name, title: video.title }) }))
    window.setTimeout(() => {
      if (answered) return
      document.removeEventListener('socialbrewery:post-video-result', onResult)
      toast.error('The extension did not answer. Reload this page and try again.')
    }, 4000)
  }

  async function remove(cuts: Cut[]) {
    setWorking(true)
    try {
      for (const cut of cuts) await sendJson(`/api/media/${cut.id}`, 'DELETE')
      toast.success(cuts.length > 1 ? `${cuts.length} files deleted.` : 'Video deleted.')
      setRemoving(null)
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      await load()
      setWorking(false)
    }
  }

  function measure(id: string, el: HTMLVideoElement) {
    if (!el.videoWidth || !el.videoHeight) return
    const ratio = el.videoWidth / el.videoHeight
    const shape: Shape = ratio > 1.1 ? 'landscape' : ratio < 0.9 ? 'vertical' : 'square'
    setMeasured((current) => (current[id] === shape ? current : { ...current, [id]: shape }))
  }

  const filters: { id: Filter; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'landscape', label: 'Landscape' },
    { id: 'vertical', label: 'Vertical' },
  ]

  const statuses: { id: Status; label: string }[] = [
    { id: 'all', label: 'Any status' },
    { id: 'posted', label: `Posted (${videos.filter((video) => video.posts.length).length})` },
    { id: 'unposted', label: `Not posted (${videos.filter((video) => !video.posts.length).length})` },
  ]

  return (
    <div>
      <PageHeader
        icon={Clapperboard}
        title="Videos"
        description={
          items && items.length
            ? `${videos.length} ${videos.length === 1 ? 'video' : 'videos'}, ${items.length} ${items.length === 1 ? 'file' : 'files'}, ${megabytes(totalBytes)}. Uploads, Video Studio renders, and generated clips.`
            : 'Every upload, Video Studio render, and generated clip in one place.'
        }
        actions={
          <>
            <input ref={fileRef} type="file" accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm" className="hidden" onChange={(e) => upload(e.target.files?.[0] || null)} />
            <Button onClick={() => fileRef.current?.click()} disabled={uploading || guest}>
              {uploading ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
              Upload video
            </Button>
          </>
        }
      />

      {items && items.length > 0 && (
        <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative sm:max-w-xs sm:flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search videos" aria-label="Search videos" className="pl-8" />
          </div>
          <div className="flex gap-1" role="group" aria-label="Filter by shape">
            {filters.map((option) => (
              <Button key={option.id} size="sm" variant={filter === option.id ? 'secondary' : 'ghost'} aria-pressed={filter === option.id} onClick={() => setFilter(option.id)}>
                {option.label}
              </Button>
            ))}
          </div>
          <div className="flex gap-1 sm:ml-auto" role="group" aria-label="Filter by posted status">
            {statuses.map((option) => (
              <Button key={option.id} size="sm" variant={status === option.id ? 'secondary' : 'ghost'} aria-pressed={status === option.id} onClick={() => setStatus(option.id)}>
                {option.label}
              </Button>
            ))}
          </div>
        </div>
      )}

      {!items ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="aspect-video rounded-xl" />
          ))}
        </div>
      ) : !items.length ? (
        <EmptyState
          icon={Clapperboard}
          title={guest ? 'Sign in to see your videos' : 'No videos yet'}
          action={
            !guest && (
              <Button onClick={() => fileRef.current?.click()}>
                <Upload className="size-4" />
                Upload video
              </Button>
            )
          }
        >
          Videos you upload, render in Video Studio, or generate with an assistant are kept here, ready to publish.
        </EmptyState>
      ) : !shown.length ? (
        <EmptyState icon={Search} title="No videos match">
          Try a different search or filter.
        </EmptyState>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((video) => (
            <VideoCard
              key={video.key}
              video={video}
              prefer={filter === 'all' ? null : filter}
              canDelete={canManage && !guest}
              readOnly={guest}
              onMeasure={measure}
              onPlay={(cut) => setPlaying({ video, cut })}
              onRecord={(cut) => setRecording({ video, cut })}
              onLink={() => openLinking(video)}
              onRename={() => (setNewTitle(video.title), setRenaming(video))}
              onExtension={(cut) => postWithExtension(video, cut)}
              onDelete={(cut) => setRemoving({ video, cut })}
            />
          ))}
        </div>
      )}

      <Dialog open={Boolean(playing)} onOpenChange={(open) => !open && setPlaying(null)}>
        <DialogContent className="sm:max-w-3xl">
          {playing && (
            <>
              <DialogHeader>
                <DialogTitle>{playing.video.title}</DialogTitle>
                <DialogDescription>
                  {playing.cut.name} · {megabytes(playing.cut.bytes)}
                </DialogDescription>
              </DialogHeader>
              <video key={playing.cut.id} src={mediaSrc(playing.cut.id)} controls autoPlay className="mx-auto max-h-[70vh] w-full rounded-xl border bg-black object-contain" />
              {playing.video.cuts.length > 1 && (
                <div className="flex justify-center gap-1">
                  {playing.video.cuts.map((cut) => (
                    <Button key={cut.id} size="sm" variant={cut.id === playing.cut.id ? 'secondary' : 'ghost'} onClick={() => setPlaying({ video: playing.video, cut })}>
                      {cutLabel(cut, playing.video)}
                    </Button>
                  ))}
                </div>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>

      {recording && (
        <VoiceRecorder
          title={recording.video.title}
          cuts={recording.video.cuts.filter((cut) => cut.version === recording.cut.version).map((cut) => ({ id: cut.id, name: cut.name, label: cut.shape ? SHAPE_LABEL[cut.shape] : cut.name, script: cut.script }))}
          cutId={recording.cut.id}
          canMerge={health?.voiceTrack !== false}
          onClose={() => (setRecording(null), void load())}
          onSaved={() => (setRecording(null), void load())}
        />
      )}

      <Dialog open={Boolean(linking)} onOpenChange={(open) => !open && !working && setLinking(null)}>
        <DialogContent className="sm:max-w-xl">
          {linking && (
            <>
              <DialogHeader>
                <DialogTitle>Where was this posted?</DialogTitle>
                <DialogDescription>
                  {linking.title}. Posts published from this page are linked on their own. Tick any others from your Posts list, such as ones made by an assistant.
                </DialogDescription>
              </DialogHeader>
              {posts.length ? (
                <ul className="max-h-[50vh] space-y-1 overflow-y-auto">
                  {posts.map((post) => {
                    const automatic = Boolean(post.mediaId && linking.cuts.some((cut) => cut.id === post.mediaId))
                    const network = networkById[postNetwork(post)]
                    return (
                      <li key={post.id}>
                        <label className="flex cursor-pointer items-start gap-2.5 rounded-lg px-2 py-1.5 text-sm hover:bg-muted">
                          <input
                            type="checkbox"
                            className="mt-1 size-4 accent-[var(--p1)]"
                            checked={automatic || linked.has(post.id)}
                            disabled={automatic}
                            onChange={(e) =>
                              setLinked((current) => {
                                const next = new Set(current)
                                if (e.target.checked) next.add(post.id)
                                else next.delete(post.id)
                                return next
                              })
                            }
                          />
                          <span className="min-w-0 flex-1">
                            <span className="line-clamp-2">{post.title || 'Untitled post'}</span>
                            <span className="text-xs text-muted-foreground">
                              {network?.name || postNetwork(post)} · {timeAgo(post.createdAt)}
                            </span>
                          </span>
                        </label>
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">There are no posts yet.</p>
              )}
              <DialogFooter>
                <Button variant="ghost" onClick={() => setLinking(null)} disabled={working}>
                  Cancel
                </Button>
                <Button onClick={saveLinks} disabled={working}>
                  {working && <Loader2 className="size-4 animate-spin" />}
                  Save
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(renaming)} onOpenChange={(open) => !open && !working && setRenaming(null)}>
        <DialogContent className="sm:max-w-md">
          {renaming && (
            <form
              className="contents"
              onSubmit={(e) => {
                e.preventDefault()
                void saveTitle()
              }}
            >
              <DialogHeader>
                <DialogTitle>Rename video</DialogTitle>
                <DialogDescription>
                  {renaming.cuts.length > 1 ? 'The title is shown for every cut of this video. ' : ''}File names stay as they are. Leave it empty to show the file name.
                </DialogDescription>
              </DialogHeader>
              <Input value={newTitle} maxLength={120} autoFocus aria-label="Video title" onChange={(e) => setNewTitle(e.target.value)} />
              <DialogFooter>
                <Button type="button" variant="ghost" onClick={() => setRenaming(null)} disabled={working}>
                  Cancel
                </Button>
                <Button type="submit" disabled={working}>
                  {working && <Loader2 className="size-4 animate-spin" />}
                  Save
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={Boolean(removing)} onOpenChange={(open) => !open && !working && setRemoving(null)}>
        <AlertDialogContent>
          {removing && (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete {removing.video.title}?</AlertDialogTitle>
                <AlertDialogDescription>
                  {removing.video.cuts.length > 1
                    ? `This video has ${removing.video.cuts.length} files (${removing.video.cuts.map((cut) => cutLabel(cut, removing.video)).join(', ')}). `
                    : ''}
                  Deleted files cannot be brought back.
                  {removing.video.posts.length > 0 ? ' Posts already published stay on their networks and in your Posts list.' : ''}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={working}>Cancel</AlertDialogCancel>
                {removing.video.cuts.length > 1 && (
                  <Button variant="outline" disabled={working} onClick={() => remove([removing.cut])}>
                    Delete only {cutLabel(removing.cut, removing.video)}
                  </Button>
                )}
                <AlertDialogAction
                  variant="destructive"
                  disabled={working}
                  onClick={(e) => {
                    e.preventDefault()
                    void remove(removing.video.cuts)
                  }}
                >
                  {working && <Loader2 className="size-4 animate-spin" />}
                  {removing.video.cuts.length > 1 ? 'Delete all files' : 'Delete'}
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function PostedStatus({ posts }: { posts: Post[] }) {
  if (!posts.length) return <Badge variant="outline">Not posted</Badge>
  // One chip per network, linking to the newest post there.
  const byNetwork = new Map<string, Post>()
  for (const post of posts) if (!byNetwork.has(postNetwork(post))) byNetwork.set(postNetwork(post), post)
  return (
    <span className="flex flex-wrap items-center gap-1">
      <span className="inline-flex items-center gap-1 rounded-full bg-p3-soft px-2 py-0.5 font-medium text-p3-ink">
        <CheckCircle2 className="size-3" />
        Posted
      </span>
      {[...byNetwork].map(([id, post]) => {
        const network = networkById[id as keyof typeof networkById]
        const Icon = network?.icon
        const href = safeLink(post.url)
        const label = `${network?.name || id}, ${timeAgo(post.createdAt)}`
        const chip = (
          <>
            {Icon && <Icon className="size-3" />}
            {network?.name || id}
          </>
        )
        return href ? (
          <a key={id} href={href} target="_blank" rel="noreferrer" title={label} className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 hover:bg-muted">
            {chip}
          </a>
        ) : (
          <span key={id} title={label} className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5">
            {chip}
          </span>
        )
      })}
    </span>
  )
}

function VideoCard({
  video,
  prefer,
  canDelete,
  readOnly,
  onMeasure,
  onPlay,
  onRecord,
  onLink,
  onRename,
  onExtension,
  onDelete,
}: {
  video: Video
  prefer: Shape | null
  canDelete: boolean
  readOnly: boolean
  onMeasure: (id: string, el: HTMLVideoElement) => void
  onPlay: (cut: Cut) => void
  onRecord: (cut: Cut) => void
  onLink: () => void
  onRename: () => void
  onExtension: (cut: Cut) => void
  onDelete: (cut: Cut) => void
}) {
  const [chosen, setChosen] = useState<string | null>(null)
  // Cuts are sorted with the newest kind of take first, so that version is what the card opens on.
  const cut = video.cuts.find((c) => c.id === chosen) || (prefer && video.cuts.find((c) => c.shape === prefer)) || video.cuts[0]
  const versions = versionsOf(video)
  const chip = (on: boolean) =>
    cn('rounded-md border px-1.5 py-0.5 text-[11px] transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', on ? 'border-transparent bg-secondary text-secondary-foreground' : 'hover:bg-muted')
  const posted = video.posts.length > 0
  return (
    <article className="flex flex-col overflow-hidden rounded-xl border bg-card">
      <button
        type="button"
        onClick={() => onPlay(cut)}
        aria-label={`Play ${video.title}`}
        className="group relative flex aspect-video items-center justify-center bg-black focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        {/* #t=2 makes the browser show a frame from two seconds in as the poster. */}
        <video
          key={cut.id}
          src={`${mediaSrc(cut.id)}#t=2`}
          preload="metadata"
          muted
          playsInline
          tabIndex={-1}
          onLoadedMetadata={(e) => onMeasure(cut.id, e.currentTarget)}
          className="pointer-events-none h-full w-full object-contain"
        />
        <span className="absolute flex size-11 items-center justify-center rounded-full bg-background/90 text-foreground shadow-sm transition-transform group-hover:scale-105">
          <Play className="size-5 translate-x-px" />
        </span>
      </button>
      <div className="flex flex-1 flex-col gap-2 p-3">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-medium" title={video.title}>
            {video.title}
          </h2>
          {video.note && <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{video.note}</p>}
        </div>
        {versions.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground" role="group" aria-label="Version">
            {versions.map((version) => {
              // Switching version keeps the shape being looked at when that version has it.
              const target = video.cuts.find((c) => c.version === version && c.shape === cut.shape) || video.cuts.find((c) => c.version === version)
              return (
                <button key={version} type="button" onClick={() => target && setChosen(target.id)} aria-pressed={version === cut.version} className={chip(version === cut.version)}>
                  {VERSION_LABEL[version]}
                </button>
              )
            })}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          {video.cuts
            .filter((c) => c.version === cut.version)
            .map((c) => (
              <button key={c.id} type="button" onClick={() => setChosen(c.id)} aria-pressed={c.id === cut.id} title={`${c.name} · ${megabytes(c.bytes)}`} className={cn(chip(c.id === cut.id), 'font-mono')}>
                {c.shape ? SHAPE_LABEL[c.shape] : 'Video'}
              </button>
            ))}
          <Badge variant="outline">{SOURCE_LABEL[cut.source || video.source] || cut.source || video.source}</Badge>
          <span className="ml-auto whitespace-nowrap">{timeAgo(video.createdAt)}</span>
        </div>
        <div className="text-xs text-muted-foreground">
          <PostedStatus posts={video.posts} />
        </div>
        <div className="mt-auto flex items-center gap-2 pt-1">
          {/* Already posted: no Publish or Extension button. Posting again is in the menu. */}
          {!posted && (
            <Button asChild size="sm" className="flex-1">
              <Link to={`/publish?media=${cut.id}`}>
                <Send className="size-4" />
                Publish
              </Link>
            </Button>
          )}
          {!readOnly && !posted && (
            <Button size="sm" variant="outline" onClick={() => onExtension(cut)} title="Post it from your own tabs with the Socialbrewery Chrome extension">
              <PanelRight className="size-4" />
              Extension
            </Button>
          )}
          <Button asChild size="icon-sm" variant="outline" className={cn(posted && 'ml-auto')}>
            <a href={mediaSrc(cut.id)} download={cut.name} aria-label={`Download ${cut.name}`} title={`Download ${cut.name} · ${megabytes(cut.bytes)}`}>
              <Download className="size-4" />
            </a>
          </Button>
          {!readOnly && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon-sm" variant="ghost" aria-label={`More actions for ${video.title}`}>
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {posted && (
                  <>
                    <DropdownMenuItem asChild>
                      <Link to={`/publish?media=${cut.id}`}>
                        <Send />
                        Publish again
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => onExtension(cut)}>
                      <PanelRight />
                      Post again with the extension
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                  </>
                )}
                <DropdownMenuItem onSelect={onRename}>
                  <Pencil />
                  Rename
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onRecord(cut)}>
                  <Mic />
                  Record voice or camera
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onLink}>
                  <Link2 />
                  Mark where it was posted
                </DropdownMenuItem>
                {canDelete && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onSelect={() => onDelete(cut)}>
                      <Trash2 />
                      Delete
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
    </article>
  )
}
