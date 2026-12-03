import { strToU8, zipSync } from 'fflate'
import { surface, usingImage, type Size } from './Inpaint'

export function compareInpaintCore(original: Uint8ClampedArray, raw: Uint8ClampedArray, final: Uint8ClampedArray,
  core: Uint8ClampedArray) {
  let count = 0, upstream = 0, delivered = 0, finalToRaw = 0
  for (let i = 0; i < core.length; i += 4) {
    if (core[i + 3]! < 250) continue
    count++
    for (let k = 0; k < 4; k++) {
      upstream += Math.abs(raw[i + k]! - original[i + k]!)
      delivered += Math.abs(final[i + k]! - original[i + k]!)
      finalToRaw += Math.abs(final[i + k]! - raw[i + k]!)
    }
  }
  const mean = (value: number) => count ? Math.round(value * 100 / (count * 4)) / 100 : 0
  return { sampledCorePixels: count, originalToRaw: mean(upstream), originalToFinal: mean(delivered), rawToFinal: mean(finalToRaw) }
}

export interface EdgeReport { samples: number; dark: number; bright: number; seam: number; alpha: number; doubleEdge: number }

const luminance = (pixels: Uint8ClampedArray, i: number) =>
  .2126 * pixels[i]! + .7152 * pixels[i + 1]! + .0722 * pixels[i + 2]!

export function edgeReport(original: Uint8ClampedArray, result: Uint8ClampedArray, mask: Uint8ClampedArray,
  { width, height }: Size): EdgeReport {
  const report: EdgeReport = { samples: 0, dark: 0, bright: 0, seam: 0, alpha: 0, doubleEdge: 0 }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const index = (y * width + x) * 4
    if (!mask[index + 3]) continue
    const stride = width * 4
    const neighbor = x > 0 && !mask[index - 1] ? index - 4
      : x < width - 1 && !mask[index + 7] ? index + 4
      : y > 0 && !mask[index - stride + 3] ? index - stride
      : y < height - 1 && !mask[index + stride + 3] ? index + stride : -1
    if (neighbor < 0) continue
    report.samples++
    if (Math.abs(result[index + 3]! - original[index + 3]!) >= 48) report.alpha++
    if (Math.min(original[index + 3]!, original[neighbor + 3]!, result[index + 3]!) < 160) continue
    const old = luminance(original, index), backdrop = luminance(original, neighbor), changed = luminance(result, index)
    const edge = changed - backdrop, previousEdge = old - backdrop
    if (edge < -35 && changed < 80 && changed < old - 30 && Math.abs(previousEdge) < 25) report.dark++
    if (edge > 35 && changed > 185 && changed > old + 30 && Math.abs(previousEdge) < 25) report.bright++
    const contrast = (pixels: Uint8ClampedArray) => Math.max(...[0, 1, 2].map(channel =>
      Math.abs(pixels[index + channel]! - original[neighbor + channel]!)))
    if (contrast(result) > 50 && contrast(result) - contrast(original) > 35) report.seam++
    const inner = index * 2 - neighbor
    if (inner >= 0 && inner < result.length && mask[inner + 3]
      && !(Math.abs(index - neighbor) === 4 && (x === 0 || x === width - 1))) {
      const oldGradient = luminance(original, inner) - old, newGradient = luminance(result, inner) - changed
      if (Math.abs(previousEdge) >= 32 && Math.abs(edge) >= 24 && Math.abs(oldGradient) < 18
        && Math.abs(newGradient) >= 30 && Math.sign(edge) !== Math.sign(newGradient)) report.doubleEdge++
    }
  }
  return report
}

export async function reviewInpaintEdges(original: Blob, result: Blob, mask: Blob, size: Size) {
  const { canvas, context } = surface(size.width, size.height)
  const sample = (blob: Blob) => usingImage(blob, image => {
    context.clearRect(0, 0, size.width, size.height)
    context.drawImage(image, 0, 0, size.width, size.height)
    return context.getImageData(0, 0, size.width, size.height).data
  })
  try { return edgeReport(await sample(original), await sample(result), await sample(mask), size) }
  finally { canvas.width = canvas.height = 1 }
}

export function edgeMessages(report: EdgeReport) {
  const limit = Math.max(2, Math.ceil(report.samples * .015))
  return ([
    ['dark', '疑似新增暗边'], ['bright', '疑似新增亮边'], ['seam', '疑似接缝色差'],
    ['alpha', '选区边缘透明度变化'], ['doubleEdge', '疑似重复轮廓，请检查重影或错位'],
  ] as const).filter(([key]) => report[key] >= limit).map(([, label]) => label)
}

export async function inpaintDiagnosticZip(images: Record<string, Blob>, report: unknown) {
  const data: Record<string, Uint8Array> = { 'report.json': strToU8(JSON.stringify(report ?? {}, null, 2)) }
  for (const [name, blob] of Object.entries(images)) {
    const extension = blob.type.split('/')[1]?.replace('jpeg', 'jpg') || 'bin'
    data[name + '.' + extension] = new Uint8Array(await blob.arrayBuffer())
  }
  return new Blob([Uint8Array.from(zipSync(data, { level: 0 }))], { type: 'application/zip' })
}
