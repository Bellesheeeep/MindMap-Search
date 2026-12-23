
<script setup>
import {
  ref,
  onMounted,
  computed,
  nextTick
} from 'vue'
import FileUploader from './components/FileUploader.vue'
import MindMap from './components/MindMap.vue'
import { extractDocument } from './services/documentParser.js'
import {
  testBackend,
  analyzeDocumentController,
  getDocuments,
  getDocumentGraph,
  getCompleteGraph,
  searchKnowledge
} from './services/api.js'
import { layoutGraph } from './services/graphLayout.js'

const backendMessage = ref('正在連線後端...')

const nodes = ref([])
const edges = ref([])

const loading = ref(false)
const error = ref('')
const documentTitle = ref('')
const summary = ref('')
// AI 語意搜尋與問答
const searchQuery = ref('')
const searching = ref(false)
const searchError = ref('')
const searchResponse = ref(null)

// 搜尋結果來源的展開狀態
const expandedSources = ref(true)

// 歷史紀錄與目前選取的文件
const documentHistory = ref([])
const currentDocumentId = ref('')
const currentTopicId = ref('')
const currentTopicName = ref('')
const viewMode = ref('document')

const mindMapRef = ref(null)

const displaySummary = computed(() => {
  const text = String(summary.value || '').trim()
  return text.length <= 240
    ? text
    : text.slice(0, 240) + '……'
})

/**
 * 取得搜尋結果真正對應的心智圖節點 ID。
 *
 * 注意：不使用一般 id，避免把 Paragraph ID、
 * Evidence ID 誤當成 Concept ID。
 */
function getSearchNodeId(item = {}) {
  const candidates = [
    item.conceptId,
    item.originalNodeId,
    item.nodeId
  ]

  const value = candidates.find(item =>
    item !== null &&
    item !== undefined &&
    String(item).trim() !== ''
  )

  return value === undefined ? '' : String(value)
}

/**
 * 統一 Evidence 欄位格式。
 */
function normalizeSearchEvidence(evidence = {}) {
  return {
    ...evidence,

    conceptId: getSearchNodeId(evidence),

    label:
      evidence.label ||
      evidence.conceptLabel ||
      evidence.nodeLabel ||
      '未命名概念',

    evidenceText:
      evidence.evidenceText ||
      evidence.text ||
      '',

    paragraphId:
      evidence.paragraphId || '',

    paragraphIndex:
      evidence.paragraphIndex ?? null,

    page:
      evidence.page ?? null,

    evidenceVerified:
      evidence.evidenceVerified === true,

    verificationType:
      evidence.verificationType || ''
  }
}

/**
 * 統一來源資料格式。
 */
function normalizeSearchSource(source = {}) {
  let rawEvidence = Array.isArray(source.evidence)
    ? source.evidence
    : []

  // 若後端直接將 Evidence 欄位放在搜尋結果本身，
  // 將該筆結果轉成一筆 Evidence。
  if (
    rawEvidence.length === 0 &&
    source.evidenceText
  ) {
    rawEvidence = [source]
  }

  return {
    ...source,

    documentId:
      source.documentId ||
      source.document?.id ||
      '',

    documentTitle:
      source.documentTitle ||
      source.title ||
      source.document?.title ||
      '未命名文件',

    text:
      source.text ||
      source.paragraphText ||
      source.paragraph?.text ||
      '',

    paragraphId:
      source.paragraphId ||
      source.paragraph?.id ||
      '',

    paragraphIndex:
      source.paragraphIndex ??
      source.paragraph?.paragraphIndex ??
      null,

    page:
      source.page ??
      source.paragraph?.page ??
      null,

    conceptId: getSearchNodeId(source),

    evidence: rawEvidence.map(
      normalizeSearchEvidence
    )
  }
}

/**
 * 將搜尋結果 ID 對應到目前 Vue Flow 圖譜節點。
 *
 * 優先比對 ID。
 * 只有沒有 ID 時，才允許用唯一的節點名稱比對。
 */
