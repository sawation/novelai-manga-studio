import { onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { projectStorage } from './ProjectStorage'
import type { Asset } from './model'

export type PreviewAsset = Pick<Asset, 'width' | 'height' | 'name'> & { src: string }
export type PreviewAssets = Record<string, PreviewAsset>

export function useAssetPreviews(ids: Ref<Set<string>>, onError: (error: unknown) => void) {
  const previews = shallowRef<PreviewAssets>({})
  watch(ids, async (wanted, previous, onCleanup) => {
    let current = true
    onCleanup(() => { current = false })
    const retained: PreviewAssets = {}
    for (const [id, preview] of Object.entries(previews.value)) {
      if (wanted.has(id)) retained[id] = preview
      else URL.revokeObjectURL(preview.src)
    }
    previews.value = retained
    try {
      const fresh = await Promise.all([...wanted].filter(id => !retained[id]).map(id => projectStorage.asset(id)))
      if (!current) return
      for (const asset of fresh) if (asset) {
        retained[asset.id] = { width: asset.width, height: asset.height, name: asset.name, src: URL.createObjectURL(asset.blob) }
      }
      previews.value = { ...retained }
    } catch (error) {
      if (current) onError(error)
    }
  }, { immediate: true })
  onScopeDispose(() => {
    for (const preview of Object.values(previews.value)) URL.revokeObjectURL(preview.src)
  })
  return previews
}
