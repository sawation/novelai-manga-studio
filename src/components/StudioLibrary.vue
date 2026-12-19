<script setup lang="ts">
import { computed, ref } from 'vue'
import { PhArchive, PhImage, PhPlus } from '@phosphor-icons/vue'
import { makeAsset, projectStorage } from '../core/ProjectStorage'
import { characterManager } from '../core/CharacterManager'
import { sceneManager } from '../core/SceneManager'
import { libraryLabel } from '../core/SharedLibrary'
import { fillRememberedRoles, scriptRoleKey, setRememberedRole } from '../core/RoleBindings'
import { useAssetPreviews } from '../core/previews'
import { useMangaEditor } from '../stores/MangaEditor'
import { characterPreciseReferences, preciseReferenceKinds, type Asset, type Character, type PreciseReference, type PreciseReferenceKind } from '../core/model'
import { maximumReferences, preciseReferenceLabels } from '../core/PreciseReferences'
import FormNumber from './FormNumber.vue'

const emit = defineEmits<{ error: [error: unknown] }>()
const editor = useMangaEditor()
const kind = ref<'characters' | 'scenes'>('characters')
const selected = ref('')
const importing = ref(false)
const showArchived = ref(false)
const bindingNotice = ref('')
const projectBindings = computed(() => editor.project?.scriptRoleBindings ?? [])
const bindableCharacters = computed(() => editor.project?.characters ?? [])
function changeProjectBinding(role: string, id: string | null) {
  editor.commit(draft => setRememberedRole(draft, role, id))
  bindingNotice.value = id ? '已更换，未来导入生效。' : '已解除，现有页面未修改。'
}
function fillBindings() {
  editor.commit(draft => {
    const count = fillRememberedRoles(draft)
    bindingNotice.value = count ? '已补齐 ' + count + ' 处角色或对白。' : '没有可补齐的角色或对白。'
  })
}
const records = computed(() => editor.project?.[kind.value] ?? [])
const visibleRecords = computed(() => records.value.filter(record => showArchived.value || !record.archived))
const item = computed(() => visibleRecords.value.find(value => value.id === selected.value)
  ?? visibleRecords.value.find(value => editor.project?.libraryPreferences?.[kind.value].includes(value.id))
  ?? visibleRecords.value[0])
const charFields = { appearance: '外貌描述', hair: '发型', eyes: '眼睛', body: '身材', clothing: '固定服装', voice: '性格与说话风格',
  prompt: '默认英文提示词', negative: '默认角色负面提示词' } as const
const sceneFields = { background: '背景描述', time: '时间', weather: '天气', lighting: '光照', space: '空间布局', prompt: '固定提示词' } as const
const fields = computed(() => Object.entries(kind.value === 'characters' ? charFields : sceneFields))
const character = computed(() => kind.value === 'characters' ? item.value as Character | undefined : undefined)
const preciseSlots = computed(() => preciseReferenceKinds.map(type => ({
  type, label: preciseReferenceLabels[type], references: character.value ? characterPreciseReferences(character.value, type) : [],
})))
const imageIds = computed(() => new Set([
  item.value?.referenceId, ...preciseSlots.value.flatMap(slot => slot.references.map(reference => reference.assetId)),
].filter((id): id is string => !!id)))
const images = useAssetPreviews(imageIds, error => emit('error', error))
const textValue = (event: Event) => (event.target as HTMLInputElement).value

