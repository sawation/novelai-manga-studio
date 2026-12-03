import { z } from 'zod'
import { bounds, clamp, type Point } from './PanelLayoutEngine'
import type { Panel, Placement } from './model'

export const facing = { '-': '未指定', f: '朝镜头', r: '朝画面右', b: '背对镜头', l: '朝画面左' } as const
export const poses = { '-': '未指定', stand: '站立', sit: '坐下', kneel: '跪姿', lie: '躺下', walk: '行走', run: '奔跑' } as const
export const relations = {
  near: '靠近', faces: '面向（世界）', 'actor-left': '位于对方身体左侧',
  'screen-left': '位于对方画面左侧', 'in-front': '位于对方前景',
} as const
export const actorId = z.string().trim().regex(/^[\p{L}\p{N}_-]{1,24}$/u)
const depth = z.union([z.literal(-1), z.literal(0), z.literal(1)])
// Preserve invalid coordinates long enough for the validator and editor to show and repair them.
const world = z.tuple([actorId, z.number(), z.number(), z.number().optional()])
const screen = z.tuple([actorId, z.number(), z.number(),
  z.enum(Object.keys(facing) as (keyof typeof facing)[]).optional(),
  z.enum(Object.keys(poses) as (keyof typeof poses)[]).optional(), depth.optional()])
const camera = z.tuple([z.number(), z.number(), z.number()])
export const spaceSchema = z.object({
  w: z.array(world).max(44).default([]),
  s: z.array(screen).max(44).default([]),
  cam: camera.optional(),
  rel: z.array(z.tuple([actorId, z.enum(Object.keys(relations) as (keyof typeof relations)[]), actorId])).max(44).default([]),
})
export type Space = z.infer<typeof spaceSchema>
export type ScreenPoint = Space['s'][number]
export type WorldPoint = Space['w'][number]
export type SpaceRelation = Space['rel'][number]
export const facingOrder = ['-', 'f', 'r', 'b', 'l'] as const
export const depthNames = { '-1': '背景', 0: '中景', 1: '前景' } as const
const empty = (): Space => ({ w: [], s: [], rel: [] })
const reversed = { '-': '-', f: 'b', b: 'f', l: 'r', r: 'l' } as const

export const validPercent = (n: number) => n >= 0 && n <= 100
const validPosition = (point: [string, number, number, ...unknown[]]) => validPercent(point[1]) && validPercent(point[2])
const degrees = (angle: number) => ((angle % 360) + 360) % 360
export function vector(angle: number) {
  const radians = degrees(angle) * Math.PI / 180
  return { x: Math.sin(radians), y: -Math.cos(radians) }
}

export function takeSpace(panel: Panel) {
  if (panel.space) return panel.space
  const space = empty()
  panel.cast.forEach((item, index) => {
    if (item.kind !== 'object') space.s.push([item.spatialId ?? legacyId(index), asPercent(item.center.x), asPercent(item.center.y)])
  })
  return space
}

export const asPercent = (value: number) => Math.round(value * 1000) / 10
const legacyId = (index: number) => 'P' + (index + 1)
export function manageSpace(panel: Panel, space: Space) {
  if (!panel.space) {
    panel.cast.forEach((item, index) => { if (item.kind !== 'object') item.spatialId ??= legacyId(index) })
  }
  panel.space = space
  for (const point of space.s) {
    let item = panel.cast.find(role => role.spatialId === point[0])
    if (!item && panel.cast.length < 22) {
      const id = point[0]
      item = { role: id, spatialId: id, characterId: null, outfit: '', expression: '', positive: '', negative: '',
        center: { x: .5, y: .5 } }
      panel.cast.push(item)
    }
    if (item && screenFor(space, point[0])) item.center = { x: point[1] / 100, y: point[2] / 100 }
  }
}

function facingFromCamera(actor: WorldPoint, camera: NonNullable<Space['cam']>): ScreenPoint[3] {
  if (actor[3] === undefined) return undefined
  const a = vector(actor[3])
  const c = vector(camera[2])
  const along = a.x * c.x + a.y * c.y
  if (Math.abs(along) >= Math.SQRT1_2) return along > 0 ? 'b' : 'f'
  return a.x * -c.y + a.y * c.x > 0 ? 'r' : 'l'
}

