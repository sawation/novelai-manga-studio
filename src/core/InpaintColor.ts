export const matchLevels = { off: '关闭', low: '低', medium: '中', high: '高' } as const
export type MatchLevel = keyof typeof matchLevels
export interface ColorOptions { color: MatchLevel; environment: MatchLevel }
export const noMatching: ColorOptions = { color: 'off', environment: 'off' }
const gains = { off: 0, low: .35, medium: .65, high: .9 }
const luma = (r: number, g: number, b: number) => .2126 * r + .7152 * g + .0722 * b
const clamp = (n: number, limit: number) => Math.min(limit, Math.max(-limit, n))
interface Group { count: number; r: number; g: number; b: number; light: number; cr: number; cg: number; cb: number }

export function matchInpaintColors(original: Uint8ClampedArray, redraw: Uint8ClampedArray,
  core: Uint8ClampedArray, expanded: Uint8ClampedArray, width: number, options: ColorOptions) {
  const color = gains[options.color], environment = gains[options.environment]
  if (!color && !environment) return 0
  const groups = new Map<number, Group>()
  const step = Math.max(1, Math.floor(original.length / 4 / 150_000))
  const stride = width * 4
  for (let i = stride; i < original.length; i += 4 * step) {
    if (core[i + 3] || !expanded[i + 3] || original[i + 3]! < 245 || redraw[i + 3]! < 245) continue
    const r = redraw[i]!, g = redraw[i + 1]!, b = redraw[i + 2]!
    const dr = original[i]! - r, dg = original[i + 1]! - g, db = original[i + 2]! - b
    const light = luma(dr, dg, db), level = luma(r, g, b)
    if (level < 30 || level + light < 22 || Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db)) > 110) continue
    if (Math.max(dr, dg, db) - Math.min(dr, dg, db) > 75) continue
    // Match corresponding flat patches. Opaque lines and unmatched material boundaries stay untouched.
    if (Math.abs(original[i]! - original[i - stride]!) + Math.abs(original[i + 1]! - original[i - stride + 1]!)
      + Math.abs(original[i + 2]! - original[i - stride + 2]!) > 36) continue
    if (Math.abs(r - redraw[i - stride]!) + Math.abs(g - redraw[i - stride + 1]!)
      + Math.abs(b - redraw[i - stride + 2]!) > 36) continue
    const key = (r >>> 5) * 64 + (g >>> 5) * 8 + (b >>> 5)
    const group = groups.get(key) ?? { count: 0, r: 0, g: 0, b: 0, light: 0, cr: 0, cg: 0, cb: 0 }
    group.count++
    group.r += r; group.g += g; group.b += b
    const relative = light / level
    group.light += clamp(relative, .55)
    group.cr += clamp(dr - r * relative, 32)
    group.cg += clamp(dg - g * relative, 32)
    group.cb += clamp(db - b * relative, 32)
    groups.set(key, group)
  }
  const usable = [...groups.values()].filter(group => group.count >= 6).sort((a, b) => b.count - a.count).slice(0, 5)
    .map(({ count, r, g, b, light, cr, cg, cb }) => ({ count, r: r / count, g: g / count, b: b / count,
      light: light / count * environment, cr: cr / count * color, cg: cg / count * color, cb: cb / count * color }))
  if (!usable.length) return 0
  for (let i = 0; i < redraw.length; i += 4) {
    if (!expanded[i + 3] || redraw[i + 3]! < 220) continue
    const r = redraw[i]!, g = redraw[i + 1]!, b = redraw[i + 2]!
    if (luma(r, g, b) < 28) continue
    let gain = 0, dr = 0, dg = 0, db = 0, total = 0
    for (const group of usable) {
      const distance = (r - group.r) ** 2 + (g - group.g) ** 2 + (b - group.b) ** 2
      const weight = Math.max(0, 1 - distance / 2304) ** 2
      gain += group.light * weight
      dr += group.cr * weight
      dg += group.cg * weight
      db += group.cb * weight
      total += weight
    }
    if (!total) continue
    const scale = 1 / Math.max(1, total)
    const factor = 1 + gain * scale
    redraw[i] = r * factor + dr * scale
    redraw[i + 1] = g * factor + dg * scale
    redraw[i + 2] = b * factor + db * scale
  }
  return usable.reduce((total, group) => total + group.count, 0)
}