function add() {
  editor.commit(draft => { selected.value = (kind.value === 'characters' ? characterManager : sceneManager).add(draft) })
}
function toggleArchive() {
  const record = item.value
  if (!record) return
  editor.commit(draft => {
    (kind.value === 'characters' ? characterManager : sceneManager).setArchived(draft, record.id, !record.archived)
  })
}
function change(key: string, value: string | string[] | null) {
  const id = item.value?.id
  editor.commit(draft => {
    const target = draft[kind.value].find(record => record.id === id)
    if (target) Object.assign(target, { [key]: value })
  })
}
function get(key: string) {
  return (item.value as unknown as Record<string, string> | undefined)?.[key] ?? ''
}
function presets(key: 'outfits' | 'expressions', event: Event) {
  change(key, [...new Set(textValue(event).split(/\r?\n/).map(value => value.trim()).filter(Boolean))])
}
function changePreciseReference(type: PreciseReferenceKind, assetId: string, change: Partial<PreciseReference> | null) {
  const id = character.value?.id
  editor.commit(draft => {
    const target = draft.characters.find(record => record.id === id)
    const references = target?.preciseReferences
    if (!target || !references) return
    const reference = characterPreciseReferences(target, type).find(item => item.assetId === assetId)
    if (!reference) return
    if (change) Object.assign(reference, change)
    else if (type === 'character') references.character = references.character?.filter(item => item.assetId !== assetId)
    else delete references.outfit
  })
}
async function image(event: Event, type?: PreciseReferenceKind) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  const current = item.value?.id
  const section = kind.value
  const doc = editor.project?.id
  input.value = ''
  if (!files.length || !current || importing.value) return
  importing.value = true
  try {
    const assets: Asset[] = []
    for (const file of type === 'character' ? files : files.slice(0, 1)) assets.push(await makeAsset(file, file.name))
    if (editor.project?.id !== doc) return
    for (const asset of assets) await projectStorage.putAsset(asset)
    if (editor.project?.id !== doc) return
    editor.commit(draft => {
      if (type) {
        const record = draft.characters.find(entry => entry.id === current)
        if (!record) return
        const references = record.preciseReferences ??= {}
        if (type === 'character') {
          references.character = [...references.character ?? [], ...assets.map(asset => ({ strength: 1, assetId: asset.id }))]
        } else {
          references.outfit = { strength: 1, ...references.outfit, assetId: assets[0]!.id }
        }
      } else {
        const record = draft[section].find(entry => entry.id === current)
        if (record) record.referenceId = assets[0]!.id
      }
    })
  } catch (error) { emit('error', error) }
  finally { importing.value = false }
}
</script>
<template>
  <div class="tabs">
    <button :aria-pressed="kind === 'characters'" @click="kind = 'characters'; selected = ''">角色库</button>
    <button :aria-pressed="kind === 'scenes'" @click="kind = 'scenes'; selected = ''">场景库</button>
  </div>
  <p class="muted">本机项目共用资料。归档的条目仍可在已引用它的分镜中使用。</p>
  <details v-if="kind === 'characters' && editor.project" class="inspector-section">
    <summary>本项目脚本角色绑定（{{ projectBindings.length }}）</summary>
    <p class="muted">这里只改变未来导入。现有页面可单独补齐，不覆盖手动例外或已绑定的角色。</p>
    <p v-if="!projectBindings.length" class="muted">从分镜或对白选择角色时，勾选「本项目记住此绑定」。</p>
    <div v-for="binding in projectBindings" :key="scriptRoleKey(binding.role)" class="button-row wrap">
      <label class="field grow"><span>{{ binding.role }}</span>
        <select :value="binding.characterId" :aria-label="'更换绑定 ' + binding.role"
          @change="changeProjectBinding(binding.role, textValue($event))">
          <option v-if="!bindableCharacters.some(item => item.id === binding.characterId)"
            :value="binding.characterId" disabled>绑定已失效 · 请重新选择</option>
          <option v-for="record in bindableCharacters.filter(item => !item.archived || item.id === binding.characterId)"
            :key="record.id" :value="record.id">{{ libraryLabel(bindableCharacters, record) }}</option>
        </select>
      </label>
      <button type="button" :aria-label="'解除绑定 ' + binding.role" @click="changeProjectBinding(binding.role, null)">解除</button>
    </div>
    <button v-if="projectBindings.length" type="button" @click="fillBindings">补齐已有页面未绑定的同名角色</button>
    <p v-if="bindingNotice" class="muted" role="status">{{ bindingNotice }}</p>
  </details>
  <div class="library-layout">
    <div class="entries">
      <button class="primary" @click="add"><PhPlus/>{{ kind === 'characters' ? '新建角色' : '新建场景' }}</button>
      <label v-if="records.some(record => record.archived)" class="check"><input v-model="showArchived" type="checkbox">显示归档</label>
      <button v-for="record in visibleRecords" :key="record.id" :class="{ selected: item?.id === record.id }"
        :title="libraryLabel(records, record)" @click="selected = record.id"><span class="truncate">{{ libraryLabel(records, record) }}{{ record.archived ? ' · 已归档' : '' }}</span></button>
    </div>
    <div v-if="item" class="dialog-form">
      <label class="field"><span>名称</span><input :value="item.name" maxlength="12000" @change="change('name', textValue($event))"></label>
      <section v-if="character" class="inspector-section" aria-label="NovelAI V5 精准参考">
        <strong>NovelAI V5 精准参考</strong>
        <p class="muted">人物参考可多选或分次添加。每格最多发送 {{ maximumReferences }} 张参考图，强度 0 的图会跳过。</p>
        <p v-if="importing" class="muted" role="status">正在添加参考图…</p>
        <div class="precise-reference-grid">
          <div v-for="slot in preciseSlots" :key="slot.type" class="precise-reference-slot">
            <strong>{{ slot.label }} <span v-if="slot.references.length" class="muted">{{ slot.references.length }} 张</span></strong>
            <div class="button-row">
              <label class="button file-button"><PhImage/>{{ slot.type === 'character' ? '添加图片' : slot.references.length ? '更换图片' : '选择图片' }}
                <input type="file" accept="image/*" :multiple="slot.type === 'character'" :disabled="importing"
                  :aria-label="'选择' + slot.label + '图片'" @change="image($event, slot.type)">
              </label>
            </div>
            <div v-for="(reference, index) in slot.references" :key="reference.assetId" class="precise-reference-item">
              <span v-if="images[reference.assetId]?.name" class="muted truncate">{{ images[reference.assetId]?.name }}</span>
              <img v-if="images[reference.assetId]" class="reference" :src="images[reference.assetId]?.src"
                :alt="slot.label + '第 ' + (index + 1) + ' 张预览'">
              <FormNumber :label="slot.label + '第 ' + (index + 1) + ' 张强度'" :value="reference.strength"
                :minimum="0" :maximum="5" :step=".05"
                @change="changePreciseReference(slot.type, reference.assetId, { strength: $event ?? 1 })"/>
              <label v-if="slot.type === 'character'" class="check">
                <input type="checkbox" :checked="reference.preferSameOutfit"
                  @change="changePreciseReference(slot.type, reference.assetId, { preferSameOutfit: ($event.target as HTMLInputElement).checked })">偏向同款服装
              </label>
              <div class="button-row">
                <button :aria-label="'移除' + slot.label + '第 ' + (index + 1) + ' 张'"
                  @click="changePreciseReference(slot.type, reference.assetId, null)">移除</button>
              </div>
            </div>
          </div>
        </div>
      </section>
      <div class="field-grid">
        <label v-for="[key, label] in fields" :key="key" class="field"><span>{{ label }}</span>
          <textarea :value="get(key)" maxlength="12000" rows="2" @change="change(key, textValue($event))"/>
        </label>
        <template v-if="kind === 'characters'">
          <label class="field"><span>服装预设，每行一项</span><textarea :value="(item as Character).outfits?.join('\n')" rows="2" @change="presets('outfits', $event)"/></label>
          <label class="field"><span>表情预设，每行一项</span><textarea :value="(item as Character).expressions?.join('\n')" rows="2" @change="presets('expressions', $event)"/></label>
        </template>
      </div>
      <img v-if="item.referenceId && images[item.referenceId]" class="reference" :src="images[item.referenceId]?.src" alt="参考图片">
      <div class="button-row wrap">
        <label class="button file-button"><PhImage/>选择参考图片<input type="file" accept="image/*" :disabled="importing" @change="image($event)"></label>
        <button v-if="item.referenceId" @click="change('referenceId', null)">移除参考图</button>
        <button @click="toggleArchive"><PhArchive/>{{ item.archived ? '恢复到共享库' : kind === 'characters' ? '归档角色' : '归档场景' }}</button>
      </div>
    </div>
    <p v-else class="muted">添加资料后，可在多个分镜中复用。</p>
  </div>
</template>