export function syncScreenFacing(space: Space): Space {
  const cam = space.cam
  if (!cam) return space
  return { ...space, s: space.s.map(point => {
    const world = space.w.find(item => item[0] === point[0])
    const direction = world && facingFromCamera(world, cam)
    if (!direction) return point
    const updated = [...point] as ScreenPoint
    updated[3] = direction
    return updated
  }) }
}

export function reverseShot(space: Space): Space {
  const cam: NonNullable<Space['cam']> = space.cam
    ? [100 - space.cam[0], 100 - space.cam[1], degrees(space.cam[2] + 180)] : [50, 0, 180]
  return { ...space, cam, s: space.s.map(([id, x, y, face, pose, depth]) => {
    const actor = space.w.find(point => point[0] === id)
    const direction = (actor && facingFromCamera(actor, cam)) ?? reversed[face ?? '-']
    return [id, 100 - x, y, direction, pose ?? '-', depth === 1 ? -1 : depth === -1 ? 1 : 0]
  }),
  rel: space.rel.map((relation): SpaceRelation => {
    const [a, kind, b] = relation
    return kind === 'screen-left' || kind === 'in-front' ? [b, kind, a] : relation
  }) }
}

function relationConflict(space: Space, [from, kind, to]: SpaceRelation) {
  const a = space.s.find(point => point[0] === from)
  const b = space.s.find(point => point[0] === to)
  const p = space.w.find(point => point[0] === from)
  const q = space.w.find(point => point[0] === to)
  if (kind === 'screen-left') return a && b && a[1] >= b[1]
  if (kind === 'in-front') return a && b && (a[5] ?? 0) <= (b[5] ?? 0)
  if (kind === 'near') {
    const pair = p && q ? [p, q] as const : a && b ? [a, b] as const : undefined
    return pair && Math.hypot(pair[0][1] - pair[1][1], pair[0][2] - pair[1][2]) > 25
  }
  if (p && q) {
    const owner = kind === 'actor-left' ? q : p
    if (owner[3] === undefined) return
    const direction = vector(owner[3])
    const dx = p[1] - q[1], dy = p[2] - q[2]
    return kind === 'actor-left' ? dx * direction.y - dy * direction.x <= 0
      : dx * direction.x + dy * direction.y >= 0
  }
}

export function spatialWarnings(space: Space, cast?: Placement[], frame?: Point[]) {
  const messages: string[] = []
  for (const [label, points] of [['世界', space.w], ['画面', space.s]] as const) {
    const seen = new Set<string>()
    points.forEach((point, index) => {
      const [id] = point
      if (seen.has(id)) messages.push(label + '重复 ID ' + id + '（第 ' + (index + 1) + ' 个点）')
      seen.add(id)
      if (!validPosition(point)) messages.push(label + '点位 ' + id + ' 超出 0～100')
      for (const before of points.slice(0, index)) {
        if (before[0] === id || !validPosition(before) || !validPosition(point)) continue
        if (label === '画面' && ((before as ScreenPoint)[5] ?? 0) !== ((point as ScreenPoint)[5] ?? 0)) continue
        if (Math.hypot(before[1] - point[1], before[2] - point[2]) < 5) messages.push(label + '点位过近 ' + before[0] + '／' + id)
      }
    })
  }
  if (frame?.length === 4) {
    const box = bounds(frame)
    for (const point of space.s.filter(validPosition)) {
      const x = box.x + box.width * point[1] / 100
      const y = box.y + box.height * point[2] / 100
      if (!frame.every((a, index) => {
        const b: Point = frame[(index + 1) % frame.length]!
        return (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) >= -0.000001
      })) messages.push('画面点位 ' + point[0] + ' 在镜头边框外')
    }
  }
  if (space.cam && (!validPercent(space.cam[0]) || !validPercent(space.cam[1]))) messages.push('镜头位置超出 0～100')
  const all = new Set([...space.w, ...space.s].map(point => point[0]))
  for (const relation of space.rel) {
    const [a, kind, b] = relation
    if (a === b || !all.has(a) || !all.has(b)) messages.push('互动引用失效 ' + a + '／' + b)
    else {
      const required = kind === 'faces' || kind === 'actor-left' ? space.w
        : kind === 'screen-left' || kind === 'in-front' ? space.s : undefined
      if (required && [a, b].some(id => !required.some(point => point[0] === id))) messages.push('互动缺少对应坐标 ' + a + '／' + b)
      else if (relationConflict(space, relation)) messages.push('互动与点位冲突 ' + a + ' · ' + relations[kind] + ' · ' + b)
    }
  }
  if (cast) {
    const binding = new Set<string>()
    for (const item of cast) if (item.spatialId) {
      if (binding.has(item.spatialId)) messages.push('人物绑定重复 ID ' + item.spatialId)
      binding.add(item.spatialId)
    }
    for (const point of space.s) if (!binding.has(point[0])) messages.push('画面点位未绑定人物 ' + point[0])
  }
  return [...new Set(messages)]
}

