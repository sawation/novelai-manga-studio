import { type Bubble, type Panel, type Page, newId } from './model'
import { bounds, clamp, type Rect } from './PanelLayoutEngine'

export const bubbleLabels: Record<Bubble['kind'], string> = {
  dialogue: '对话气泡', shout: '尖角气泡', thought: '内心独白', narration: '旁白框', sfx: '拟声词', plain: '自由文字',
}
export const mangaFonts = {
  sans: '"Noto Sans CJK SC", "Microsoft YaHei", "Yu Gothic", sans-serif',
  serif: '"Noto Serif CJK SC", "SimSun", "Yu Mincho", serif',
  mono: '"Cascadia Mono", "Noto Sans Mono CJK SC", monospace',
}
const segment = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('ja', { granularity: 'grapheme' }) : undefined
const graphemes = (text: string) => segment ? [...segment.segment(text)].map(part => part.segment) : Array.from(text)
let measureContext: CanvasRenderingContext2D | null | undefined

export function newBubble(panel: Panel, page: Page, kind: Bubble['kind'] = page.dialogueMode === 'vertical-text' ? 'plain' : 'dialogue'): Bubble {
  const frame = bounds(panel.points)
  const width = Math.max(0.06, frame.width * 0.48)
  const height = Math.max(0.045, frame.height * 0.32)
  const x = clamp(frame.x + frame.width * 0.45, 0, 1 - width)
  const y = clamp(frame.y + frame.height * 0.08, 0, 1 - height)
  const cast = panel.cast[0]
  const speakerId = cast?.characterId ?? null
  const speaker = cast?.role
  const plain = kind === 'plain' && page.dialogueMode === 'vertical-text'
  const prior = plain && (speakerId || speaker) ? page.panels.flatMap(item => item.bubbles).find(item =>
    item.kind === 'plain' && (speakerId ? item.speakerId === speakerId : item.speaker === speaker)) : undefined
  return {
    id: newId(), area: { x, y, width, height }, text: '', kind, speakerId, speaker,
    tail: { x: clamp(x + width * 0.12), y: clamp(y + height * 1.3) },
    tailOn: !plain, size: clamp(Math.round(page.width * 0.022), 12, 100), font: 'sans',
    direction: plain ? 'vertical' : 'horizontal', spacing: 0, leading: 1.22, color: prior?.color ?? '#171720', fill: '#ffffff',
    layer: Math.max(-1, ...page.panels.flatMap(item => item.bubbles.map(bubble => bubble.layer))) + 1,
  }
}

export function toPixels(rect: Rect, page: Pick<Page, 'width' | 'height'>): Rect {
  return { x: rect.x * page.width, y: rect.y * page.height, width: rect.width * page.width, height: rect.height * page.height }
}

export function bubbleGeometry(bubble: Bubble, page: Pick<Page, 'width' | 'height'>) {
  const { x, y, width, height } = toPixels(bubble.area, page)
  const cx = x + width / 2
  const cy = y + height / 2
  const rx = width / 2
  const ry = height / 2
  const tx = bubble.tail.x * page.width
  const ty = bubble.tail.y * page.height
  const angle = Math.atan2((ty - cy) / ry, (tx - cx) / rx)
  const inside = ((tx - cx) / rx) ** 2 + ((ty - cy) / ry) ** 2 < 0.85
  const ellipse = (a: number, radius = 1) => [cx + Math.cos(a) * rx * radius, cy + Math.sin(a) * ry * radius]
  const tail = [ellipse(angle - 0.28, 0.92), [tx, ty], ellipse(angle + 0.28, 0.92)]
    .map(point => point.join(',')).join(' ')
  const thought = [0.34, 0.64, 0.9].map((step, index) => ({
    x: cx + (tx - cx) * step, y: cy + (ty - cy) * step, r: Math.max(2, Math.min(rx, ry) * (0.14 - index * 0.027)),
  }))
  const spikes = Array.from({ length: 32 }, (_, index) => ellipse(index * Math.PI / 16, index % 2 ? 0.79 : 1).join(',')).join(' ')
  return { x, y, width, height, cx, cy, rx, ry, tail, thought, spikes, hasTail: bubble.tailOn && !inside }
}