function findGraphNodeId(item = {}, evidence = null) {
  const targetId =
    getSearchNodeId(evidence || {}) ||
    getSearchNodeId(item)

  if (targetId) {
    const matchedNode = nodes.value.find(
      node => String(node.id) === targetId
    )

    if (matchedNode) {
      return String(matchedNode.id)
    }
  }

  const label =
    evidence?.label ||
    evidence?.conceptLabel ||
    item?.label ||
    item?.conceptLabel

  if (!label) {
    return ''
  }

  const matches = nodes.value.filter(node => {
    const nodeLabel =
      node.data?.label ||
      node.label ||
      ''

    return (
      String(nodeLabel).trim() ===
      String(label).trim()
    )
  })

  // 同名節點可能屬於不同概念，不能任意挑選。
  return matches.length === 1
    ? String(matches[0].id)
    : ''
}


// 把後端圖譜轉換成 Vue Flow 使用的格式
async function displayGraph(graph) {
  if (
    !graph ||
    !Array.isArray(graph.nodes) ||
    !Array.isArray(graph.edges)
  ) {
    throw new Error('心智圖資料格式錯誤。')
  }

  // 心智圖主要顯示 Topic 與 Concept
  const visibleNodes = graph.nodes.filter(node => {
    const type = String(node.type || '').toLowerCase()

    return [
      'topic',
      'concept'
    ].includes(type)
  })

  const visibleNodeIds = new Set(
    visibleNodes.map(node => String(node.id))
  )

  const flowNodes = visibleNodes.map(node => ({
    id: String(node.id),

    type: 'mindNode',

    position: {
      x: 0,
      y: 0
    },

    data: {
      label: node.label || node.displayName || '',

      description: node.description || '',

      level: node.level ?? 1,

      nodeType: String(node.type || 'concept').toLowerCase(),

      sourceTitles: node.sourceTitles || [],

      documentId: node.documentId || '',

      keywords: node.keywords || [],

      evidence: node.evidence || []
    }
  }))

  // 只保留兩端都是可顯示節點的關係
  const flowEdges = graph.edges
    .filter(edge => {
      return (
        visibleNodeIds.has(String(edge.source)) &&
        visibleNodeIds.has(String(edge.target))
      )
    })
    .map((edge, index) => ({
      id: String(edge.id ?? `edge-${index}`),

      source: String(edge.source),

      target: String(edge.target),

      label: edge.label || edge.type || '',

      type: 'smoothstep',

      animated: false
    }))

  const layoutedNodes = await layoutGraph(
    flowNodes,
    flowEdges
  )

  nodes.value = layoutedNodes
  edges.value = flowEdges
}

// 載入文件歷史清單
async function loadDocumentHistory() {
  try {
    documentHistory.value = await getDocuments()
  } catch (err) {
    console.error('載入文件歷史失敗：', err)
    error.value = `無法載入文件歷史：${err.message}`
  }
}

// 點選歷史文件，讀取該文件保存的原始圖譜
async function openDocument(documentId) {
  if (!documentId) {
    error.value = '缺少文件 ID，無法開啟文件。'
    return false
  }

  loading.value = true
  error.value = ''

  try {
    const result = await getDocumentGraph(documentId)

    if (!result?.graph) {
      throw new Error('後端沒有回傳文件圖譜。')
    }

    currentDocumentId.value =
      result.documentId || documentId

    currentTopicId.value = result.topicId || ''
    currentTopicName.value = result.topicName || ''
    documentTitle.value = result.title || ''
    summary.value = result.summary || ''

    viewMode.value = 'document'

    await displayGraph(result.graph)

    await nextTick()

    return true

  } catch (err) {
    console.error('開啟文件失敗：', err)

    error.value =
      err.message || '開啟文件失敗'

    return false

  } finally {
    loading.value = false
  }
}

// // 顯示同主題的整合心智圖
// async function openTopic(topicId, topicName) {
//   loading.value = true
//   error.value = ''

//   try {
//     const result = await getCompleteGraph(topicId)

//     currentDocumentId.value = ''
//     currentTopicId.value = topicId
//     currentTopicName.value = topicName || result.topic.name
//     documentTitle.value = result.topic.name
//     summary.value =
//       `此主題整合了 ${result.documentCount} 篇文件。`
//     viewMode.value = 'topic'

//     await displayGraph(result)
//   } catch (err) {
//     console.error('開啟主題圖譜失敗：', err)
//     error.value = err.message || '開啟主題圖譜失敗'
//   } finally {
//     loading.value = false
//   }
// }

/**
 * 搜尋相關文件，並顯示 AI 答案與原文出處。
 */
