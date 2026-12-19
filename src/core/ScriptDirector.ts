import { z } from 'zod'
import { matchLibraryId } from './SharedLibrary'
import { isPersonSpeaker, roleBindingFor, scriptRoleKey } from './RoleBindings'
import { clone, newId, newPage, newPanel, type Page, type Panel, type Project } from './model'
import { scriptShotSchema } from './Camera'
import { bounds, clamp, layouts, layoutRows, mangaOrder, shapeIn, validQuad } from './PanelLayoutEngine'
import { dialogueLayout, newBubble } from './DialogueEngine'
import { bubbleKinds } from './model'
import { buildPrompt } from './PromptBuilder'
import { actorId, manageSpace, spaceSchema } from './SpatialLayout'

const text = z.string().max(12000)
const pos = z.number().min(0).max(1)
const point = z.object({ x: pos, y: pos })
const scriptPanel = z.object({
  points: z.tuple([point, point, point, point]).refine(validQuad).optional(),
  shot: scriptShotSchema.default({}), prompt: text.default(''), negative: text.default(''),
  characters: z.array(text).max(22).default([]), scene: text.optional(),
  dialogues: z.array(z.object({
    text, speaker: text.optional(), kind: z.enum(bubbleKinds).default('dialogue'),
    direction: z.enum(['horizontal', 'vertical']).default('horizontal'),
    box: z.object({ x: pos, y: pos, width: pos.min(0.025), height: pos.min(0.025) })
      .refine(box => box.x + box.width <= 1 && box.y + box.height <= 1).optional(),
    tail: point.optional(),
  })).max(50).default([]),
})
const script = z.object({
  version: z.literal(1),
  chapters: z.array(z.object({
    title: text, pages: z.array(z.object({
      name: text, layout: z.enum(['six', 'four', 'opening', 'finale', 'splash']).optional(),
      panels: z.array(scriptPanel).min(1).max(60),
    })).min(1).max(300),
  })).min(1).max(300),
})
const percent = z.number().min(0).max(100)
const pair = z.tuple([percent, percent])
const rectangle = z.tuple([percent, percent, percent, percent]).refine(([left, top, right, bottom]) => left < right && top < bottom)
const frame = z.union([rectangle, z.tuple([pair, pair, pair, pair])])
  .transform(value => {
    if (typeof value[0] !== 'number') {
      return (value as [number, number][]).map(([x, y]) => ({ x: x / 100, y: y / 100 })) as Page['panels'][number]['points']
    }
    const [left, top, right, bottom] = value as [number, number, number, number]
    return shapeIn({ x: left / 100, y: top / 100, width: (right - left) / 100, height: (bottom - top) / 100 })
  }).refine(validQuad, 'frame 必须为凸四边形，矩形须从左上到右下')
const roleName = text.refine(value => !!value.trim(), '角色名不能为空')
const role = z.union([roleName, z.object({
  role: roleName, id: actorId.optional(), at: pair.optional(), action: text.trim().optional(),
  expression: text.trim().optional(), detail: text.trim().optional(), outfit: text.trim().optional(),
  negative: text.trim().optional(), kind: z.enum(['person', 'object']).optional(), useAppearance: z.boolean().optional(),
})])
// Script JSON stores percentages, so a normalized center of 0.5 maps to 50.
const soundEffect = z.object({
  text: text.trim().min(1).catch('…'),
  at: pair.catch([50, 50]),
  scale: z.number().min(.5).max(2).catch(1),
  direction: z.enum(['horizontal', 'vertical']).catch('horizontal'),
})
const soundEffects = z.preprocess(value => Array.isArray(value)
  ? value.filter(item => item && typeof item === 'object' && !Array.isArray(item))
  : [], z.array(soundEffect).max(12))
