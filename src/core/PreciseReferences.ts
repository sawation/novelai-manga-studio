import { pngBase64, surface, usingImage } from './Inpaint'
import { characterPreciseReferences, generationReferenceSchema, models, preciseReferenceKinds, type GenerationReference, type GenerationSettings, type Panel, type Project } from './model'
import { projectStorage } from './ProjectStorage'
import { visibleCast } from './PromptBuilder'

export const preciseReferenceLabels = { character: '人物精准参考', outfit: '服装精准参考' } as const
export const preciseReferenceCost = 5
export const maximumReferences = 16

export function supportsPreciseReferences(settings: GenerationSettings) {
  return settings.imageMode !== 'infill' && (settings.model === models[0] || settings.model === models[1])
}

export function panelPreciseReferences(project: Project, panel: Panel) {
  const references: Array<GenerationReference & { name: string }> = []
  const seen = new Set<string>()
  for (const role of visibleCast(panel)) {
    if (role.kind === 'object' || role.useAppearance === false) continue
    const character = project.characters.find(item => item.id === role.characterId)
    if (!character) continue
    for (const kind of preciseReferenceKinds) for (const reference of characterPreciseReferences(character, kind)) {
      if (reference.strength === 0) continue
      const key = JSON.stringify([kind, reference.assetId, reference.strength, reference.preferSameOutfit === true])
      if (seen.has(key)) continue
      seen.add(key)
      references.push({ kind, ...reference, name: character.name || '未命名角色' })
    }
  }
  return references
}

interface PreparedReference extends GenerationReference { image: string }

export async function preparePreciseReferences(references: GenerationReference[]) {
  const prepared: PreparedReference[] = []
  const encoded = new Map<string, string>()
  for (const reference of references) {
    let image = encoded.get(reference.assetId)
    if (image === undefined) {
      const asset = await projectStorage.asset(reference.assetId)
      if (!asset) throw new Error('项目缺少' + preciseReferenceLabels[reference.kind] + '图片，请在角色库重新选择')
      image = await usingImage(asset.blob, source => {
        const size = { width: source.naturalWidth, height: source.naturalHeight }
        const target = referenceCanvas(size.width, size.height)
        const scale = Math.max(target.width / size.width, target.height / size.height)
        const width = Math.round(size.width * scale)
        const height = Math.round(size.height * scale)
        const { canvas, context } = surface(target.width, target.height)
        try {
          context.imageSmoothingQuality = 'high'
          context.drawImage(source, -Math.floor((width - target.width) / 2),
            -Math.floor((height - target.height) / 2), width, height)
          return pngBase64(canvas)
        } finally { canvas.width = canvas.height = 1 }
      })
      encoded.set(reference.assetId, image)
    }
    prepared.push({ ...reference, image })
  }
  return prepared
}

// V5 uses aspect-ratio buckets with a centered crop, separate from V4.5's three padded canvases.
const portraitBuckets = [
  ...Array.from({ length: 13 }, (_, index) => [256, 4096 - index * 64] as const),
  ...Array.from({ length: 9 }, (_, index) => [320, 3264 - index * 64] as const),
  ...Array.from({ length: 6 }, (_, index) => [384, 2688 - index * 64] as const),
  [448, 2304], [448, 2240], [448, 2176], [448, 2112],
  [512, 2048], [512, 1984], [512, 1920], [512, 1856], [576, 1792], [576, 1728], [576, 1664],
  [640, 1600], [640, 1536], [704, 1472], [704, 1408], [768, 1344], [768, 1280],
  [832, 1216], [896, 1152], [960, 1088],
] as const
const referenceBuckets = [...portraitBuckets, [1024, 1024] as const,
  ...[...portraitBuckets].reverse().map(([width, height]) => [height, width] as const)]

function referenceCanvas(width: number, height: number) {
  const aspect = Math.log(width / height)
  const distance = ([w, h]: readonly [number, number]) => Math.abs(aspect - Math.log(w / h))
  const [w, h] = referenceBuckets.reduce((best, candidate) => distance(candidate) < distance(best) ? candidate : best)
  return { width: w, height: h }
}

export function validatePreciseReferences(settings: GenerationSettings, references: GenerationReference[]) {
  if (!references.length) return
  if (!supportsPreciseReferences(settings)) throw new Error('精准参考适用于 V5 Full 和 V5 Curated 的文生图与图生图')
  if (references.length > maximumReferences) throw new Error('每格最多可发送 ' + maximumReferences + ' 张精准参考图')
  for (const reference of references) generationReferenceSchema.parse(reference)
}

export function preciseReferenceParameters(references: GenerationReference[], prepared: PreparedReference[] = []) {
  if (!references.length) return {}
  if (references.length !== prepared.length || references.some((reference, index) => {
    const input = prepared[index]
    return !input?.image || input.assetId !== reference.assetId || input.kind !== reference.kind
      || input.strength !== reference.strength || input.preferSameOutfit !== reference.preferSameOutfit
  })) throw new Error('精准参考图片尚未准备，请重新确认生成')
  return {
    director_reference_images: prepared.map(reference => reference.image),
    director_reference_descriptions: references.map(reference => ({
      caption: {
        base_caption: reference.kind === 'outfit' ? 'costume' : reference.preferSameOutfit ? 'character_mainoutfit' : 'character',
        char_captions: [],
      },
      legacy_uc: false,
    })),
    director_reference_information_extracted: references.map(() => 1),
    director_reference_strength_values: references.map(reference => reference.strength),
    director_reference_secondary_strength_values: references.map(() => 0),
  }
}