interface TextPart {
  value: string
  x: number
  y: number
  rotation?: number
}
interface TextLayout {
  parts: TextPart[]
  overflow: boolean
  fontWeight: number
}

export function dialogueLayout(bubble: Bubble, page: Pick<Page, 'width' | 'height'>): TextLayout {
  const box = toPixels(bubble.area, page)
  const borderless = bubble.kind === 'plain' || bubble.kind === 'sfx'
  const rectangle = bubble.kind === 'narration' || borderless
  const maxWidth = box.width * (rectangle ? 0.88 : 0.70)
  const maxHeight = box.height * (rectangle ? 0.86 : 0.69)
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const size = bubble.size
  const linePitch = size * bubble.leading
  const fontWeight = bubble.kind === 'sfx' || bubble.kind === 'shout' ? 800 : 500
  const explicitLines = bubble.text.split(/\r?\n/)
  if (!bubble.text) return { parts: [], overflow: false, fontWeight }
  if (bubble.direction === 'vertical') {
    const step = Math.max(1, size + bubble.spacing)
    const room = Math.max(1, Math.floor(maxHeight / step))
    const columns = explicitLines.flatMap(line => {
      const chars = graphemes(line)
      return chars.length ? Array.from({ length: Math.ceil(chars.length / room) },
        (_, index) => chars.slice(index * room, (index + 1) * room)) : [[]]
    })
    const capacity = Math.max(1, Math.floor(maxWidth / linePitch))
    const shown = columns.slice(0, capacity)
    return {
      fontWeight, overflow: columns.length > capacity || step > maxHeight || size > maxWidth,
      parts: shown.flatMap((column, index) => column.map((value, row) => {
        const smallPunctuation = /^[。、，．]$/.test(value)
        return {
          value,
          x: middle.x + ((shown.length - 1) / 2 - index) * linePitch + (smallPunctuation ? size * 0.24 : 0),
          y: middle.y - (column.length - 1) * step / 2 + row * step - (smallPunctuation ? size * 0.24 : 0),
          rotation: /^[ー―…（）「」『』［］【】A-Za-z0-9]$/.test(value) ? 90 : 0,
        }
      })),
    }
  }
  measureContext ??= typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null
  const ctx = measureContext
  if (ctx) ctx.font = fontWeight + ' ' + size + 'px ' + mangaFonts[bubble.font]
  const measure = (line: string) => (ctx ? ctx.measureText(line).width : graphemes(line).length * size)
    + Math.max(0, graphemes(line).length - 1) * bubble.spacing
  const lines: string[] = []
  for (const paragraph of explicitLines) {
    const tokens = paragraph.match(/[A-Za-z0-9_'-]+|[^A-Za-z0-9_'-]/gu) ?? []
    let line = ''
    for (const token of tokens) {
      if (line && measure(line + token) > maxWidth) {
        lines.push(line.trimEnd())
        line = ''
      }
      if (line || token.trim()) line += token
      if (measure(line) > maxWidth && graphemes(line).length > 1) {
        const letters = graphemes(line)
        line = ''
        for (const letter of letters) {
          if (line && measure(line + letter) > maxWidth) {
            lines.push(line)
            line = ''
          }
          line += letter
        }
      }
    }
    lines.push(line.trimEnd())
  }
  const capacity = Math.max(1, Math.floor(maxHeight / linePitch))
  const shown = lines.slice(0, capacity)
  return {
    fontWeight, overflow: lines.length > capacity || linePitch > maxHeight || shown.some(line => measure(line) > maxWidth),
    parts: shown.map((value, index) => ({ value, x: middle.x, y: middle.y + (index - (shown.length - 1) / 2) * linePitch })),
  }
}