export const storyboardVersion = 4
const modernVersion = z.union([z.literal(3), z.literal(storyboardVersion)])
const pageVersion = z.union([z.literal(2), modernVersion])
const pageScript = z.object({
  version: pageVersion, name: text.trim().min(1), chapter: text.default(''), next: text.default(''),
  panels: z.array(z.object({
    panelId: z.string().optional(),
    frame, shot: scriptShotSchema, prompt: text.trim().min(1), negative: text.default(''),
    cast: z.array(role).max(22).default([]), space: spaceSchema.optional(),
    say: z.array(z.tuple([roleName, text.min(1)])).max(50).default([]),
    sfx: soundEffects,
  })).min(1).max(60),
})
const entrySchema = pageScript.shape.panels.element
type ScriptEntry = z.infer<typeof entrySchema>
const editSchema = z.object({
  panelId: z.string().optional(), index: z.number().int().min(1).max(120).optional(),
  frame: frame.optional(), shot: entrySchema.shape.shot.optional(), prompt: entrySchema.shape.prompt.optional(),
  negative: text.optional(), cast: entrySchema.shape.cast.removeDefault().optional(), space: spaceSchema.optional(),
  say: entrySchema.shape.say.removeDefault().optional(), sfx: soundEffects.optional(),
})
const patchScript = z.object({
  version: modernVersion, mode: z.literal('patch'), pageId: z.string().optional(),
  panels: z.array(editSchema).min(1).max(120),
})
const multiPageScript = z.object({
  version: modernVersion, pages: z.array(pageScript.omit({ version: true })).min(1).max(300),
})
const dialogueColors = ['#a32749', '#165985', '#416324', '#66369a', '#a24b1a', '#006b67', '#48437f', '#78560c']

export function parseScript(text: string): unknown {
  const input = text.replace(/^\uFEFF/, '').trim()
  return JSON.parse(/^\x60{3}(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}$/i.exec(input)?.[1] ?? input) as unknown
}

function preparePage(spec: z.infer<typeof pageScript>, project: Project): Page {
  const page = newPage(spec.name, null, project.pages[0]?.width, project.pages[0]?.height)
  page.chapter = spec.chapter
  page.continuation = spec.next
  page.dialogueMode = 'vertical-text'
  page.manualOrder = true
  const colors = new Map<string, string>()
  for (const draft of project.pages) for (const panel of draft.panels) for (const bubble of panel.bubbles) {
    if (bubble.kind === 'plain' && bubble.speaker) colors.set(bubble.speaker, bubble.color)
  }
  const colorFor = (speaker: string) => {
    if (!colors.has(speaker)) colors.set(speaker, dialogueColors[colors.size % dialogueColors.length]!)
    return colors.get(speaker)!
  }
  page.panels = spec.panels.map((entry, index) => {
    const panel = newPanel(entry.frame, index, project.generationDefaults)
    Object.assign(panel.shot, entry.shot)
    panel.prompt = entry.prompt
    panel.negative = entry.negative
    panel.override = true
    panel.generation.fitFrame = true
    const { panelId: _, ...snapshot } = entry
    panel.scriptSnapshot = JSON.stringify(snapshot)
    panel.generation.useCoordinates = entry.cast.some(role => typeof role !== 'string' && !!role.at)
    panel.cast = entry.cast.map((placement, index) => {
      const part = typeof placement === 'string' ? { role: placement } : placement
      const [x, y] = part.at ?? [(index + 1) * 100 / (entry.cast.length + 1), 50]
      const spatialId = part.kind === 'object' ? undefined : part.id ??
        (entry.space && [...entry.space.s, ...entry.space.w].some(point => point[0] === part.role.trim()) ? part.role.trim() : undefined)
      const binding = part.kind !== 'object' && roleBindingFor(project, part.role)
      return { role: part.role, kind: part.kind, spatialId, characterId: binding ? binding.id : null,
        roleBindingSource: binding ? binding.source : undefined,
        action: spec.version >= 3 ? part.action ?? '' : part.action, useAppearance: part.useAppearance,
        positive: part.detail ?? '', negative: part.negative ?? '', outfit: part.outfit ?? '', expression: part.expression ?? '',
        center: { x: x / 100, y: y / 100 } }
    })
    if (entry.space) {
      panel.space = entry.space
      manageSpace(panel, entry.space)
      if (entry.space.s.length) panel.generation.useCoordinates = true
    }
    const box = bounds(panel.points)
    const width = box.width * 0.88 / Math.max(3, entry.say.length)
    panel.bubbles = entry.say.map(([speaker, wording], index) => {
      const item = newBubble(panel, page, 'plain')
      const binding = isPersonSpeaker(panel, speaker) && roleBindingFor(project, speaker)
      Object.assign(item, {
        speaker, speakerId: binding ? binding.id : null, roleBindingSource: binding ? binding.source : undefined,
        text: wording, tailOn: false,
        direction: 'vertical', color: colorFor(speaker), layer: index,
        area: { x: box.x + box.width * 0.94 - width * (index + 1),
          y: box.y + box.height * 0.06, width, height: box.height * 0.78 },
      })
      if (width < 0.025 || item.area.height < 0.025) item.area = newBubble(panel, page, 'plain').area
      while (item.size > 6 && dialogueLayout(item, page).overflow) item.size--
      return item
    })
    for (const effect of entry.sfx) {
      const item = newBubble(panel, page, 'sfx')
      const [x, y] = effect.at
      const width = Math.max(.025, box.width * .42)
      const height = Math.max(.025, box.height * .35)
      item.area = { x: clamp(box.x + box.width * x / 100 - width / 2, box.x, box.x + box.width - width),
        y: clamp(box.y + box.height * y / 100 - height / 2, box.y, box.y + box.height - height), width, height }
      item.area.x = clamp(item.area.x, 0, 1 - width)
      item.area.y = clamp(item.area.y, 0, 1 - height)
      Object.assign(item, { text: effect.text, direction: effect.direction, speaker: undefined, speakerId: null,
        tailOn: false, size: Math.min(180, Math.round(item.size * effect.scale)), layer: panel.bubbles.length })
      while (item.size > 6 && dialogueLayout(item, page).overflow) item.size--
      panel.bubbles.push(item)
    }
    return panel
  })
  return page
}

