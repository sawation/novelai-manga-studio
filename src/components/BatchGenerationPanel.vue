<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { PhSparkle } from '@phosphor-icons/vue'
import { useMangaEditor } from '../stores/MangaEditor'
import { useGenerationQueue } from '../stores/GenerationQueue'
import { batchPreview, type BatchIssue, type BatchMode } from '../core/GenerationBatch'
import type { NativeBridge } from '../core/NativeBridge'
import type { NovelAIAccount } from '../core/NovelAICost'

const props = defineProps<{ bridge: NativeBridge; tokenSaved: boolean; account?: NovelAIAccount;
  opusOnly: boolean; unavailable: boolean; importRequest: number }>()
const emit = defineEmits<{ refresh: []; saveImage: [assetId: string, name: string] }>()
const editor = useMangaEditor()
const queue = useGenerationQueue()
const open = ref(false)
const scope = ref<'page' | 'import' | 'selected' | 'project'>('page')
const mode = ref<BatchMode>('fill')
const checkedPages = ref<string[]>([])
const includeLocked = ref(false)
const reuseSeed = ref(false)
const appendOnly = ref(false)
const options = computed(() => ({ mode: mode.value, includeLocked: includeLocked.value, reuseSeed: reuseSeed.value,
  appendOnly: appendOnly.value, opusOnly: props.opusOnly }))
const ids = computed(() => scope.value === 'page' ? editor.page ? [editor.page.id] : []
  : scope.value === 'import' ? queue.latestImportIds
  : scope.value === 'selected' ? checkedPages.value
  : editor.project?.pages.map(page => page.id) ?? [])
const preview = computed(() => open.value && editor.project ? batchPreview(editor.project, ids.value, options.value, props.account) : undefined)
const estimate = computed(() => preview.value?.estimate)
const existing = computed(() => queue.batch && ['ready', 'running', 'paused'].includes(queue.batch.state))
const paidBlocked = computed(() => !!queue.batch && !queue.batch.options.opusOnly && props.opusOnly
  && queue.batch.tasks.some(job => ['pending', 'failed', 'unknown'].includes(job.state)))
const activeTask = computed(() => {
  const tasks = queue.batch?.tasks ?? []
  return tasks.find(job => job.id === queue.inFlight) ?? tasks.find(job => !['saved', 'skipped'].includes(job.state)) ?? tasks.at(-1)
})
const troublesome = computed(() => queue.busy ? [] : queue.batch?.tasks.filter(job => ['failed', 'unknown', 'received'].includes(job.state) || job.state === 'pending' && job.error) ?? [])
const skipped = computed(() => queue.batch?.tasks.filter(job => job.state === 'skipped').length ?? 0)
const saved = computed(() => queue.batch?.tasks.filter(job => job.state === 'saved').length ?? 0)
const pageTotal = computed(() => new Set(queue.batch?.tasks.map(task => task.pageId)).size)
const labels = { ready: '等待开始', running: '正在绘制', paused: '已暂停', stopped: '已停止', finished: '已结束' }
const state = { failed: '未完成', unknown: '结果未知', received: '已收到，待保存', pending: '等待发送', sending: '发送中', saved: '已保存', skipped: '已跳过' }
watch(() => props.importRequest, () => show('import', 'fill'))
watch(() => editor.project?.id, () => { open.value = false; checkedPages.value = [] })
watch(() => queue.busy, (value, previous) => { if (previous && !value) emit('refresh') })

function show(target: typeof scope.value, action: BatchMode) {
  scope.value = target
  mode.value = action
  includeLocked.value = false
  reuseSeed.value = false
  appendOnly.value = false
  if (!checkedPages.value.length && editor.page) checkedPages.value = [editor.page.id]
  open.value = true
}
function locate(item: Pick<BatchIssue, 'pageId' | 'panelId'>) {
  if (!editor.project?.pages.some(page => page.id === item.pageId)) return
  editor.selectPage(item.pageId)
  editor.select(item.panelId)
}
function start() {
  const project = editor.project
  const plan = preview.value
  if (!project || !plan || !props.tokenSaved || props.unavailable || queue.busy || existing.value) return
  if (plan.issues.length || !plan.jobs.length) return
  open.value = false
  void queue.start(project, plan, options.value, props.bridge)
}
function allowRetry(id: string) {
  if (window.confirm('上次结果未知，重试可能再消耗额度。是否将此项放回待绘队列？')) void queue.resolveTask(id, 'retry')
}
function restore() {
  if (window.confirm('恢复该批次重绘前各格的显示图？新候选会完整保留。')) void queue.rollback()
}
</script>

