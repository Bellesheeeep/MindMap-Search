
const API_URL = (
  import.meta.env.VITE_API_URL || 'http://localhost:3000'
).replace(/\/+$/, '')

// ==========================================
// API 路徑設定
// ==========================================

const API_ENDPOINTS = {
  // 後端測試
  test: '/test',

  // 文件相關
  generateDocument: '/api/documents/generate',
  documents: '/api/documents/',
  documentGraph: (documentId) =>
    `/api/documents/${encodeURIComponent(documentId)}/graph`,
  completeGraph: '/api/documents/graph',

  // 語意搜尋相關
  searchConcepts: '/api/semantic-search/concepts',
  searchParagraphs: '/api/semantic-search/paragraphs',
  answerQuestion: '/api/semantic-search/question'
}

// ==========================================
// 共用工具：解析 API 回應
// ==========================================

async function parseResponse(response) {
  const contentType = response.headers.get('content-type') || ''

  let result

  if (contentType.includes('application/json')) {
    result = await response.json()
  } else {
    const text = await response.text()

    throw new Error(
      `後端回傳非 JSON 格式：${text || response.statusText}`
    )
  }

  if (!response.ok) {
    throw new Error(
      result?.message ||
      result?.error ||
      `HTTP 錯誤：${response.status}`
    )
  }

  if (result?.success === false) {
    throw new Error(
      result?.message ||
      result?.error ||
      'API 執行失敗'
    )
  }

  return result
}

// ==========================================
// 共用工具：檢查 Graph 格式
// ==========================================

function isValidGraph(graph) {
  return (
    graph &&
    Array.isArray(graph.nodes) &&
    Array.isArray(graph.edges)
  )
}

function normalizeGraph(graph) {
  if (!isValidGraph(graph)) {
    return {
      nodes: [],
      edges: []
    }
  }

  return {
    ...graph,
    nodes: graph.nodes,
    edges: graph.edges
  }
}

// ==========================================
// 1. 測試後端連線
// ==========================================

export async function testBackend() {
  try {
    const response = await fetch(
      `${API_URL}${API_ENDPOINTS.test}`
    )

    return await parseResponse(response)
  } catch (error) {
    console.error('後端連線測試失敗：', error)
    throw error
  }
}

// ==========================================
// 2. 上傳文件並產生知識圖譜
// ==========================================

export async function analyzeDocumentController({
  documentText,
  documentTitle,
  title,
  pages = []
}) {
  try {
    if (
      typeof documentText !== 'string' ||
      !documentText.trim()
    ) {
      throw new Error('文件內容 documentText 不可為空')
    }

    const finalTitle =
      documentTitle ||
      title ||
      '未命名文件'

    const response = await fetch(
      `${API_URL}${API_ENDPOINTS.generateDocument}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          documentText,
          documentTitle: finalTitle,
          title: finalTitle,
          pages
        })
      }
    )

    const result = await parseResponse(response)

    // Controller 回傳的是頂層 generatedGraph
    const generatedGraph = normalizeGraph(
      result.generatedGraph
    )

    if (
      !isValidGraph(result.generatedGraph) ||
      generatedGraph.nodes.length === 0
    ) {
      throw new Error(
        '文件分析成功，但後端沒有回傳有效的 generatedGraph'
      )
    }

    return {
      success: true,

      document: result.document || null,

      generatedGraph,

      // 儲存後的單份文件心智圖
      mindmapGraph: normalizeGraph(
        result.mindmapGraph
      ),

      // 合併結果
      mergeResult: result.mergeResult || null,

      // 證據驗證結果
      evidenceVerification:
        result.evidenceVerification || null,

      verificationResults:
        result.verificationResults || [],

      // 全部文件的知識圖譜
      graph: normalizeGraph(result.graph),

      savedDocument: result.savedDocument || null
    }

  } catch (error) {
    console.error('文件分析失敗：', error)
    throw error
  }
}

// ==========================================
// 3. 取得文件列表
// ==========================================

export async function getDocuments() {
  try {
    const response = await fetch(
      `${API_URL}${API_ENDPOINTS.documents}`
    )

    const result = await parseResponse(response)

    return (
      result.documents ||
      result.data ||
      []
    )

  } catch (error) {
    console.error('取得文件列表失敗：', error)
    throw error
  }
}

// ==========================================
// 4. 取得單份文件的心智圖
// ==========================================

export async function getDocumentGraph(documentId) {
  try {
    if (!documentId) {
      throw new Error('缺少 documentId')
    }

    const response = await fetch(
      `${API_URL}${API_ENDPOINTS.documentGraph(documentId)}`
    )

    const result = await parseResponse(response)

    return {
      success: true,

      document: result.document || null,

      topic: result.topic || null,

      graph: normalizeGraph(result.graph)
    }

  } catch (error) {
    console.error('取得單份文件心智圖失敗：', error)
    throw error
  }
}

// ==========================================
// 5. 取得所有文件的完整知識圖譜
// ==========================================

export async function getCompleteGraph() {
  try {
    const response = await fetch(
      `${API_URL}${API_ENDPOINTS.completeGraph}`
    )

    const result = await parseResponse(response)

    return {
      success: true,
      graph: normalizeGraph(result.graph)
    }

  } catch (error) {
    console.error('取得完整知識圖譜失敗：', error)
    throw error
  }
}

// ==========================================
// 6. 語意搜尋：知識問答
// ==========================================

export async function searchKnowledge(
  query,
  options = {}
) {
  try {
    if (!query || !query.trim()) {
      throw new Error('搜尋問題不可為空')
    }

    const {
      limit = 10,
      minScore = 0.2,
      documentId = null
    } = options

    const response = await fetch(
      `${API_URL}${API_ENDPOINTS.answerQuestion}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          query,
          limit,
          minScore,
          documentId
        })
      }
    )

    const result = await parseResponse(response)

    return {
      success: true,

      answer: result.answer || '',

      sources: result.sources || [],

      results: result.results || [],

      nodes: result.nodes || [],

      ...result
    }

  } catch (error) {
    console.error('知識問答失敗：', error)
    throw error
  }
}

// ==========================================
// 7. 語意搜尋：搜尋概念
// ==========================================

export async function searchConcepts(
  query,
  options = {}
) {
  try {
    if (!query || !query.trim()) {
      throw new Error('概念搜尋內容不可為空')
    }

    const {
      limit = 10,
      minScore = 0.2,
      documentId = null
    } = options

    const response = await fetch(
      `${API_URL}${API_ENDPOINTS.searchConcepts}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          query,
          limit,
          minScore,
          documentId
        })
      }
    )

    const result = await parseResponse(response)

    return {
      success: true,
      results: result.results || []
    }

  } catch (error) {
    console.error('概念搜尋失敗：', error)
    throw error
  }
}

// ==========================================
// 8. 語意搜尋：搜尋相關段落
// ==========================================

export async function searchParagraphs(
  query,
  options = {}
) {
  try {
    if (!query || !query.trim()) {
      throw new Error('段落搜尋內容不可為空')
    }

    const {
      limit = 10,
      minScore = 0.2,
      documentId = null
    } = options

    const response = await fetch(
      `${API_URL}${API_ENDPOINTS.searchParagraphs}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          query,
          limit,
          minScore,
          documentId
        })
      }
    )

    const result = await parseResponse(response)

    return {
      success: true,
      results: result.results || []
    }

  } catch (error) {
    console.error('段落搜尋失敗：', error)
    throw error
  }
}
