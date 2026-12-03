import { cameraCaption } from './Camera'
import { models, type Panel, type Project } from './model'
import { replaceStandaloneSpatialTags, screenFor, spatialPrompt } from './SpatialLayout'

export interface CharacterPrompt { positive: string; negative: string; center: { x: number; y: number }; spatialId?: string }
const conflictGroups = [
  ['day', 'night'], ['indoors', 'outdoors'], ['monochrome', 'full color'], ['solo', '2girls', '2boys', '3girls', '3boys'],
  ['wide shot', 'close-up', 'extreme close-up', 'medium shot'], ['from above', 'from below'],
]
const heavy = 'lowres, artistic error, worst quality, bad quality, jpeg artifacts, multiple views, logo, too many watermarks, blank page'
const negativeTagsByPreset = {
  none: '', heavy,
  'v5-light': 'lowres, bad hands, bad anatomy, artistic error, sepia, white haze, worst quality, very displeasing, jpeg artifacts, 0::ai-generated::',
  light: 'lowres, bad hands, artistic error, worst quality, jpeg artifacts',
  human: heavy + ', bad anatomy, bad hands, mismatched pupils',
  furry: 'worst quality, distracting watermark, unfinished, chromatic aberration, multiple scenes',
}

export function combine(parts: string[]) {
  const seen = new Set<string>()
  return parts.flatMap(part => (/::|[{}\[\]]|\bText:\s/.test(part) ? [part] : part.split(/[,，\n]/))
    .map(tag => tag.trim()).filter(tag => {
    const key = tag.toLowerCase().replace(/\s+/g, ' ')
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })).join(', ')
}

export function visibleCast(panel: Panel) {
  const space = panel.space
  return panel.cast.filter(item => !space || !item.spatialId || item.kind === 'object'
    || space.s.some(point => point[0] === item.spatialId))
}

export function buildPrompt(project: Project, panel: Panel) {
  const scene = project.scenes.find(item => item.id === panel.sceneId)
  const shot = panel.shot
  const space = panel.space
  const characters = visibleCast(panel).map(item => {
    const point = space && item.spatialId && item.kind !== 'object' ? screenFor(space, item.spatialId) : undefined
    const layout = space && point ? spatialPrompt(space, point, panel.cast) : []
    const character = item.kind === 'object' || item.useAppearance === false
      ? undefined : project.characters.find(candidate => candidate.id === item.characterId)
    const base = character?.prompt || [character?.appearance, character?.hair, character?.eyes, character?.body].filter(Boolean).join(', ')
    const expression = item.action === undefined ? item.expression || shot.expression : item.expression
    const actorTags = [base, item.outfit || character?.clothing || '', item.action ?? '', expression, item.positive]
    return {
      ...(point && item.spatialId ? { spatialId: item.spatialId } : {}),
      positive: combine([...layout, ...actorTags.map(value => point ? replaceStandaloneSpatialTags(value, point) : value)]),
      negative: panel.generation.model === models[2] ? '' : combine([character?.negative ?? '', item.negative]),
      center: point ? { x: point[1] / 100, y: point[2] / 100 } : item.center,
    }
  }).filter(item => item.positive || item.negative)
  const additions = [
    ...(scene ? [scene.prompt || scene.background, scene.time, scene.weather, scene.lighting, scene.space] : []),
    shot.composition, shot.action, shot.expression, shot.background, shot.extra, panel.prompt,
  ]
  const projectStyle = project.style.trim().replace(/[,，]\s*$/, '').trim()
  const camera = cameraCaption(shot)
  const scenePrompt = panel.override ? panel.prompt.trim() : combine(additions)
  let positive = [projectStyle, camera, scenePrompt].filter(Boolean).join(', ')
  if (!panel.override && !camera) positive = combine([project.style, ...additions])
  const quality = panel.generation.qualityPreset
  if (positive && quality && quality !== 'none') {
    const textBlock = /\bText:\s/.exec(positive)
    const index = textBlock?.index ?? positive.length
    const qualityTags = 'very aesthetic, ' + (quality === 'light' ? 'amazing quality' : 'masterpiece')
    positive = [positive.slice(0, index).trim().replace(/,\s*$/, ''), qualityTags,
      !textBlock && !/["“]/.test(positive) ? 'no text' : '', positive.slice(index)].filter(Boolean).join(', ')
  }
  const medium = panel.generation.model === models[2]
  const preset = medium ? heavy : negativeTagsByPreset[panel.generation.negativePreset] ?? ''
  const panelNegative = medium ? '' : panel.negative
  const negative = preset || project.styleNegative.trim()
    ? combine([preset, project.styleNegative, panelNegative]) : panelNegative.trim()
  const tags = new Set(combine([positive]).toLowerCase().split(', '))
  const negativeTags = new Set(combine([negative]).toLowerCase().split(', '))
  const warnings = conflictGroups.map(group => group.filter(tag => tags.has(tag))).filter(group => group.length > 1)
    .map(group => '可能冲突：' + group.join(' / '))
  const polar = [...tags].filter(tag => tag && negativeTags.has(tag))
  if (polar.length) warnings.push('正负提示词重复：' + polar.join('、'))
  return { positive, negative, characters, warnings }
}