<template>
  <div class="batch-generation">
    <div class="button-row wrap">
      <button :disabled="queue.busy || unavailable" @click="show('page', 'fill')"><PhSparkle/>补齐本页</button>
      <button :disabled="queue.busy || unavailable" @click="show('page', 'redraw')">重绘本页</button>
      <button :disabled="queue.busy || unavailable" @click="show(queue.latestImportIds.length ? 'import' : 'selected', 'fill')">批量绘制</button>
    </div>
    <button v-if="queue.latestImportIds.length" :disabled="queue.busy || unavailable"
      @click="show('import', 'fill')">绘制本次导入的 {{ queue.latestImportIds.length }} 页</button>

    <section v-if="preview" class="confirmation" aria-label="批量绘制预检">
      <strong>批量绘制预检</strong>
      <label class="field"><span>绘制范围</span>
        <select v-model="scope">
          <option value="page">当前页</option>
          <option value="import" :disabled="!queue.latestImportIds.length">本次导入</option>
          <option value="selected">指定页面</option>
          <option value="project">全项目</option>
        </select>
      </label>
      <div v-if="scope === 'selected'" class="batch-pages">
        <label v-for="page in editor.project?.pages" :key="page.id" class="check">
          <input v-model="checkedPages" type="checkbox" :value="page.id">{{ page.name }}
        </label>
      </div>
      <label class="field"><span>绘制模式</span>
        <select v-model="mode"><option value="fill">补齐缺图</option><option value="redraw">全部重绘</option></select>
      </label>
      <label class="check"><input v-model="includeLocked" type="checkbox">包含锁定格</label>
      <template v-if="mode === 'redraw'">
        <label class="check"><input v-model="reuseSeed" type="checkbox">沿用原 Seed（从显示候选或格设置开始）</label>
        <label class="check"><input v-model="appendOnly" type="checkbox">仅追加，不切换</label>
      </template>
      <p>选中 {{ preview.pages.length }} 页 · 待绘 {{ preview.pendingPageCount }} 页 · {{ preview.jobs.length }} 格 · {{ estimate?.count }} 张</p>
      <p v-if="estimate">预计 {{ estimate.minimum === estimate.maximum ? estimate.maximum : estimate.minimum + '–' + estimate.maximum }} Anlas
        · 精准参考附加费 {{ estimate.referenceFee }} Anlas（已计入）</p>
      <p v-if="opusOnly" class="muted">仅按 Opus 条件发送；每张发送前检查账户，不符合即暂停，不自动改为扣费模式。</p>
      <p v-else class="warning">允许按 NovelAI 规则使用 Anlas。本批按上述范围逐张发送，不再逐张确认。</p>
      <p v-if="!preview.jobs.length" class="muted">没有待绘候选，不会发送请求。</p>
      <p v-if="existing" class="warning">已有未结束批次。请先继续或停止该批次。</p>
      <ul v-if="preview.issues.length" class="warning">
        <li v-for="(issue, i) in preview.issues" :key="i">
          <button @click="locate(issue)">{{ issue.where }}</button>：{{ issue.message }}
        </li>
      </ul>
      <ul v-if="preview.warnings.length" class="warning">
        <li v-for="(issue, i) in preview.warnings" :key="i">
          <button v-if="issue.pageId" @click="locate(issue)">{{ issue.where }}</button><span v-else>{{ issue.where }}</span>：{{ issue.message }}
        </li>
      </ul>
      <details v-if="preview.skipped.length"><summary>跳过 {{ preview.skipped.length }} 格</summary>
        <ul><li v-for="item in preview.skipped" :key="item.panelId">{{ item.where }}：{{ item.message }}</li></ul>
      </details>
      <div class="button-row wrap">
        <button class="primary" :disabled="!tokenSaved || !queue.ready || queue.busy || unavailable || !!existing || !!preview.issues.length || !preview.jobs.length"
          @click="start">开始绘制</button>
        <button @click="open = false">取消</button>
      </div>
    </section>

    <section v-if="queue.batch || queue.busy || queue.feedback" class="confirmation" aria-label="绘制队列">
      <label v-if="queue.recent.length > 1" class="field"><span>历史批次</span>
        <select :value="queue.batch?.id" :disabled="queue.busy" @change="queue.selectBatch(($event.target as HTMLSelectElement).value)">
          <option v-for="entry in queue.recent" :key="entry.id" :value="entry.id">{{ new Date(entry.startedAt).toLocaleString() }} · {{ labels[entry.state] }}</option>
        </select>
      </label>
      <strong>{{ queue.batch ? (queue.batch.options.mode === 'fill' ? '补齐' : '重绘') + ' · ' + labels[queue.batch.state] : '等待其他项目的当前结果保存' }}</strong>
      <p v-if="activeTask && queue.batch" role="status">
        第 {{ activeTask.pageOrder }}/{{ pageTotal }} 页 · 第 {{ activeTask.panelOrder }}/{{ activeTask.panelsOnPage }} 格 ·
        候选 {{ activeTask.index }}/{{ activeTask.count }} · 已保存 {{ saved }}/{{ queue.batch.tasks.length }}<span v-if="skipped"> · 已跳过 {{ skipped }}</span>
      </p>
      <p v-if="queue.batch && !queue.batch.rolledBack && queue.batch.state !== 'finished'" :class="paidBlocked ? 'warning' : 'muted'">
        {{ queue.batch.options.opusOnly ? '本批固定仅按 Opus 条件发送。' : '本批允许消耗 Anlas。' }}
        <span v-if="paidBlocked">若要继续付费批次，请先取消上方「仅按 Opus 条件发送」。</span>
      </p>
      <p v-if="queue.intent" class="muted">当前已发出的请求会继续接收，本批不会再发新请求。</p>
      <p v-if="queue.batch?.error" class="warning">{{ queue.batch.error }}</p>
      <p v-if="queue.feedback" class="warning">{{ queue.feedback }}</p>
      <div v-if="queue.batch" class="button-row wrap">
        <button v-if="queue.busy" :disabled="!!queue.intent" @click="queue.pause">暂停</button>
        <button v-if="queue.batch.state === 'running' || queue.batch.state === 'paused' || queue.batch.state === 'ready'"
          :disabled="queue.intent === 'stop'" @click="queue.stop">停止</button>
        <button v-if="queue.batch.state !== 'finished' && !queue.batch.rolledBack"
          :disabled="paidBlocked || queue.busy || unavailable || !tokenSaved || queue.batch.state === 'running'" @click="queue.resume(bridge)">继续</button>
        <button v-if="troublesome.some(job => job.state === 'failed') && !queue.batch.rolledBack" :disabled="paidBlocked || queue.busy || unavailable || !tokenSaved"
          @click="queue.resume(bridge, true)">仅重试失败项</button>
        <button v-if="queue.batch.options.mode === 'redraw' && saved && !queue.batch.rolledBack"
          :disabled="queue.busy || unavailable" @click="restore">恢复上一版（保留新候选）</button>
      </div>
      <ul v-if="troublesome.length">
        <li v-for="job in troublesome" :key="job.id">
          <button @click="locate(job)">{{ job.pageName }} · 第 {{ job.readingOrder ?? job.panelOrder }} 格 · 候选 {{ job.index }}</button>
          {{ state[job.state] }}：{{ job.error }}
          <div class="button-row wrap">
            <button v-if="job.state === 'unknown'" :disabled="queue.busy" @click="allowRetry(job.id)">重试未知结果（可能再扣费）</button>
            <button v-if="job.state === 'received'" :disabled="queue.busy" @click="queue.resolveTask(job.id, 'append')">保留为候选，不切换</button>
            <button v-if="job.state === 'received' && job.candidate" :disabled="queue.busy"
              @click="emit('saveImage', job.candidate.assetId, '批次暂存-' + job.id.slice(0, 8) + '.png')">保存暂存图</button>
            <button :disabled="queue.busy" @click="queue.resolveTask(job.id, 'skip')">跳过此项</button>
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.batch-generation { display: grid; gap: .65rem; }
.batch-pages { max-height: 10rem; overflow-y: auto; }
.batch-generation ul { max-height: 14rem; overflow-y: auto; }
.batch-generation li { margin-block: .3rem; }
</style>
