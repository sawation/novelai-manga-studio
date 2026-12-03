import { clamp, type Point, type Rect } from './PanelLayoutEngine'
import { models, type GenerationSettings } from './model'
import type { GenerationRequest } from './GenerationProvider'
import { imageFromUrl } from './ProjectStorage'

export interface Size { width: number; height: number }
export interface InpaintGeometry { source: Size; api: Size; frame: Rect; crop: Rect }
export const contextRanges = { small: '小', medium: '中', large: '大（整图）' } as const
export type ContextRange = keyof typeof contextRanges
export interface SelectionTransform { x: number; y: number; angle: number; scale: number; flip: boolean }
export const identityTransform = (): SelectionTransform => ({ x: 0, y: 0, angle: 0, scale: 1, flip: false })

export function editingSize(size: Size): Size {
  const ratio = Math.min(1, 1600 / Math.max(size.width, size.height))
  return { width: Math.max(1, Math.round(size.width * ratio)), height: Math.max(1, Math.round(size.height * ratio)) }
}

export function inpaintSize(size: Size): Size {
  const work = editingSize(size)
  const dimension = (value: number) => Math.max(64, Math.ceil(value / 64) * 64)
  return { width: dimension(work.width), height: dimension(work.height) }
}

export function containFrame(source: Size, target: Size): Rect {
  const scale = Math.min(target.width / source.width, target.height / source.height)
  const width = Math.max(1, Math.round(source.width * scale))
  const height = Math.max(1, Math.round(source.height * scale))
  return { x: Math.floor((target.width - width) / 2), y: Math.floor((target.height - height) / 2), width, height }
}

export function inpaintGeometry(source: Size, api = inpaintSize(source),
  crop: Rect = { x: 0, y: 0, width: source.width, height: source.height }): InpaintGeometry {
  return { source: { width: source.width, height: source.height }, api, frame: containFrame(crop, api), crop }
}

export function contextGeometry(source: Size, work: Size, selection: Rect, expansion: number, range: ContextRange) {
  if (range === 'large') return inpaintGeometry(source)
  // Pixel bounds are rounded outward once. A single crop is then reused by all stages.
  const margin = Math.ceil(Math.max(selection.width, selection.height) * (range === 'small' ? .25 : .75))
  const padding = expansion + Math.max(24, margin)
  const left = Math.max(0, Math.floor((selection.x - padding) * source.width / work.width))
  const top = Math.max(0, Math.floor((selection.y - padding) * source.height / work.height))
  const right = Math.min(source.width, Math.ceil((selection.x + selection.width + padding) * source.width / work.width))
  const bottom = Math.min(source.height, Math.ceil((selection.y + selection.height + padding) * source.height / work.height))
  const crop = { x: left, y: top, width: right - left, height: bottom - top }
  return inpaintGeometry(source, inpaintSize(crop), crop)
}

export function inpaintRequest(base: GenerationSettings, sourceAssetId: string, size: Size, positive: string,
  negative: string, strength: number, subject?: { text: string; center: Point }, geometry = inpaintGeometry(size)): GenerationRequest {
  const { api: target, frame, crop, source } = geometry
  const characters = subject?.text.trim() ? [{
    positive: subject.text, negative: '',
    center: {
      x: (frame.x + (subject.center.x * source.width - crop.x) / crop.width * frame.width) / target.width,
      y: (frame.y + (subject.center.y * source.height - crop.y) / crop.height * frame.height) / target.height,
    },
  }] : []
  if (characters.some(({ center }) => center.x < frame.x / target.width || center.x > (frame.x + frame.width) / target.width
    || center.y < frame.y / target.height || center.y > (frame.y + frame.height) / target.height)) {
    throw new Error('本次角色坐标超出参考范围，请调整坐标或增大上下文')
  }
  return { positive, negative, characters, sourceAssetId, settings: {
    ...base, ...target, model: models[0], provider: 'novelai', imageMode: 'infill', imageStrength: strength, fitFrame: false,
    useCoordinates: characters.length > 0, qualityPreset: 'none', negativePreset: 'none', samples: 1, transparency: false,
  } }
}

export function surface(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法建立图片编辑画布')
  return { canvas, context }
}

export function pngBlob(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => canvas.toBlob(blob =>
    blob ? resolve(blob) : reject(new Error('无法编码编辑结果')), 'image/png'))
}

export function pngBase64(canvas: HTMLCanvasElement) {
  const png = canvas.toDataURL('image/png').split(',')[1]
  if (!png) throw new Error('无法编码图片或蒙版')
  return png
}

export async function usingImage<T>(blob: Blob, use: (image: HTMLImageElement) => T | Promise<T>): Promise<T> {
  const url = URL.createObjectURL(blob)
  try { return await use(await imageFromUrl(url)) } finally { URL.revokeObjectURL(url) }
}

