// Draws the camera picture for a recorded take: mirrored like a mirror, with an optional look (black
// and white, warm, cool) and an optional background effect (blurred, or replaced by a plain color).
// Background effects need to know which pixels are the person. That comes from MediaPipe's selfie
// segmenter (Apache-2.0), which runs in the browser: nothing from the camera leaves the device. Its
// code is bundled as a lazy chunk; its WebAssembly runtime and model are downloaded at pinned versions
// the first time a background effect is switched on, and are never bundled.
import type { ImageSegmenter } from '@mediapipe/tasks-vision'

export type Backdrop = 'none' | 'blur' | 'color'
export type Look = 'none' | 'mono' | 'warm' | 'cool'
export type CameraStyle = { backdrop: Backdrop; color: string; look: Look }

export const LOOKS: { id: Look; label: string; filter: string }[] = [
  { id: 'none', label: 'Natural', filter: 'none' },
  { id: 'mono', label: 'Black and white', filter: 'grayscale(1) contrast(1.08)' },
  { id: 'warm', label: 'Warm', filter: 'sepia(0.28) saturate(1.25) brightness(1.03)' },
  { id: 'cool', label: 'Cool', filter: 'saturate(0.9) hue-rotate(-12deg) brightness(1.04) contrast(1.04)' },
]

const WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm'
const MODEL = 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite'

let loading: Promise<ImageSegmenter> | null = null

/** The person segmenter, loaded once. Tries the graphics card first, then plain WebAssembly. */
export function loadSegmenter(): Promise<ImageSegmenter> {
  loading ??= (async () => {
    const { FilesetResolver, ImageSegmenter } = await import('@mediapipe/tasks-vision')
    const files = await FilesetResolver.forVisionTasks(WASM)
    const make = (delegate: 'GPU' | 'CPU') =>
      ImageSegmenter.createFromOptions(files, {
        baseOptions: { modelAssetPath: MODEL, delegate },
        runningMode: 'VIDEO',
        outputCategoryMask: false,
        outputConfidenceMasks: true,
      })
    return make('GPU').catch(() => make('CPU'))
  })()
  loading.catch(() => (loading = null))
  return loading
}

export class CameraPainter {
  private person = document.createElement('canvas')
  private mask = document.createElement('canvas')
  private pixels: ImageData | null = null
  private last = 0
  segmenter: ImageSegmenter | null = null

  /** Paint one frame of `video` onto `canvas`. Returns false when there was nothing to draw yet. */
  paint(canvas: HTMLCanvasElement, video: HTMLVideoElement, style: CameraStyle): boolean {
    if (!video.videoWidth || !video.videoHeight) return false
    const height = Math.min(540, video.videoHeight)
    const width = Math.round((video.videoWidth / video.videoHeight) * height)
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return false
    const look = LOOKS.find((item) => item.id === style.look)?.filter || 'none'
    ctx.save()
    ctx.translate(width, 0)
    ctx.scale(-1, 1)
    const cut = style.backdrop !== 'none' && this.segmenter ? this.cutOut(video, width, height, look) : false
    if (!cut) {
      ctx.filter = look
      ctx.drawImage(video, 0, 0, width, height)
    } else {
      if (style.backdrop === 'blur') {
        // Drawn a little oversized so the blur has picture to pull from at the edges.
        ctx.filter = look === 'none' ? 'blur(16px)' : `blur(16px) ${look}`
        ctx.drawImage(video, -24, -24, width + 48, height + 48)
      } else {
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.fillStyle = style.color
        ctx.fillRect(0, 0, width, height)
        ctx.translate(width, 0)
        ctx.scale(-1, 1)
      }
      ctx.filter = 'none'
      ctx.drawImage(this.person, 0, 0, width, height)
    }
    ctx.restore()
    return true
  }

  /** Leaves just the person (with the look applied) on `this.person`. False if the model gave nothing. */
  private cutOut(video: HTMLVideoElement, width: number, height: number, look: string): boolean {
    const segmenter = this.segmenter
    if (!segmenter) return false
    // The model wants strictly rising timestamps.
    this.last = Math.max(this.last + 1, performance.now())
    let ok = false
    try {
      const result = segmenter.segmentForVideo(video, this.last)
      // One mask means "how likely is this pixel the person"; with more, the person is the last class.
      const confidence = result.confidenceMasks?.[result.confidenceMasks.length - 1]
      if (confidence) {
        const values = confidence.getAsFloat32Array()
        const { width: mw, height: mh } = confidence
        if (!this.pixels || this.pixels.width !== mw || this.pixels.height !== mh) {
          this.pixels = new ImageData(mw, mh)
          this.mask.width = mw
          this.mask.height = mh
        }
        const data = this.pixels.data
        // Confidence that a pixel is the person becomes opacity, with a soft step around one half.
        for (let i = 0; i < values.length; i += 1) data[i * 4 + 3] = Math.max(0, Math.min(255, (values[i] - 0.3) * 640))
        this.mask.getContext('2d')?.putImageData(this.pixels, 0, 0)
        ok = true
      }
      result.close()
    } catch {
      return false
    }
    if (!ok) return false
    if (this.person.width !== width || this.person.height !== height) {
      this.person.width = width
      this.person.height = height
    }
    const ctx = this.person.getContext('2d')
    if (!ctx) return false
    ctx.globalCompositeOperation = 'copy'
    ctx.filter = look
    ctx.drawImage(video, 0, 0, width, height)
    ctx.globalCompositeOperation = 'destination-in'
    ctx.filter = 'blur(3px)'
    ctx.drawImage(this.mask, 0, 0, width, height)
    ctx.globalCompositeOperation = 'source-over'
    ctx.filter = 'none'
    return true
  }
}
