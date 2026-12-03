export interface Point { x: number; y: number }
export interface Rect extends Point { width: number; height: number }
export type Quad = [Point, Point, Point, Point]
export type Shape = 'rectangle' | 'trapezoid' | 'slanted'

export const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value))

export function bounds(points: Point[]): Rect {
  const xs = points.map(point => point.x)
  const ys = points.map(point => point.y)
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

export function shapeIn({ x, y, width, height }: Rect, shape: Shape = 'rectangle'): Quad {
  const x1 = clamp(x + width)
  const y1 = clamp(y + height)
  const inset = width * 0.14
  if (shape === 'trapezoid') {
    return [{ x: x + inset, y }, { x: x1 - inset, y }, { x: x1, y: y1 }, { x, y: y1 }]
  }
  if (shape === 'slanted') {
    const rise = height * 0.18
    return [{ x, y: y + rise }, { x: x1, y }, { x: x1, y: y1 - rise }, { x, y: y1 }]
  }
  return [{ x, y }, { x: x1, y }, { x: x1, y: y1 }, { x, y: y1 }]
}

export function validQuad(points: Quad): boolean {
  return points.every((a, index) => {
    const b = points[(index + 1) % 4]!
    const c = points[(index + 2) % 4]!
    return a.x >= 0 && a.x <= 1 && a.y >= 0 && a.y <= 1
      && (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) > 0.00012
  })
}

export function moveQuad(points: Quad, delta: Point, grid = 0): Quad {
  const frame = bounds(points)
  const dx = clamp(snap(frame.x + delta.x, grid) - frame.x, -frame.x, 1 - frame.x - frame.width)
  const dy = clamp(snap(frame.y + delta.y, grid) - frame.y, -frame.y, 1 - frame.y - frame.height)
  return points.map(point => ({ x: clamp(point.x + dx), y: clamp(point.y + dy) })) as Quad
}

export function snap(value: number, grid: number) {
  return grid ? Math.round(value / grid) * grid : value
}

export function dragCorner(points: Quad, index: number, point: Point, grid = 0): Quad {
  const result = [...points] as Quad
  result[index] = { x: clamp(snap(point.x, grid)), y: clamp(snap(point.y, grid)) }
  return validQuad(result) ? result : points
}

export function resizeQuad(points: Quad, rect: Rect): Quad {
  const original = bounds(points)
  const next = {
    x: clamp(rect.x, 0, 0.97),
    y: clamp(rect.y, 0, 0.97),
    width: 0,
    height: 0,
  }
  next.width = clamp(rect.width, 0.03, 1 - next.x)
  next.height = clamp(rect.height, 0.03, 1 - next.y)
  const result = points.map(({ x, y }) => ({
    x: clamp(next.x + (x - original.x) * next.width / original.width),
    y: clamp(next.y + (y - original.y) * next.height / original.height),
  })) as Quad
  return validQuad(result) ? result : points
}

export const layouts = {
  six: { label: '传统六格', rows: [[1, 1], [1, 1], [1, 1]] },
  opening: { label: '宽格开场', rows: [[1], [1, 1], [1, 2]] },
  finale: { label: '大格收尾', rows: [[1, 1], [1, 1], [1]] },
  four: { label: '四格', rows: [[1, 1], [1, 1]] },
  splash: { label: '单页大格', rows: [[1]] },
}
export type Layout = keyof typeof layouts

export function layoutRows(rows: number[][], margin = 0.045, gap = 0.022): Quad[] {
  const height = (1 - 2 * margin - (rows.length - 1) * gap) / rows.length
  return rows.flatMap((row, index) => {
    const unit = (1 - 2 * margin - (row.length - 1) * gap) / row.reduce((sum, weight) => sum + weight, 0)
    let right = 1 - margin
    return row.map(weight => {
      const width = unit * weight
      right -= width
      const result = shapeIn({ x: clamp(right), y: margin + index * (height + gap), width, height })
      right -= gap
      return result
    })
  })
}

export function mangaOrder<T>(items: T[], location: (item: T) => Point): T[] {
  const rows: { top: number; items: T[] }[] = []
  const sorted = [...items].sort((a, b) => location(a).y - location(b).y)
  for (const item of sorted) {
    const top = location(item).y
    const last = rows.at(-1)
    if (last && top - last.top < 0.055) last.items.push(item)
    else rows.push({ top, items: [item] })
  }
  return rows.flatMap(row => row.items.sort((a, b) => location(b).x - location(a).x))
}