async function handleSearch() {
  const query = searchQuery.value.trim()

  if (!query) {
    searchError.value = '請輸入問題或關鍵字。'
    return
  }

  searching.value = true
  searchError.value = ''
  searchResponse.value = null

  // 清除上一個搜尋結果的節點高亮。
  mindMapRef.value?.clearHighlight?.()

  try {
    const result = await searchKnowledge(query)

    const rawResults = Array.isArray(result.results)
      ? result.results
      : []

    const rawSources = Array.isArray(result.sources)
      ? result.sources
      : []

    const sourceData =
      rawSources.length > 0
        ? rawSources
        : rawResults

    searchResponse.value = {
      query: result.query || query,

      answer:
        result.answer ||
        result.response ||
        '',

      sources: sourceData.map(
        normalizeSearchSource
      ),

      results: rawResults.map(
        normalizeSearchSource
      ),

      nodes: Array.isArray(result.nodes)
        ? result.nodes
        : []
    }

    if (
      !searchResponse.value.answer &&
      searchResponse.value.sources.length === 0 &&
      searchResponse.value.results.length === 0
    ) {
      searchError.value =
        '目前沒有取得 AI 答案或可顯示的搜尋來源。'
    } else if (!searchResponse.value.answer) {
      searchError.value =
        '已取得搜尋來源，但後端沒有回傳 AI 答案。'
    }

  } catch (err) {
    console.error('AI 語意搜尋失敗：', err)

    searchError.value =
      err.message ||
      '搜尋失敗，請確認後端與 Ollama 是否正常運作。'

  } finally {
    searching.value = false
  }
}


/**
 * 開啟搜尋來源文件，並定位到該來源對應的心智圖節點。
 *
 * evidence 可以是 source.evidence 中的單一證據節點，
 * 也可以直接使用 results 中的節點資料。
 */
async function openSearchSource(source, evidence = null) {
  searchError.value = ''

  const documentId =
    source?.documentId ||
    evidence?.documentId ||
    ''

  if (!documentId) {
    searchError.value =
      '這筆搜尋結果沒有 documentId，無法開啟來源文件。'

    return false
  }

  try {
    // 步驟一：切換到正確的文件圖譜。
    if (
      String(currentDocumentId.value) !== String(documentId) ||
      viewMode.value !== 'document'
    ) {
      const opened = await openDocument(documentId)

      if (!opened) {
        searchError.value =
          '無法開啟搜尋結果所屬的來源文件。'

        return false
      }
    }

    // 步驟二：等待圖譜及 Vue Flow 更新。
    await nextTick()

    // 步驟三：取得目前圖譜中真正存在的節點 ID。
    const targetNodeId =
      findGraphNodeId(source, evidence)

    if (!targetNodeId) {
      const label =
        evidence?.label ||
        source?.label ||
        '未知概念'

      searchError.value =
        `已開啟來源文件，但無法將概念「${label}」對應到心智圖節點。請檢查 conceptId 與 graph.nodes[].id 是否一致。`

      return false
    }

    // 步驟四：呼叫 MindMap.vue 的定位方法。
    const success =
      await mindMapRef.value?.focusNode(targetNodeId)

    if (!success) {
      searchError.value =
        `找到節點 ${targetNodeId}，但 Vue Flow 無法完成定位。`

      return false
    }

    return true

  } catch (err) {
    console.error('搜尋結果定位失敗：', err)

    searchError.value =
      err.message || '搜尋結果定位失敗。'

    return false
  }
}


/**
 * 按下 Enter 時搜尋；Shift + Enter 可換行（若改用 textarea）。
 */
function onSearchKeydown(event) {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    handleSearch()
  }
}

