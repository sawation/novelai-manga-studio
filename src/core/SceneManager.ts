import { newScene, type Project } from './model'

export const sceneManager = {
  add(project: Project) {
    const item = newScene()
    project.scenes.push(item)
    return item.id
  },
  setArchived(project: Project, id: string, archived: boolean) {
    const item = project.scenes.find(entry => entry.id === id)
    if (item) item.archived = archived || undefined
  },
}
