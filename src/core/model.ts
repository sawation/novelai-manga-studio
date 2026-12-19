import { z } from 'zod'
import { defaultShot, storedShotSchema } from './Camera'
import { actorId, spaceSchema } from './SpatialLayout'
import { type Layout, layoutRows, layouts, shapeIn, validQuad } from './PanelLayoutEngine'

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const unit = z.number().min(0).max(1)
const point = z.object({ x: unit, y: unit })
const quad = z.tuple([point, point, point, point]).refine(validQuad, '分镜必须为凸四边形')
const text = z.string().max(12000)
const color = z.string().regex(/^#[a-fA-F0-9]{6}$/)
const rect = point.extend({ width: unit.min(0.025), height: unit.min(0.025) })
  .refine(area => area.x + area.width <= 1.00001 && area.y + area.height <= 1.00001)
export const newId = () => crypto.randomUUID()
export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

export const models = ['nai-diffusion-5-full', 'nai-diffusion-5-curated', 'nai-diffusion-5-full-medium'] as const
export const samplers = ['k_euler_ancestral', 'k_euler', 'k_dpmpp_2m', 'k_dpmpp_2s_ancestral', 'k_dpmpp_2m_sde', 'k_dpmpp_sde'] as const
export const qualityPresets = ['none', 'standard', 'light'] as const
export const negativePresets = ['none', 'v5-light', 'heavy', 'light', 'human', 'furry'] as const
export const imageModes = ['text', 'img2img', 'infill'] as const
export const generationSchema = z.object({
  provider: z.enum(['mock', 'novelai']),
  model: z.enum(models),
  width: z.number().int().min(64).max(2048),
  height: z.number().int().min(64).max(2048),
  steps: z.number().int().min(1).max(50),
  guidance: z.number().min(0).max(10),
  seed: z.number().int().min(0).max(4294967295).nullable(),
  sampler: z.enum(samplers),
  cfgRescale: unit,
  transparency: z.boolean(),
  useCoordinates: z.boolean(),
  usePreciseReferences: z.boolean().default(true),
  samples: z.number().int().min(1).max(4).default(2),
  separateSamples: z.boolean().default(true),
  fitFrame: z.boolean().default(false),
  qualityPreset: z.enum(qualityPresets).default('none'),
  negativePreset: z.enum(negativePresets).default('none'),
  imageMode: z.enum(imageModes).default('text'),
  imageStrength: unit.default(0.65),
  mask: rect.and(z.object({ rotation: z.number().min(-180).max(180).default(0) }))
    .prefault({ x: 0.25, y: 0.25, width: 0.5, height: 0.5 }),
})
export type GenerationSettings = z.infer<typeof generationSchema>
export const recommendedGeneration = {
  steps: 28, guidance: 5.5, sampler: samplers[0], cfgRescale: 0,
  qualityPreset: 'standard', negativePreset: 'v5-light',
} satisfies Partial<GenerationSettings>
const generationDefaultsSchema = generationSchema.pick({ model: true, samples: true, steps: true, guidance: true })
export type ProjectGenerationDefaults = z.infer<typeof generationDefaultsSchema>
export const defaultProjectGeneration: ProjectGenerationDefaults = {
  model: models[0], samples: 2, steps: recommendedGeneration.steps, guidance: recommendedGeneration.guidance,
}
export const defaultGeneration = (): GenerationSettings => ({
  ...recommendedGeneration, ...defaultProjectGeneration,
  provider: 'novelai', width: 832, height: 1216,
  seed: null, transparency: false, useCoordinates: false, usePreciseReferences: true,
  separateSamples: true, fitFrame: false,
  imageMode: 'text', imageStrength: 0.65, mask: { x: 0.25, y: 0.25, width: 0.5, height: 0.5, rotation: 0 },
})
export const cropSchema = z.object({
  x: z.number().min(-2).max(2), y: z.number().min(-2).max(2), zoom: z.number().min(0.25).max(5),
  rotation: z.number().min(-180).max(180), flipX: z.boolean(), flipY: z.boolean(),
  brightness: z.number().min(0.3).max(2), contrast: z.number().min(0.3).max(2), bleed: z.boolean(),
})
export const defaultCrop = (): z.infer<typeof cropSchema> => ({
  x: 0, y: 0, zoom: 1, rotation: 0, flipX: false, flipY: false, brightness: 1, contrast: 1, bleed: false,
})
// The selected library ID lives on the cast/speech entry; provenance controls
// whether a later script revision may choose a new project default.
const roleBindingSource = z.enum(['project', 'automatic', 'manual']).optional()
const roleBindingSchema = z.object({ role: text.refine(value => !!value.trim()), characterId: id })
export const bubbleKinds = ['dialogue', 'shout', 'thought', 'narration', 'sfx', 'plain'] as const
export const bubbleSchema = z.object({
  id, area: rect, text, kind: z.enum(bubbleKinds), speakerId: id.nullable(),
  speaker: text.optional(), roleBindingSource,
  tail: point, tailOn: z.boolean(), size: z.number().min(6).max(180),
  font: z.enum(['sans', 'serif', 'mono']), direction: z.enum(['horizontal', 'vertical']),
  spacing: z.number().min(-2).max(20), leading: z.number().min(0.9).max(3),
  color, fill: color, layer: z.number().int(),
})
export type Bubble = z.infer<typeof bubbleSchema>
export const characterPlacement = z.object({
  characterId: id.nullable(), outfit: text, expression: text,
  role: text.optional(), spatialId: actorId.optional(), action: text.optional(), kind: z.enum(['person', 'object']).optional(),
  useAppearance: z.boolean().optional(), roleBindingSource,
  positive: text, negative: text, center: point,
})
export const preciseReferenceKinds = ['character', 'outfit'] as const
export type PreciseReferenceKind = typeof preciseReferenceKinds[number]
const preciseReferenceSchema = z.object({ assetId: id, strength: z.number().min(0).max(5), preferSameOutfit: z.boolean().optional() })
export type PreciseReference = z.infer<typeof preciseReferenceSchema>
export const generationReferenceSchema = preciseReferenceSchema.extend({ kind: z.enum(preciseReferenceKinds) })
export type GenerationReference = z.infer<typeof generationReferenceSchema>
const candidateSchema = z.object({
  id, assetId: id, source: z.enum(['mock', 'novelai', 'import', 'local']), date: z.string(),
  edit: z.object({
    kind: z.enum(['inpaint', 'transform', 'erase']),
    maskAssetId: id,
    blendMaskAssetId: id.optional(),
    originalMaskAssetId: id.optional(),
    blend: z.object({ mode: z.enum(['precise', 'natural', 'extensive', 'remove']), expansion: z.number().int().min(0).max(64),
      feather: z.number().int().min(0).max(32),
      context: z.enum(['small', 'medium', 'large']).optional(),
      color: z.enum(['off', 'low', 'medium', 'high']).optional(),
      environment: z.enum(['off', 'low', 'medium', 'high']).optional(),
    }).optional(),
    model: z.string().optional(),
    transform: z.object({ x: z.number(), y: z.number(), angle: z.number(), scale: z.number(), flip: z.boolean() }).optional(),
  }).optional(),
  sourceAssetId: id.optional(),
  scriptRevision: id.optional(),
  preciseReferences: z.array(generationReferenceSchema).optional(),
  batchId: id.optional(),
  prompt: text, negative: text, settings: generationSchema.nullable(),
  characters: z.array(z.object({ positive: text, negative: text, center: point, spatialId: actorId.optional() })).max(22),
})
export type Candidate = z.infer<typeof candidateSchema>
export const panelSchema = z.object({
  id, points: quad, layer: z.number().int(), border: z.number().min(0).max(40), ink: color,
  crop: cropSchema, activeId: id.nullable(), candidates: z.array(candidateSchema),
  bubbles: z.array(bubbleSchema), shot: storedShotSchema, sceneId: id.nullable(),
  cast: z.array(characterPlacement).max(22), space: spaceSchema.optional(),
  generationLocked: z.boolean().optional(),
  scriptRevision: id.optional(), scriptSnapshot: z.string().optional(),
  prompt: text, negative: text, override: z.boolean(), generation: generationSchema,
})
export type Panel = z.infer<typeof panelSchema>
export const pageSchema = z.object({
  id, name: text, chapter: text, width: z.number().int().min(256).max(8192),
  continuation: text.default(''),
  dialogueMode: z.enum(['bubbles', 'vertical-text']).default('bubbles'),
  height: z.number().int().min(256).max(8192), margin: unit.max(0.2),
  bleed: unit.max(0.12), gap: unit.max(0.12), manualOrder: z.boolean().default(false),
  panels: z.array(panelSchema).max(120),
})
export type Page = z.infer<typeof pageSchema>
const libraryRecord = z.object({ librarySource: text.optional(), archived: z.boolean().optional() })
export const characterSchema = libraryRecord.extend({
  id, name: text, appearance: text, hair: text, eyes: text, body: text, clothing: text,
  voice: text, prompt: text, negative: text.default(''), outfits: z.array(text), expressions: z.array(text), referenceId: id.nullable(),
  preciseReferences: z.object({
    character: z.array(preciseReferenceSchema).or(preciseReferenceSchema.transform(reference => [reference])).optional(),
    outfit: preciseReferenceSchema.optional(),
  }).optional(),
})
export type Character = z.infer<typeof characterSchema>
export function characterPreciseReferences(character: Character, kind: PreciseReferenceKind): PreciseReference[] {
  const references = character.preciseReferences
  if (kind === 'character') return references?.character ?? []
  return references?.outfit ? [references.outfit] : []
}
export const sceneSchema = libraryRecord.extend({
  id, name: text, background: text, time: text, weather: text, lighting: text, space: text,
  prompt: text, referenceId: id.nullable(),
})
export type Scene = z.infer<typeof sceneSchema>
export const templateSchema = z.object({
  id, name: text, margin: pageSchema.shape.margin, gap: pageSchema.shape.gap,
  panels: z.array(panelSchema.pick({ points: true, layer: true, ink: true, border: true })).max(120),
})
export type LayoutTemplate = z.infer<typeof templateSchema>
const stylePresetSchema = libraryRecord.extend({ id, name: z.string().trim().min(1).max(120), positive: text, negative: text })
export const projectSchema = z.object({
  version: z.literal(1), id, name: text, style: text, createdAt: z.string(), updatedAt: z.string(),
  pages: z.array(pageSchema).min(1).max(300), characters: z.array(characterSchema), scenes: z.array(sceneSchema),
  templates: z.array(templateSchema), generationDefaults: generationDefaultsSchema.default(defaultProjectGeneration),
  scriptRoleBindings: z.array(roleBindingSchema).optional(),
  libraryPreferences: z.object({ characters: z.array(id), scenes: z.array(id), stylePresets: z.array(id) }).optional(),
  styleNegative: text.default(''), stylePresets: z.array(stylePresetSchema).default([]), stylePresetId: id.nullable().default(null),
})
export type Project = z.infer<typeof projectSchema>
export type Placement = z.infer<typeof characterPlacement>

export interface Asset {
  id: string
  name: string
  mime: string
  width: number
  height: number
  blob: Blob
}
export const assetMetaSchema = z.object({
  id, name: text, mime: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']),
  width: z.number().int().positive(), height: z.number().int().positive(),
})

export function newPanel(points = shapeIn({ x: 0.15, y: 0.15, width: 0.42, height: 0.28 }), layer = 0,
  defaults = defaultProjectGeneration): Panel {
  return {
    id: newId(), points, layer, border: 5, ink: '#171720', crop: defaultCrop(),
    activeId: null, candidates: [], bubbles: [], shot: defaultShot(), cast: [],
    sceneId: null, prompt: '', negative: '', override: false, generation: { ...defaultGeneration(), ...defaults },
  }
}
export function newPage(name: string, layout: Layout | null = 'six', width = 1600, height = 2264,
  defaults = defaultProjectGeneration): Page {
  return {
    id: newId(), name, chapter: '', continuation: '', dialogueMode: 'bubbles', width, height,
    gap: 0.022, margin: 0.045, bleed: 0.018, manualOrder: false,
    panels: layout ? layoutRows(layouts[layout].rows).map((points, index) => newPanel(points, index, defaults)) : [],
  }
}
export function newProject(name: string, layout: Layout | null = 'six'): Project {
  const date = new Date().toISOString()
  return {
    version: 1, id: newId(), name, style: '', styleNegative: '', stylePresets: [], stylePresetId: null,
    createdAt: date, updatedAt: date,
    pages: [newPage('第 1 页', layout)], characters: [], scenes: [], templates: [],
    generationDefaults: { ...defaultProjectGeneration },
  }
}
export const newCharacter = (): Character => ({
  id: newId(), name: '新角色', appearance: '', hair: '', eyes: '', body: '', clothing: '', voice: '',
  prompt: '', negative: '', outfits: [], expressions: [], referenceId: null,
})
export const newScene = (): Scene => ({
  id: newId(), name: '新场景', background: '', time: '', weather: '', lighting: '', space: '', prompt: '',
  referenceId: null,
})
export function assetIds(project: Project): Set<string> {
  const ids = new Set(project.pages.flatMap(page => page.panels.flatMap(panel =>
    panel.candidates.flatMap(item => [item.assetId, item.sourceAssetId, item.edit?.maskAssetId, item.edit?.blendMaskAssetId, item.edit?.originalMaskAssetId,
      ...(item.preciseReferences ?? []).map(reference => reference.assetId)]
      .filter((id): id is string => !!id)))))
  for (const item of [...project.characters, ...project.scenes]) if (item.referenceId) ids.add(item.referenceId)
  for (const character of project.characters) for (const kind of preciseReferenceKinds) {
    for (const reference of characterPreciseReferences(character, kind)) ids.add(reference.assetId)
  }
  return ids
}
export function migrateProject(input: unknown): Project {
  if (typeof input === 'object' && input && 'version' in input && input.version === 0) {
    const previous = input as { pages?: Array<Partial<Page>> }
    return projectSchema.parse({
      characters: [], scenes: [], templates: [], style: '',
      ...previous, version: 1, pages: previous.pages?.map(page => ({
        margin: 0.045, gap: 0.022, bleed: 0.018, chapter: '',
        ...page, panels: page.panels?.map(panel => ({ ...newPanel(panel.points), ...panel })),
      })),
    })
  }
  return projectSchema.parse(input)
}
