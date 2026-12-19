import { matchLibraryId } from './SharedLibrary'
import type { Bubble, Page, Panel, Placement, Project } from './model'

export type RoleBinding = NonNullable<Project['scriptRoleBindings']>[number]

// Only ASCII letters are case-folded; don't conflate distinct Unicode names.
export const scriptRoleKey = (role?: string) => (role ?? '').trim().replace(/[A-Z]/g, letter => letter.toLowerCase())

export function rememberedRole(project: Pick<Project, 'scriptRoleBindings'>, role?: string) {
  const key = scriptRoleKey(role)
  return key ? project.scriptRoleBindings?.find(binding => scriptRoleKey(binding.role) === key) : undefined
}

export function setRememberedRole(project: Project, role: string, characterId: string | null) {
  const key = scriptRoleKey(role)
  if (!key || (characterId !== null && !project.characters.some(item => item.id === characterId))) return
  const existing = rememberedRole(project, role)
  const next = (project.scriptRoleBindings ?? []).filter(binding => scriptRoleKey(binding.role) !== key)
  if (characterId !== null) next.push({ role: existing?.role ?? role.trim(), characterId })
  project.scriptRoleBindings = next
}

type BindingChoice = { id: string | null; source: Placement['roleBindingSource'] }
type RoleTarget = Placement | Bubble
const targetChoice = (item: RoleTarget): BindingChoice => ({
  id: 'characterId' in item ? item.characterId : item.speakerId,
  source: item.roleBindingSource ?? 'manual',
})
const explicit = (item: RoleTarget) => item.roleBindingSource === 'manual'
  || (item.roleBindingSource === undefined && targetChoice(item).id !== null)

export function isPersonSpeaker(panel: Panel, speaker?: string) {
  const key = scriptRoleKey(speaker)
  if (!key) return false
  const cast = panel.cast.filter(item => scriptRoleKey(item.role) === key)
  return !cast.length || cast.some(item => item.kind !== 'object')
}

// Old documents predate provenance; a non-null existing ID is treated as explicit
// to avoid undoing their manual choices. Conflicting historical choices are not guessed.
function previousRole(page: Page, role: string): BindingChoice | undefined {
  const key = scriptRoleKey(role)
  const possible: RoleTarget[] = []
  for (const panel of page.panels) {
    for (const item of panel.cast)
      if (item.kind !== 'object' && scriptRoleKey(item.role) === key && explicit(item)) possible.push(item)
    for (const item of panel.bubbles)
      if (item.kind !== 'sfx' && scriptRoleKey(item.speaker) === key && isPersonSpeaker(panel, item.speaker) && explicit(item)) possible.push(item)
  }
  const manual = possible.filter(item => item.roleBindingSource === 'manual')
  const choices = (manual.length ? manual : possible).map(targetChoice)
  const first = choices[0]
  return first && choices.every(choice => choice.id === first.id) ? first : undefined
}

export function roleBindingFor(project: Project, role?: string, previous?: RoleTarget, page?: Page): BindingChoice {
  if (!scriptRoleKey(role)) return { id: null, source: undefined }
  if (previous && explicit(previous)) return targetChoice(previous)
  const fromPage = page && previousRole(page, role!)
  if (fromPage) return fromPage
  const remembered = rememberedRole(project, role)
  // Preserve even a stale ID as a visible unresolved binding. Never fall through
  // to the shared library's same-name character when an explicit ID is missing.
  if (remembered) return { id: remembered.characterId, source: 'project' }
  const matched = matchLibraryId(project, 'characters', role?.trim())
  return { id: matched, source: matched ? 'automatic' : undefined }
}

export function bindRoleOnPage(page: Page, role: string, characterId: string | null) {
  const key = scriptRoleKey(role)
  if (!key) return
  for (const panel of page.panels) {
    for (const item of panel.cast) if (item.kind !== 'object' && scriptRoleKey(item.role) === key) {
      item.characterId = characterId
      item.roleBindingSource = 'manual'
    }
    for (const bubble of panel.bubbles)
      if (bubble.kind !== 'sfx' && scriptRoleKey(bubble.speaker) === key && isPersonSpeaker(panel, bubble.speaker)) {
        bubble.speakerId = characterId
        bubble.roleBindingSource = 'manual'
      }
  }
}

export function fillRememberedRoles(project: Project) {
  let count = 0
  const ids = new Set(project.characters.map(character => character.id))
  const lookup = new Map((project.scriptRoleBindings ?? []).map(binding => [scriptRoleKey(binding.role), binding.characterId]))
  for (const page of project.pages) for (const panel of page.panels) {
    for (const item of panel.cast) {
      if (item.kind === 'object' || explicit(item) || item.characterId !== null) continue
      const id = lookup.get(scriptRoleKey(item.role))
      if (!id || !ids.has(id)) continue
      item.characterId = id
      item.roleBindingSource = 'project'
      count++
    }
    for (const item of panel.bubbles) {
      if (item.kind === 'sfx' || explicit(item) || item.speakerId !== null || !isPersonSpeaker(panel, item.speaker)) continue
      const id = lookup.get(scriptRoleKey(item.speaker))
      if (!id || !ids.has(id)) continue
      item.speakerId = id
      item.roleBindingSource = 'project'
      count++
    }
  }
  return count
}