export function spatialPrompt(space: Space, point: ScreenPoint, cast: Placement[]) {
  const [id, x, y, face, pose, depth] = point
  const direction = face === 'f' ? 'facing the camera, front view' : face === 'b' ? 'facing away from the camera, back view'
    : face === 'l' ? 'facing frame left' : face === 'r' ? 'facing frame right' : ''
  const action = { '-': '', stand: 'standing', sit: 'sitting', kneel: 'kneeling', lie: 'lying down', walk: 'walking', run: 'running' }
  const tags = [
    x < 38 ? 'left side of the frame' : x > 62 ? 'right side of the frame' : 'center of the frame',
    y < 30 ? 'upper part of the frame' : y > 70 ? 'lower part of the frame' : '',
    direction, action[pose ?? '-'], depth === 1 ? 'in the foreground' : depth === -1 ? 'in the background' : '',
  ]
  for (const relation of space.rel) {
    const [from, kind, to] = relation
    if (from !== id || from === to || relationConflict(space, relation)) continue
    const other = space.s.find(item => item[0] === to && validPosition(item))
    const name = cast.find(item => item.spatialId === to)?.role
    if (!other || !name) continue
    if (kind === 'near') tags.push('near ' + name)
    if (kind === 'faces' && [from, to].every(actor => space.w.some(item => item[0] === actor))) tags.push('facing ' + name)
  }
  return tags.filter(Boolean)
}

const positionTags = /^(?:(?:on (?:the )?)?(?:left|right)(?: side)? of the frame|frame (?:left|right)|screen (?:left|right)|center of the frame|(?:upper|lower) part of the frame)$/i
const facingTags = /^(?:front view|back view|side view|from (?:the )?(?:front|behind|side)|facing (?:(?:frame )?(?:left|right)|the camera|away(?: from the camera)?))$/i
const poseTags = /^(?:standing|sitting|kneeling|lying down|walking|running)$/i
const depthTags = /^(?:(?:in (?:the )?)?(?:foreground|middle ground|background))$/i

export function replaceStandaloneSpatialTags(text: string, point: ScreenPoint) {
  if (/::|[{}\[\]]|\bText:\s/.test(text)) return text
  return text.split(/[,，\n]/).map(tag => tag.trim()).filter(tag => tag && !positionTags.test(tag)
    && (!point[3] || point[3] === '-' || !facingTags.test(tag))
    && (!point[4] || point[4] === '-' || !poseTags.test(tag))
    && (point[5] === undefined || !depthTags.test(tag))).join(', ')
}

export function screenFor(space: Space, id: string) {
  const points = space.s.filter(point => point[0] === id)
  return points.length === 1 && validPosition(points[0]!) ? points[0] : undefined
}

export function movePoint<T extends WorldPoint | ScreenPoint>(point: T, x: number, y: number): T {
  const moved = [...point] as T
  moved[1] = Math.round(clamp(x, 0, 100) * 10) / 10
  moved[2] = Math.round(clamp(y, 0, 100) * 10) / 10
  return moved
}
