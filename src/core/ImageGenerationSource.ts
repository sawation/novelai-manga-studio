import type { GenerationRequest } from './GenerationProvider'
import { editingSize, inpaintGeometry, paintRectangle, pngBase64, pngBlob, selectionBounds, surface, usingImage,
  compositePixels, type InpaintGeometry } from './Inpaint'
import { matchInpaintColors, noMatching, type ColorOptions } from './InpaintColor'
import { compareInpaintCore } from './InpaintDiagnostics'
import { blendPresets, prepareInpaintMasks, type MaskOptions } from './InpaintMasks'
import type { Rect } from './PanelLayoutEngine'
import type { Asset } from './model'
import { blobDataUrl, imageFromUrl, projectStorage } from './ProjectStorage'

export interface PreparedSource {
  image?: string
  mask?: string
  local?: {
    source: Blob; originalMask: Blob; expandedMask: Blob; blendMask: Blob; apiMask: Blob; apiImage: Blob
    geometry: InpaintGeometry; selection: Rect; work: { width: number; height: number }
  }
}

function fillPadding(context: CanvasRenderingContext2D, frame: Rect) {
  const { canvas } = context
  const { x, y, width, height } = frame
  const right = canvas.width - x - width, bottom = canvas.height - y - height
  context.save()
  context.imageSmoothingEnabled = false
  if (x) context.drawImage(canvas, x, y, 1, height, 0, y, x, height)
  if (right) context.drawImage(canvas, x + width - 1, y, 1, height, x + width, y, right, height)
  if (y) context.drawImage(canvas, 0, y, canvas.width, 1, 0, 0, canvas.width, y)
  if (bottom) context.drawImage(canvas, 0, y + height - 1, canvas.width, 1, 0, y + height, canvas.width, bottom)
  context.restore()
}

export async function prepareInpaintSource(asset: Asset, mask: HTMLCanvasElement, width: number, height: number,
  options: MaskOptions = blendPresets.precise, geometry = inpaintGeometry(asset, { width, height })): Promise<PreparedSource> {
  const selection = selectionBounds(mask.getContext('2d')!)
  if (!selection) throw new Error('请先画出重绘选区')
  const masks = prepareInpaintMasks(mask, geometry, options)
  const work = { width: mask.width, height: mask.height }
  const { canvas, context } = surface(width, height)
  try {
    const { frame, crop } = geometry
    await usingImage(asset.blob, source => {
      context.drawImage(source, crop.x, crop.y, crop.width, crop.height, frame.x, frame.y, frame.width, frame.height)
      fillPadding(context, frame)
    })
    const [originalMask, expandedMask, blendMask, apiMask, apiImage] = await Promise.all(
      [mask, masks.expanded, masks.blend, masks.api, canvas].map(pngBlob),
    )
    const toBase64 = async (blob: Blob) => (await blobDataUrl(blob)).split(',')[1]!
    const [image, sentMask] = await Promise.all([toBase64(apiImage!), toBase64(apiMask!)])
    return { image, mask: sentMask, local: { source: asset.blob, originalMask: originalMask!, expandedMask: expandedMask!,
      blendMask: blendMask!, apiMask: apiMask!, apiImage: apiImage!, geometry, selection, work } }
  } finally {
    for (const transient of [canvas, masks.expanded, masks.blend, masks.api]) transient.width = transient.height = 1
  }
}

export async function prepareImageSource(request: GenerationRequest): Promise<PreparedSource | undefined> {
  const { imageMode, width, height, mask } = request.settings
  if (imageMode === 'text') return
  const asset = request.sourceAssetId && await projectStorage.asset(request.sourceAssetId)
  if (!asset) throw new Error('请先为当前格选择一张候选图作为底图')
  if (imageMode === 'infill') {
    const size = editingSize(asset)
    const { canvas, context } = surface(size.width, size.height)
    paintRectangle(context, mask, size)
    try { return await prepareInpaintSource(asset, canvas, width, height) }
    finally { canvas.width = canvas.height = 1 }
  }
  const { canvas, context } = surface(width, height)
  try {
    await usingImage(asset.blob, source => { context.drawImage(source, 0, 0, width, height) })
    return { image: pngBase64(canvas) }
  } finally { canvas.width = canvas.height = 1 }
}

export interface InpaintTrace {
  raw: (image: Blob) => void
  aligned: (image: Blob) => void
  responseSize?: (size: { width: number; height: number }) => void
  matched?: (image: Blob) => void
  blendOnly?: (image: Blob) => void
  metrics?: (results: ReturnType<typeof compareInpaintCore> & { colorSamples: number }) => void
}

async function exactPngPixels(blob: Blob, width: number, height: number) {
  if (blob.type !== 'image/png') return
  const { decode } = await import('fast-png')
  try {
    const png = decode(await blob.arrayBuffer())
    if (png.width !== width || png.height !== height || png.depth !== 8 || png.channels !== 4 || png.iccEmbeddedProfile) return
    return new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.length)
  } catch { return undefined } // Let the browser decode other PNG representations.
}