export function paintRectangle(context: CanvasRenderingContext2D, selection: Rect & { rotation?: number }, size: Size) {
  const { x, y, width, height, rotation = 0 } = selection
  context.save()
  context.translate((x + width / 2) * size.width, (y + height / 2) * size.height)
  context.rotate(rotation * Math.PI / 180)
  context.fillStyle = '#fff'
  context.fillRect(-width * size.width / 2, -height * size.height / 2, width * size.width, height * size.height)
  context.restore()
}

export function selectionBounds(context: CanvasRenderingContext2D): Rect | undefined {
  const { width, height } = context.canvas
  const { data } = context.getImageData(0, 0, width, height)
  let left = width, top = height, right = -1, bottom = -1
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!data[(y * width + x) * 4 + 3]) continue
    left = Math.min(x, left)
    top = Math.min(y, top)
    right = Math.max(x, right)
    bottom = Math.max(y, bottom)
  }
  return right < 0 ? undefined : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
}

export function refineMask(context: CanvasRenderingContext2D, action: 'grow' | 'shrink' | 'invert', radius: number) {
  const { width, height } = context.canvas
  const image = context.getImageData(0, 0, width, height)
  const alpha = new Uint8Array(width * height)
  for (let i = 0; i < alpha.length; i++) alpha[i] = image.data[i * 4 + 3]!
  let adjusted = alpha
  if (action !== 'invert') {
    const grow = action === 'grow'
    function pass(input: Uint8Array, horizontal: boolean) {
      const output = new Uint8Array(input.length)
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const axis = horizontal ? x : y
        const limit = horizontal ? width : height
        if (!grow && (axis < radius || axis + radius >= limit)) continue
        let value = grow ? 0 : 255
        for (let offset = Math.max(0, axis - radius); offset <= Math.min(limit - 1, axis + radius); offset++) {
          const item = input[horizontal ? y * width + offset : offset * width + x]!
          value = grow ? Math.max(value, item) : Math.min(value, item)
          if (value === (grow ? 255 : 0)) break
        }
        output[y * width + x] = value
      }
      return output
    }
    adjusted = pass(pass(alpha, true), false)
  }
  for (let i = 0; i < alpha.length; i++) {
    const index = i * 4
    image.data[index] = image.data[index + 1] = image.data[index + 2] = 255
    image.data[index + 3] = action === 'invert' ? 255 - alpha[i]! : adjusted[i]!
  }
  context.putImageData(image, 0, 0)
}

export function drawSelection(target: CanvasRenderingContext2D, original: CanvasImageSource, mask: CanvasImageSource,
  size: Size, center: Point, transform: SelectionTransform | undefined) {
  const { width, height } = size
  target.drawImage(original, 0, 0, width, height)
  target.save()
  target.globalCompositeOperation = 'destination-out'
  target.drawImage(mask, 0, 0, width, height)
  target.restore()
  if (!transform) return
  const object = surface(width, height)
  object.context.drawImage(original, 0, 0, width, height)
  object.context.globalCompositeOperation = 'destination-in'
  object.context.drawImage(mask, 0, 0, width, height)
  drawTransformedSelection(target, object.canvas, size, center, transform)
}

export function drawTransformedSelection(target: CanvasRenderingContext2D, object: CanvasImageSource,
  { width, height }: Size, center: Point, transform: SelectionTransform) {
  target.save()
  target.translate((center.x + transform.x) * width, (center.y + transform.y) * height)
  target.rotate(transform.angle * Math.PI / 180)
  target.scale((transform.flip ? -1 : 1) * transform.scale, transform.scale)
  target.drawImage(object, -center.x * width, -center.y * height)
  target.restore()
}

const linearColors = Float64Array.from({ length: 256 }, (_, byte) => {
  const x = byte / 255
  return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4
})
const fromLinear = (x: number) => 255 * (x <= .0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - .055)

export function compositePixels(base: Uint8ClampedArray, redraw: Uint8ClampedArray, mask: Uint8ClampedArray, linear = false) {
  for (let i = 0; i < base.length; i += 4) {
    const coverage = mask[i + 3]! / 255
    if (!coverage) continue
    if (coverage === 1) {
      base[i] = redraw[i]!
      base[i + 1] = redraw[i + 1]!
      base[i + 2] = redraw[i + 2]!
      base[i + 3] = redraw[i + 3]!
      continue
    }
    const original = (1 - coverage) * base[i + 3]!
    const replacement = coverage * redraw[i + 3]!
    const total = original + replacement
    for (let channel = 0; channel < 3; channel++) {
      const index = i + channel
      if (!total) base[index] = 0
      else if (!original) base[index] = redraw[index]!
      else if (replacement && linear) {
        base[index] = fromLinear((linearColors[base[index]!]! * original + linearColors[redraw[index]!]! * replacement) / total)
      } else base[index] = (base[index]! * original + redraw[index]! * replacement) / total
    }
    base[i + 3] = total
  }
}

export function pointerPosition(box: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>, x: number, y: number): Point {
  return { x: clamp((x - box.left) / box.width), y: clamp((y - box.top) / box.height) }
}