const orderedPanels = (page: Page) => page.manualOrder ? page.panels : mangaOrder(page.panels, panel => panel.points[0])
const asPercent = (value: number) => Math.round(value * 1e10) / 1e8
const frameOf = (panel: Panel) => panel.points.map(({ x, y }) => [asPercent(x), asPercent(y)])
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const entryFields = ['frame', 'shot', 'prompt', 'negative', 'cast', 'space', 'say', 'sfx'] as const

function editableEntry(panel: Panel): ScriptEntry {
  const box = bounds(panel.points)
  return entrySchema.extend({ prompt: text }).parse({
    panelId: panel.id, frame: frameOf(panel), shot: panel.shot, prompt: panel.prompt,
    negative: panel.negative, space: panel.space,
    cast: panel.cast.flatMap(item => {
      if (!item.role) return []
      return [{ role: item.role, id: item.spatialId, kind: item.kind, useAppearance: item.useAppearance,
        ...(panel.generation.useCoordinates && (!panel.space || !item.spatialId) ? { at: [asPercent(item.center.x), asPercent(item.center.y)] } : {}),
        outfit: item.outfit || undefined, action: item.action || undefined, expression: item.expression || undefined,
        detail: item.positive || undefined, negative: item.negative || undefined }]
    }),
    say: panel.bubbles.filter(item => item.kind !== 'sfx' && item.text)
      .map(item => [item.speaker || '旁白', item.text]),
    sfx: panel.bubbles.filter(item => item.kind === 'sfx' && item.text).map(item => ({
      text: item.text, direction: item.direction,
      at: [asPercent(clamp((item.area.x + item.area.width / 2 - box.x) / box.width)),
        asPercent(clamp((item.area.y + item.area.height / 2 - box.y) / box.height))],
    })),
  })
}

export function scriptForRevision(page: Page) {
  return JSON.stringify({ version: storyboardVersion, pageId: page.id, name: page.name, chapter: page.chapter, next: page.continuation, panels: orderedPanels(page).map(panel => {
    const { frame: _, ...entry } = editableEntry(panel)
    return { ...entry, frame: frameOf(panel), prompt: entry.prompt || 'Describe this panel.' }
  }) }, null, 2)
}