// 上傳並分析新文件
async function handleFile(file) {
  if (!file) {
    error.value = '沒有取得上傳的文件。'
    return
  }

  loading.value = true
  error.value = ''

  try {
    // 1. 使用結構化文件解析器
    const extracted = await extractDocument(file)

    if (!extracted || typeof extracted !== 'object') {
      throw new Error('文件解析器沒有回傳有效的資料物件。')
    }

    // 2. 取得解析結果
    const {
      documentText,
      pages = []
    } = extracted

    // 3. 確認文件文字有效
    if (
      typeof documentText !== 'string' ||
      !documentText.trim()
    ) {
      throw new Error('文件解析後沒有取得有效文字。')
    }

    // 4. 確認頁面及段落資料格式
    if (!Array.isArray(pages)) {
      throw new Error('文件解析結果中的 pages 必須是陣列。')
    }

    // 5. 將完整結構化資料傳送至後端
    const requestData = {
      documentText,
      title: file.name,
      pages
    }

    console.log('準備傳送的文件資料：', {
      title: requestData.title,
      documentTextLength: documentText.length,
      pageCount: pages.length,
    })

    const result = await analyzeDocumentController(requestData)

    // 6. 確認後端有回傳知識圖譜
    // 優先使用 Neo4j 儲存後重新讀取的心智圖。
    // 若後端沒有回傳 mindmapGraph，才使用 generatedGraph。
    const graph =
      result.mindmapGraph &&
      Array.isArray(result.mindmapGraph.nodes) &&
      Array.isArray(result.mindmapGraph.edges)
        ? result.mindmapGraph
        : result.generatedGraph

    if (
      !graph ||
      !Array.isArray(graph.nodes) ||
      !Array.isArray(graph.edges)
    ) {
      throw new Error('後端沒有回傳有效的心智圖資料。')
    }

    // 7. 更新文件資訊
    documentTitle.value =
      result.document?.title ||
      graph.title ||
      file.name

    summary.value =
      result.document?.summary ||
      graph.summary ||
      ''

    // 8. 更新文件 ID 與主題 ID
    currentDocumentId.value =
      result.document?.documentId ||
      result.document?.id ||
      result.documentId ||
      ''

    currentTopicId.value =
      result.document?.topicId ||
      result.topicId ||
      ''

    currentTopicName.value =
      result.document?.topicName ||
      result.topicName ||
      ''

    viewMode.value = 'document'

    // 9. 顯示心智圖
    await displayGraph(graph)

    // 10. 重新載入文件歷史
    await loadDocumentHistory()

    console.log('文件分析與儲存結果：', result)
    console.log('文件 ID：', currentDocumentId.value)
    console.log('主題 ID：', currentTopicId.value)

  } catch (err) {
    console.error('文件處理失敗：', err)

    error.value =
      err.message || '處理文件時發生錯誤。'

  } finally {
    loading.value = false
  }
}

onMounted(async () => {
  try {
    const result = await testBackend()
    backendMessage.value =
      result.message || '後端連線成功'
  } catch (err) {
    console.error(err)
    backendMessage.value = '後端連線失敗'
  }

  await loadDocumentHistory()
})
</script>