async function inspectAligned(aligned: ReturnType<typeof surface>, original: HTMLImageElement, mask: HTMLImageElement,
  data: NonNullable<PreparedSource['local']>, matching: ColorOptions, trace?: InpaintTrace) {
  const match = matching.color !== 'off' || matching.environment !== 'off'
  if (!match && !trace?.metrics && !trace?.blendOnly) return
  const { width, height } = aligned.canvas
  const { crop, source } = data.geometry
  const scratch = surface(width, height)
  const pixels = (image: CanvasImageSource, x: number, y: number, w: number, h: number) => {
    scratch.context.clearRect(0, 0, width, height)
    scratch.context.drawImage(image, x, y, w, h, 0, 0, width, height)
    return scratch.context.getImageData(0, 0, width, height)
  }
  const readMask = (image: HTMLImageElement) => {
    const sx = image.naturalWidth / source.width, sy = image.naturalHeight / source.height
    return pixels(image, crop.x * sx, crop.y * sy, crop.width * sx, crop.height * sy).data
  }
  try {
    const base = pixels(original, crop.x, crop.y, crop.width, crop.height).data
    const core = await usingImage(data.originalMask, readMask)
    const raw = aligned.context.getImageData(0, 0, width, height)
    const coverage = trace?.metrics || trace?.blendOnly ? readMask(mask) : undefined
    const rawCopy = trace?.metrics && match ? new Uint8ClampedArray(raw.data) : raw.data
    if (trace?.blendOnly && coverage) {
      const before = scratch.context.createImageData(width, height)
      before.data.set(base)
      compositePixels(before.data, raw.data, coverage, true)
      scratch.context.putImageData(before, 0, 0)
      trace.blendOnly(await pngBlob(scratch.canvas))
    }
    let colorSamples = 0
    if (match) {
      const expanded = await usingImage(data.expandedMask, readMask)
      colorSamples = matchInpaintColors(base, raw.data, core, expanded, width, matching)
      if (colorSamples) aligned.context.putImageData(raw, 0, 0)
      if (trace?.matched) trace.matched(await pngBlob(aligned.canvas))
    }
    if (trace?.metrics && coverage) {
      const final = new Uint8ClampedArray(base)
      compositePixels(final, raw.data, coverage, true)
      trace.metrics({ ...compareInpaintCore(base, rawCopy, final, core), colorSamples })
    }
  } finally { scratch.canvas.width = scratch.canvas.height = 1 }
}

export async function compositeInpaint(image: Blob, source: PreparedSource, width: number, height: number, trace?: InpaintTrace,
  matching: ColorOptions = noMatching) {
  const local = source.local
  if (!local) throw new Error('缺少局部重绘的原图和合成蒙版')
  trace?.raw(image)
  const urls = [local.source, image, local.blendMask].map(blob => URL.createObjectURL(blob))
  try {
    const [original, redraw, mask] = await Promise.all(urls.map(imageFromUrl)) as
      [HTMLImageElement, HTMLImageElement, HTMLImageElement]
    const { frame, api, crop } = local.geometry
    trace?.responseSize?.({ width: redraw.naturalWidth, height: redraw.naturalHeight })
    if (width !== api.width || height !== api.height || redraw.naturalWidth !== width || redraw.naturalHeight !== height) {
      throw new Error('重绘返回尺寸与请求底图不一致')
    }
    const { naturalWidth: w, naturalHeight: h } = original
    const aligned = surface(frame.width, frame.height)
    const strip = surface(w, Math.min(h, 128))
    let output: ReturnType<typeof surface> | undefined
    try {
      aligned.context.imageSmoothingEnabled = false
      aligned.context.drawImage(redraw, frame.x, frame.y, frame.width, frame.height, 0, 0, frame.width, frame.height)
      if (trace) trace.aligned(await pngBlob(aligned.canvas))
      await inspectAligned(aligned, original, mask, local, matching, trace)
      const pixels = await exactPngPixels(local.source, w, h)
      if (!pixels) {
        output = surface(w, h)
        output.context.drawImage(original, 0, 0)
      }
      for (let top = crop.y; top < crop.y + crop.height; top += strip.canvas.height) {
        const rows = Math.min(crop.y + crop.height - top, strip.canvas.height)
        const ctx = strip.context
        ctx.clearRect(0, 0, w, rows)
        ctx.drawImage(mask, 0, -top, w, h)
        const coverage = ctx.getImageData(0, 0, w, rows)
        if (!coverage.data.some((value, i) => i % 4 === 3 && value)) continue
        ctx.clearRect(0, 0, w, rows)
        ctx.drawImage(aligned.canvas, crop.x, crop.y - top, crop.width, crop.height)
        // Do not paste any interpolation spillage outside the crop.
        if (crop.x) for (let row = 0; row < rows; row++) coverage.data.fill(0, row * w * 4, (row * w + crop.x) * 4)
        if (crop.x + crop.width < w) for (let row = 0; row < rows; row++) {
          coverage.data.fill(0, (row * w + crop.x + crop.width) * 4, (row + 1) * w * 4)
        }
        const replacement = ctx.getImageData(0, 0, w, rows)
        if (pixels) {
          compositePixels(pixels.subarray(top * w * 4, (top + rows) * w * 4), replacement.data, coverage.data, true)
        } else if (output) {
          const base = output.context.getImageData(0, top, w, rows)
          compositePixels(base.data, replacement.data, coverage.data, true)
          output.context.putImageData(base, 0, top)
        }
      }
      if (output) return await pngBlob(output.canvas)
      const { encode } = await import('fast-png')
      const bytes = encode({ width: w, height: h, data: pixels!, channels: 4 }, { zlib: { level: 1 } })
      return new Blob([Uint8Array.from(bytes)], { type: 'image/png' })
    } finally {
      if (output) output.canvas.width = output.canvas.height = 1
      strip.canvas.width = strip.canvas.height = 1
      aligned.canvas.width = aligned.canvas.height = 1
    }
  } finally { for (const url of urls) URL.revokeObjectURL(url) }
}