export function revisePageScript(input: unknown, project: Project, page: Page) {
  const raw = z.object({ version: pageVersion, mode: z.literal('patch').optional(),
    pageId: z.string().optional() }).parse(input)
  if (raw.pageId && raw.pageId !== page.id) throw new Error('修订脚本对应的是另一页')
  const isPatch = raw.mode === 'patch'
  const patches: z.infer<typeof editSchema>[] = isPatch
    ? patchScript.parse(input).panels : pageScript.parse(input).panels
  const ordered = orderedPanels(page)
  if (!isPatch && patches.length !== ordered.length) throw new Error('整页修订的格数必须与当前页相同')
  const next = clone(page)
  const seen = new Set<string>()
  const changed: number[] = []
  const redraw: number[] = []

  patches.forEach((edit, offset) => {
    const original = edit.panelId ? ordered.find(panel => panel.id === edit.panelId)
      : ordered[(edit.index ?? (isPatch ? 0 : offset + 1)) - 1]
    if (!original) throw new Error('找不到修订中的画格，请核对 panelId 或格号')
    if (seen.has(original.id)) throw new Error('修订脚本重复指定同一个画格')
    seen.add(original.id)
    const panel = next.panels.find(item => item.id === original.id)!
    const number = ordered.indexOf(original) + 1
    const live = editableEntry(original)
    let baseline = live
    try {
      if (original.scriptSnapshot) {
        const saved = JSON.parse(original.scriptSnapshot) as ScriptEntry
        const effects = soundEffects.safeParse(saved.sfx)
        const shot = scriptShotSchema.safeParse(saved.shot)
        baseline = { ...saved, shot: shot.success ? shot.data : live.shot, sfx: effects.success ? effects.data : live.sfx }
      }
    } catch { /* Older backup */ }
    const shotChanges = Object.fromEntries(Object.entries(edit.shot ?? {}).filter(([key, value]) =>
      !equal(value, live.shot[key]) && (isPatch || !equal(value, baseline.shot[key]))))
    const fields = entryFields.filter(key => key === 'shot' ? Object.keys(shotChanges).length > 0
      : edit[key] !== undefined && !equal(edit[key], live[key]) && (isPatch || !equal(edit[key], baseline[key])))
    if (!fields.length) return
    const includes = (field: typeof entryFields[number]) => fields.includes(field)
    const patched = { ...live, ...Object.fromEntries(fields.map(key => [key, edit[key]])) } as ScriptEntry
    if (includes('shot')) patched.shot = { ...live.shot, ...shotChanges }
    const scratch = preparePage({ version: storyboardVersion, name: page.name, chapter: page.chapter, next: page.continuation,
      panels: [patched] }, { ...project, pages: [page, ...project.pages.filter(item => item.id !== page.id)] })
    const draft = scratch.panels[0]!
    if (includes('frame')) panel.points = draft.points
    if (includes('prompt')) { panel.prompt = draft.prompt; panel.override = true }
    if (includes('negative')) panel.negative = draft.negative
    if (includes('shot')) Object.assign(panel.shot, patched.shot)
    if (includes('cast')) {
      panel.cast = draft.cast.map(item => {
        const peers = original.cast.filter(role => role.kind !== 'object'
          && scriptRoleKey(role.role) === scriptRoleKey(item.role))
        const old = (item.spatialId ? peers.find(role => role.spatialId === item.spatialId) : undefined)
          ?? (peers.length === 1 ? peers[0] : undefined)
        const binding = item.kind !== 'object' && roleBindingFor(project, item.role, old, page)
        return { ...item, spatialId: item.spatialId ?? old?.spatialId,
          characterId: binding ? binding.id : null, roleBindingSource: binding ? binding.source : undefined }
      })
      panel.generation.useCoordinates = draft.generation.useCoordinates
    }
    if (includes('space') && draft.space) {
      panel.space = draft.space
      if (draft.space.s.length) panel.generation.useCoordinates = true
    }
    if ((includes('cast') || includes('space')) && panel.space) manageSpace(panel, panel.space)
    if (includes('say') || includes('sfx')) {
      const editedKind = (kind: Panel['bubbles'][number]['kind']) => kind === 'sfx' ? includes('sfx') : includes('say')
      const previous = original.bubbles.filter(item => editedKind(item.kind))
      const remaining = [...previous]
      const updated = draft.bubbles.filter(item => editedKind(item.kind)).map(item => {
        const index = remaining.findIndex(old => old.kind !== 'sfx' && item.kind !== 'sfx'
          && old.text === item.text && scriptRoleKey(old.speaker || '旁白') === scriptRoleKey(item.speaker))
        const old = index >= 0 ? remaining.splice(index, 1)[0] : undefined
        if (item.kind === 'sfx') return item
        const binding = isPersonSpeaker(panel, item.speaker) && roleBindingFor(project, item.speaker, old, page)
        return { ...(old ?? item), speaker: item.speaker, speakerId: binding ? binding.id : null,
          roleBindingSource: binding ? binding.source : undefined }
      })
      panel.bubbles = [...panel.bubbles.filter(item => !editedKind(item.kind)), ...updated]
    }
    panel.scriptSnapshot = JSON.stringify({ ...baseline, ...Object.fromEntries(fields.map(key => [
      key, key === 'shot' ? { ...baseline.shot, ...shotChanges } : patched[key],
    ])), panelId: undefined })
    if (!equal(buildPrompt(project, original), buildPrompt(project, panel))
      || (panel.generation.fitFrame && !equal(original.points, panel.points))
      || original.generation.useCoordinates !== panel.generation.useCoordinates) {
      panel.scriptRevision = newId()
      redraw.push(number)
    }
    changed.push(number)
  })
  return { page: next, changed, redraw }
}
export type MangaScript = z.infer<typeof script>
export interface ScriptDirector { prepare(input: unknown, project: Project): Page[] }