<template>

  <div class="app">

    <header class="header">

      <h1>
        AI 文件心智圖生成系統
      </h1>
      
      <p>
        使用 Ollama 分析文件、建立知識圖譜，並透過原文證據進行 AI 知識問答
      </p>

    </header>

    <main class="main">

      <aside class="sidebar">

        <!-- AI 語意搜尋與問答 -->
        <section class="search-panel">
          <h3>AI 知識問答</h3>

          <p class="search-description">
            輸入問題，搜尋相關文件並查看答案的原文依據。
          </p>

          <form class="search-form" @submit.prevent="handleSearch">
            <textarea
              v-model="searchQuery"
              class="search-input"
              placeholder="例如：大型語言模型如何協助建立知識圖譜？"
              rows="3"
              :disabled="searching"
              @keydown="onSearchKeydown"
            ></textarea>

            <button
              type="submit"
              class="search-button"
              :disabled="searching || !searchQuery.trim()"
            >
              {{ searching ? '正在搜尋與整理答案...' : '搜尋並回答' }}
            </button>
          </form>

          <p v-if="searchError" class="search-error">
            {{ searchError }}
          </p>

          <div v-if="searching" class="search-loading">
            正在比對概念、搜尋文件並整理原文證據……
          </div>
          
          <!-- 搜尋結果 -->
          <section
            v-if="searchResponse"
            class="search-result-panel"
          >
            <!-- AI 答案 -->
            <section class="answer-panel">
              <h4>AI 問答結果</h4>

              <p
                v-if="searchResponse.answer"
                class="answer-text"
              >
                {{ searchResponse.answer }}
              </p>

              <p
                v-else
                class="empty-source"
              >
                目前沒有取得 AI 答案，但仍可查看以下搜尋來源。
              </p>
            </section>

            <!-- 原始文件與證據 -->
            <section class="source-panel">
              <div class="source-heading">
                <h4>原始文件與證據</h4>

                <button
                  type="button"
                  class="text-button"
                  @click="expandedSources = !expandedSources"
                >
                  {{ expandedSources ? '收合來源' : '展開來源' }}
                </button>
              </div>

              <div v-if="expandedSources">
                <p
                  v-if="searchResponse.sources.length === 0"
                  class="empty-source"
                >
                  後端沒有回傳引用段落，請確認搜尋 API 的 sources。
                </p>

                <article
                  v-for="(source, index) in searchResponse.sources"
                  :key="`${source.documentId}-${source.paragraphId || source.paragraphIndex || index}`"
                  class="source-card"
                >
                  <!-- 文件資訊 -->
                  <div class="source-meta">
                    <strong>來源 {{ index + 1 }}</strong>

                    <span v-if="source.page != null">
                      第 {{ source.page }} 頁
                    </span>

                    <span v-else-if="source.paragraphIndex != null">
                      第 {{ source.paragraphIndex }} 段
                    </span>
                  </div>

                  <p class="source-document">
                    {{ source.documentTitle }}
                  </p>

                  <p
                    v-if="source.score != null && Number.isFinite(Number(source.score))"
                    class="source-score"
                  >
                    檢索分數：
                    {{ (Number(source.score) * 100).toFixed(1) }}%
                  </p>

                  <!-- 原始段落 -->
                  <div class="source-original">
                    <h5>原始文件段落</h5>

                    <p class="source-text">
                      {{ source.text || '沒有回傳原始段落內容。' }}
                    </p>
                  </div>

                  <!-- Concept 與 Evidence -->
                  <div
                    v-if="source.evidence.length > 0"
                    class="evidence-list"
                  >
                    <h5>相關心智圖概念與原文證據</h5>

                    <article
                      v-for="(evidence, evidenceIndex) in source.evidence"
                      :key="`${evidence.conceptId || evidence.label}-${evidenceIndex}`"
                      class="evidence-card"
                    >
                      <div class="evidence-header">
                        <strong>
                          {{ evidence.label }}
                        </strong>

                        <span
                          class="support-badge"
                          :class="{
                            unverified: !evidence.evidenceVerified
                          }"
                        >
                          {{
                            evidence.evidenceVerified
                              ? '原文精確匹配'
                              : '尚未驗證'
                          }}
                        </span>
                      </div>

                      <p
                        v-if="evidence.page != null || evidence.paragraphIndex != null"
                        class="evidence-location"
                      >
                        <span v-if="evidence.page != null">
                          第 {{ evidence.page }} 頁
                        </span>

                        <span v-if="evidence.paragraphIndex != null">
                          · 第 {{ evidence.paragraphIndex }} 段
                        </span>
                      </p>

                      <p class="evidence-text">
                        {{ evidence.evidenceText || '沒有回傳原文證據。' }}
                      </p>

                      <p
                        v-if="evidence.reason"
                        class="evidence-reason"
                      >
                        驗證理由：{{ evidence.reason }}
                      </p>

                      <p
                        v-if="evidence.verificationType"
                        class="evidence-reason"
                      >
                        驗證方式：{{ evidence.verificationType }}
                      </p>

                      <!-- 定位心智圖節點 -->
                      <button
                        type="button"
                        class="source-open-button"
                        :disabled="!source.documentId"
                        @click="openSearchSource(source, evidence)"
                      >
                        <span>定位「{{ evidence.label }}」節點</span>
                      </button>
                    </article>
                  </div>

                  <!-- 開啟整份文件 -->
                  <button
                    v-if="source.documentId"
                    type="button"
                    class="source-open-button"
                    @click="openSearchSource(source)"
                  >
                    開啟來源文件心智圖
                  </button>
                </article>
              </div>
            </section>

            <!-- 相關概念 -->
            <section
              v-if="searchResponse.results.length"
              class="related-panel"
            >
              <h4>相關概念與文件</h4>

              <article
                v-for="(item, index) in searchResponse.results"
                :key="`${item.documentId}-${item.conceptId || item.label}-${index}`"
                class="related-item"
              >
                <strong>
                  {{ item.label }}
                </strong>

                <p v-if="item.description">
                  {{ item.description }}
                </p>

                <small>
                  {{ item.documentTitle || '未命名文件' }}

                  <span v-if="typeof item.score === 'number'">
                    · 相似度 {{ (item.score * 100).toFixed(1) }}%
                  </span>
                </small>

                <p
                  v-if="item.evidenceText"
                  class="related-evidence"
                >
                  證據：{{ item.evidenceText }}
                </p>

                <button
                  v-if="item.documentId"
                  type="button"
                  class="source-open-button"
                  @click="openSearchSource(item)"
                >
                  定位心智圖節點
                </button>
              </article>
            </section>
          </section>
        </section>  

        <FileUploader
          @file-selected="handleFile"
        />

        <section class="history-panel">
          <h3>文件歷史紀錄</h3>

          <p v-if="documentHistory.length === 0">
            目前沒有已儲存的文件。
          </p>

          <div
            v-for="doc in documentHistory"
            :key="doc.documentId || doc.id"
            class="history-item"
          >
            <button
              class="history-document"
              :class="{
                active:
                  currentDocumentId ===
                  (doc.documentId || doc.id)
              }"
              @click="openDocument(doc.documentId || doc.id)"
            >
              <strong>{{ doc.title }}</strong>
              <small>{{ doc.topicName }}</small>
              <small>{{ doc.uploadedAt }}</small>
            </button>
          </div>
        </section>

        <div
          v-if="loading"
          class="loading"
        >
          <div class="spinner"></div>

          <p>
            Ollama 正在分析文件...
          </p>
        </div>

        <div
          v-if="error"
          class="error"
        >
          {{ error }}
        </div>

        <div
          v-if="documentTitle"
          class="document-info"
        >

          <h3>
            {{ documentTitle }}
          </h3>

          <p class="summary-text">
            {{ displaySummary }}
          </p>

        </div>

      </aside>

      <section class="graph-area">

        <MindMap
          ref="mindMapRef"
          :nodes="nodes"
          :edges="edges"
        />

      </section>

    </main>

  </div>

