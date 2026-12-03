import { newCharacter, type Project } from './model'

export const characterManager = {
  add(project: Project) {
    const item = newCharacter()
    project.characters.push(item)
    return item.id
  },
  setArchived(project: Project, id: string, archived: boolean) {
    const item = project.characters.find(entry => entry.id === id)
    if (item) item.archived = archived || undefined
  },
}