function fallback(count: number) {
  const columns = count > 24 ? 4 : count > 12 ? 3 : count === 1 ? 1 : 2
  const rows = Array.from({ length: Math.ceil(count / columns) }, (_, index) =>
    Array.from({ length: Math.min(columns, count - index * columns) }, () => 1))
  return layoutRows(rows, 0.045, count > 24 ? 0.012 : 0.022)
}
export const scriptDirector: ScriptDirector = {
  prepare(input, project) {
    if (typeof input === 'object' && input && 'version' in input && input.version !== 1) {
      const bundle = 'pages' in input ? multiPageScript.parse(input) : undefined
      const specs = bundle
        ? bundle.pages.map(page => ({ ...page, version: bundle.version }))
        : [pageScript.parse(input)]
      if (project.pages.length + specs.length > 300) throw new Error('导入后不能超过 300 页')
      const pages: Page[] = []
      for (const spec of specs) pages.push(preparePage(spec, { ...project, pages: [...project.pages, ...pages] }))
      return pages
    }
    const data = script.parse(input)
    const pageCount = data.chapters.reduce((sum, chapter) => sum + chapter.pages.length, 0)
    if (project.pages.length + pageCount > 300) throw new Error('导入后不能超过 300 页')
    return data.chapters.flatMap(chapter => chapter.pages.map(spec => {
      const page = newPage(spec.name, null, project.pages[0]?.width, project.pages[0]?.height)
      page.chapter = chapter.title
      page.manualOrder = true
      const preferred = spec.layout ? layoutRows(layouts[spec.layout].rows) : []
      const geometry = preferred.length === spec.panels.length ? preferred : fallback(spec.panels.length)
      page.panels = spec.panels.map((entry, index) => newPanel(entry.points ?? geometry[index]
        ?? shapeIn({ x: 0.1, y: 0.1, width: 0.7, height: 0.7 }), index, project.generationDefaults))
      page.panels.forEach((panel, index) => {
        const entry = spec.panels[index]!
        Object.assign(panel.shot, entry.shot)
        panel.sceneId = matchLibraryId(project, 'scenes', entry.scene)
        if (!panel.sceneId && entry.scene) panel.shot.background ||= entry.scene
        panel.cast = entry.characters.map(name => {
          const binding = roleBindingFor(project, name)
          return { role: name, characterId: binding.id, roleBindingSource: binding.source, positive: binding.id ? '' : name,
            negative: '', outfit: '', expression: '', center: { x: 0.5, y: 0.5 } }
        })
        panel.prompt = entry.prompt
        panel.negative = entry.negative
        for (const dialogue of entry.dialogues) {
          const bubble = newBubble(panel, page, dialogue.kind)
          if (dialogue.kind !== 'sfx') {
            const binding = roleBindingFor(project, dialogue.speaker)
            bubble.speaker = dialogue.speaker
            bubble.speakerId = binding.id
            bubble.roleBindingSource = binding.source
          }
          bubble.text = dialogue.text
          bubble.direction = dialogue.direction
          if (dialogue.box) bubble.area = dialogue.box
          if (dialogue.tail) bubble.tail = dialogue.tail
          panel.bubbles.push(bubble)
        }
        if (entry.dialogues.some(item => item.box)) panel.bubbles = mangaOrder(panel.bubbles, bubble => bubble.area)
      })
      return page
    }))
  },
}