</template>

<style>

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  font-family:
    Arial,
    "Noto Sans TC",
    sans-serif;
}

.app {
  width: 100vw;
  height: 100vh;
  overflow: hidden;
}

.header {
  height: 80px;
  padding: 16px 28px;

  border-bottom:
    1px solid #e2e8f0;

  background: white;
}

.header h1 {
  margin: 0;
  font-size: 22px;
}

.header p {
  margin: 5px 0 0;
  color: #64748b;
}

.main {
  display: flex;

  width: 100%;
  height: calc(100vh - 80px);
}

.sidebar {
  width: 320px;

  padding: 20px;

  border-right:
    1px solid #e2e8f0;

  overflow-y: auto;
}

.graph-area {
  flex: 1;

  height: 100%;
}

.loading {
  margin-top: 20px;
  text-align: center;
}

.spinner {
  width: 30px;
  height: 30px;

  margin: auto;

  border:
    4px solid #e2e8f0;

  border-top-color:
    #4f46e5;

  border-radius: 50%;

  animation:
    spin 1s linear infinite;
}

@keyframes spin {

  to {
    transform: rotate(360deg);
  }

}

.error {
  margin-top: 20px;

  padding: 12px;

  border-radius: 8px;

  background: #fee2e2;

  color: #991b1b;
}

.document-info {
  margin-top: 25px;
}

.document-info h3 {
  font-size: 17px;
}

.document-info p {
  font-size: 13px;

  line-height: 1.6;

  color: #64748b;
}


.history-panel {
  margin-top: 20px;
}

.history-item {
  margin-bottom: 12px;
  padding: 10px;
  border: 1px solid #ddd;
  border-radius: 8px;
}

.history-document {
  display: flex;
  flex-direction: column;
  gap: 5px;
  width: 100%;
  padding: 8px;
  border: none;
  background: transparent;
  text-align: left;
  cursor: pointer;
}

.history-document.active {
  background: #e8f0fe;
  border-radius: 6px;
}

.history-document small {
  color: #666;
  overflow-wrap: anywhere;
}

.history-topic {
  margin-top: 6px;
  padding: 6px 10px;
  cursor: pointer;
}

/* AI 知識問答 */
.search-panel {
  margin-bottom: 24px;
  padding-bottom: 20px;
  border-bottom: 1px solid #e2e8f0;
}

.search-panel h3 {
  margin: 0 0 8px;
  font-size: 17px;
}

