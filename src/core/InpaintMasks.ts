import { surface, type InpaintGeometry, type Size } from './Inpaint'

export const blendPresets = {
  precise: { label: '精细修补', expansion: 0, feather: 0, strength: .4 },
  natural: { label: '局部重构', expansion: 12, feather: 6, strength: .72 },
  extensive: { label: '大幅重构', expansion: 32, feather: 12, strength: .9 },
  remove: { label: '删除物体', expansion: 24, feather: 8, strength: 1 },
} as const
export type BlendMode = keyof typeof blendPresets
export interface MaskOptions { expansion: number; feather: number }

const maskTile = 8

export function expandMask(alpha: Uint8Array, { width, height }: Size, radius: number) {
  if (!radius) return alpha
  const rows = new Uint8Array(alpha.length)
  const expanded = new Uint8Array(alpha.length)
  for (let y = 0; y < height; y++) {
    const start = y * width
    let occupied = 0
    for (let x = 0; x < Math.min(width, radius); x++) occupied += Number(alpha[start + x]! > 0)
    for (let x = 0; x < width; x++) {
      if (x + radius < width) occupied += Number(alpha[start + x + radius]! > 0)
      if (x - radius - 1 >= 0) occupied -= Number(alpha[start + x - radius - 1]! > 0)
      rows[start + x] = occupied ? 1 : 0
    }
  }
  for (let x = 0; x < width; x++) {
    let occupied = 0
    for (let y = 0; y < Math.min(height, radius); y++) occupied += rows[y * width + x]!
    for (let y = 0; y < height; y++) {
      if (y + radius < height) occupied += rows[(y + radius) * width + x]!
      if (y - radius - 1 >= 0) occupied -= rows[(y - radius - 1) * width + x]!
      expanded[y * width + x] = occupied ? 255 : 0
    }
  }
  return expanded
}

function maskDistance(alpha: Uint8Array, { width, height }: Size, radius: number, selected: boolean) {
  const distance = Float32Array.from(alpha, value => Boolean(value) === selected ? 0 : radius + 1)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x
    let d = distance[i]!
    if (x > 0) d = Math.min(d, distance[i - 1]! + 1)
    if (y > 0) {
      d = Math.min(d, distance[i - width]! + 1)
      if (x > 0) d = Math.min(d, distance[i - width - 1]! + Math.SQRT2)
      if (x + 1 < width) d = Math.min(d, distance[i - width + 1]! + Math.SQRT2)
    }
    distance[i] = d
  }
  for (let y = height - 1; y >= 0; y--) for (let x = width - 1; x >= 0; x--) {
    const i = y * width + x
    let d = distance[i]!
    if (x + 1 < width) d = Math.min(d, distance[i + 1]! + 1)
    if (y + 1 < height) {
      d = Math.min(d, distance[i + width]! + 1)
      if (x > 0) d = Math.min(d, distance[i + width - 1]! + Math.SQRT2)
      if (x + 1 < width) d = Math.min(d, distance[i + width + 1]! + Math.SQRT2)
    }
    distance[i] = d
  }
  return distance
}

export function featherMask(alpha: Uint8Array, size: Size, radius: number) {
  if (!radius) return alpha
  const distance = maskDistance(alpha, size, radius, false)
  return Uint8Array.from(alpha, (value, i) => Math.round(value * Math.min(1, Math.max(0, distance[i]! - .5) / radius)))
}

export function blendCoverage(alpha: Uint8Array, size: Size, options: MaskOptions) {
  // The API guard band sets the maximum legal transition. Keep the core even for one-pixel strokes.
  const radius = Math.min(options.expansion, options.feather)
  if (!radius) return alpha
  const solid = Uint8Array.from(alpha, value => value >= 128 ? 255 : 0)
  const outward = maskDistance(solid, size, radius, true)
  return Uint8Array.from(alpha, (value, i) => {
    const t = Math.max(0, Math.min(1, 1 - (outward[i]! - .5) / radius))
    return Math.max(value, Math.round(255 * t * t * (3 - 2 * t)))
  })
}

export function projectMask(alpha: Uint8Array, work: Size, { api, frame, crop, source }: InpaintGeometry) {
  const width = api.width / maskTile, height = api.height / maskTile
  const pixels = new Uint8Array(width * height)
  let selected = false
  function spans(count: number, sourceLength: number, cropStart: number, cropLength: number, offset: number, length: number, limit: number) {
    const scale = sourceLength / count
    return Array.from({ length: count }, (_, i) => {
      const lo = Math.max(0, (i - .5) * scale - cropStart)
      const hi = Math.min(cropLength, (i + 1.5) * scale - cropStart)
      return [
        Math.max(0, Math.floor((offset + lo * length / cropLength) / maskTile)),
        Math.min(limit, Math.ceil((offset + hi * length / cropLength) / maskTile)),
      ] as const
    })
  }
  const columns = spans(work.width, source.width, crop.x, crop.width, frame.x, frame.width, width)
  const rows = spans(work.height, source.height, crop.y, crop.height, frame.y, frame.height, height)
  for (let y = 0; y < work.height; y++) for (let x = 0; x < work.width; x++) {
    if (!alpha[y * work.width + x]) continue
    const [left, right] = columns[x]!, [top, bottom] = rows[y]!
    if (left >= right || top >= bottom) continue
    selected = true
    for (let row = top; row < bottom; row++) pixels.fill(255, row * width + left, row * width + right)
  }
  return { width, height, pixels, selected }
}

function maskCanvas(data: Uint8Array, size: Size, binary = false) {
  const { canvas, context } = surface(size.width, size.height)
  const image = context.createImageData(size.width, size.height)
  for (let i = 0; i < data.length; i++) {
    const offset = i * 4
    image.data[offset] = image.data[offset + 1] = image.data[offset + 2] = binary ? data[i]! : 255
    image.data[offset + 3] = binary ? 255 : data[i]!
  }
  context.putImageData(image, 0, 0)
  return canvas
}

export function prepareInpaintMasks(mask: HTMLCanvasElement, geometry: InpaintGeometry, options: MaskOptions) {
  const work = { width: mask.width, height: mask.height }
  const input = mask.getContext('2d')!.getImageData(0, 0, work.width, work.height).data
  const alpha = Uint8Array.from({ length: input.length / 4 }, (_, i) => input[i * 4 + 3]!)
  const expanded = expandMask(alpha, work, options.expansion)
  const api = projectMask(expanded, work, geometry)
  if (!api.selected) throw new Error('请先画出重绘选区')
  const blend = blendCoverage(alpha, work, options)
  return { expanded: maskCanvas(expanded, work), blend: maskCanvas(blend, work), api: maskCanvas(api.pixels, api, true) }
}