.search-description {
  margin: 0 0 12px;
  color: #64748b;
  font-size: 12px;
  line-height: 1.6;
}

.search-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.search-input {
  width: 100%;
  resize: vertical;
  padding: 10px;
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  font: inherit;
  font-size: 13px;
  line-height: 1.6;
}

.search-input:focus {
  outline: 2px solid #c7d2fe;
  border-color: #6366f1;
}

.search-button {
  width: 100%;
  padding: 10px 12px;
  border: none;
  border-radius: 8px;
  background: #4f46e5;
  color: white;
  font-weight: 600;
  cursor: pointer;
}

.search-button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.search-error {
  margin-top: 10px;
  padding: 10px;
  border-radius: 6px;
  background: #fee2e2;
  color: #991b1b;
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.search-loading {
  margin-top: 12px;
  color: #4f46e5;
  font-size: 12px;
  line-height: 1.6;
}

.answer-panel,
.related-panel {
  margin-top: 18px;
}

.answer-panel h4,
.related-panel h4 {
  margin: 0 0 10px;
  font-size: 14px;
}

.answer-text {
  margin: 0;
  padding: 12px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  color: #1e293b;
  font-size: 13px;
  line-height: 1.8;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.source-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 18px;
}

.text-button {
  padding: 4px 0;
  border: none;
  background: transparent;
  color: #4f46e5;
  font-size: 12px;
  cursor: pointer;
}

.source-card,
.related-item {
  margin-top: 10px;
  padding: 11px;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  background: white;
}

.source-meta {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  color: #64748b;
  font-size: 11px;
}

.source-document {
  margin: 8px 0;
  color: #334155;
  font-size: 12px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.source-text {
  margin: 0;
  color: #475569;
  font-size: 12px;
  line-height: 1.8;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.source-open-button {
  margin-top: 10px;
  padding: 6px 9px;
  border: 1px solid #c7d2fe;
  border-radius: 6px;
  background: #eef2ff;
  color: #3730a3;
  font-size: 11px;
  cursor: pointer;
}

.related-item strong {
  font-size: 13px;
  overflow-wrap: anywhere;
}

.related-item p {
  margin: 6px 0;
  color: #475569;
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.related-item small {
  color: #64748b;
  font-size: 11px;
  overflow-wrap: anywhere;
}

.empty-source {
  color: #64748b;
  font-size: 12px;
  line-height: 1.6;
}

.source-score {
  margin: 4px 0 8px;
  color: #64748b;
  font-size: 11px;
}

/* 已驗證證據區域 */
.evidence-list {
  margin-top: 14px;
}

.evidence-list h5 {
  margin: 0 0 8px;
  font-size: 12px;
  color: #334155;
}

.evidence-card {
  margin-top: 8px;
  padding: 10px;
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  background: #f8fafc;
}

.evidence-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.evidence-header strong {
  font-size: 12px;
  color: #1e293b;
  overflow-wrap: anywhere;
}

.support-badge {
  flex-shrink: 0;
  padding: 3px 7px;
  border-radius: 5px;
  background: #dcfce7;
  color: #166534;
  font-size: 10px;
}

.support-badge.partial {
  background: #fef3c7;
  color: #92400e;
}

.evidence-text {
  margin: 9px 0;
  padding: 9px;
  border-left: 3px solid #16a34a;
  background: white;
  color: #334155;
  font-size: 12px;
  line-height: 1.8;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.evidence-reason,
.evidence-confidence {
  margin: 6px 0;
  color: #64748b;
  font-size: 11px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.search-result-panel {
  margin-top: 16px;
}

.source-panel {
  margin-top: 18px;
}

.source-original {
  margin-top: 12px;
}

.source-original h5 {
  margin: 0 0 7px;
  color: #334155;
  font-size: 12px;
}

.evidence-location {
  margin: 5px 0;
  color: #64748b;
  font-size: 11px;
}

.support-badge.unverified {
  background: #fef3c7;
  color: #92400e;
}

.support-badge:not(.unverified) {
  background: #dcfce7;
  color: #166534;
}

.related-evidence {
  margin-top: 8px;
  padding: 8px;
  border-left: 3px solid #10b981;
  background: #f8fafc;
  color: #475569;
  font-size: 11px;
  line-height: 1.7;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.source-open-button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>