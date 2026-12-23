
import { randomUUID } from 'node:crypto'

import { analyzeDocument } from '../services/ollamaService.js'
import { mergeGraph } from '../services/graphMergeService.js'

import {
  verifyGraphEvidence
} from '../services/evidenceService.js'

import {
  saveKnowledgeGraph,
  getDocumentGraph,
  getCompleteGraph,
  cleanupDocumentGraph
} from '../services/knowledgeService.js'

// --------------------------------------------------
// 1. Utilities
// --------------------------------------------------

function cleanString(value, fallback = '') {
  return typeof value === 'string' && value.trim()
    ? value.trim()
    : fallback
}

function normalizeParagraphs(paragraphs) {
  if (!Array.isArray(paragraphs)) {
    return []
  }

  return paragraphs.map((paragraph, index) => ({
    id: paragraph.id || paragraph.paragraphId,
    text: String(paragraph.text || ''),
    paragraphIndex:
      paragraph.paragraphIndex ?? index,
    page: paragraph.page ?? null
  }))
}

function getGraphNodes(graph) {
  return Array.isArray(graph?.nodes)
    ? graph.nodes
    : []
}

function getGraphEdges(graph) {
  return Array.isArray(graph?.edges)
    ? graph.edges
    : []
}

// --------------------------------------------------
// 2. Upload / Generate / Save
// --------------------------------------------------

export async function generateDocumentGraph(req, res) {
  let documentId = null
  let saved = false

  try {
    const documentText = req.body?.documentText

    const title = cleanString(
      req.body?.title || req.body?.documentTitle,
      '未命名文件'
    )

    const sourcePages = req.body?.pages || []

    if (
      typeof documentText !== 'string' ||
      !documentText.trim()
    ) {
      return res.status(400).json({
        success: false,
        message:
          '缺少 documentText。請確認前端有將文件文字傳入後端。'
      })
    }

    documentId = randomUUID()

    // ----------------------------------------------
    // Step 1: LLM document analysis
    // ----------------------------------------------
    console.log('[STEP 1] 開始 Ollama 文件分析')
    const analysisResult = await analyzeDocument(
      documentText,
      title,
      sourcePages
    )

    console.log('[STEP 2] Ollama 分析完成')
    const generatedGraph =
      analysisResult?.graph ||
      analysisResult?.generatedGraph ||
      analysisResult

    if (
      !generatedGraph ||
      !Array.isArray(generatedGraph.nodes)
    ) {
      throw new Error(
        'Ollama 未產生有效 Graph Nodes'
      )
    }

    const originalParagraphs = normalizeParagraphs(
      analysisResult?.paragraphs ||
      generatedGraph.paragraphs ||
      []
    )

    if (originalParagraphs.length === 0) {
      throw new Error(
        '文件分析未產生有效 Paragraph，無法進行 Evidence 驗證'
      )
    }

    // ----------------------------------------------
    // Step 2: Graph Merge
    // ----------------------------------------------
    console.log('[STEP 3] 開始 Graph Merge')
    const mergeResult = await mergeGraph(
      generatedGraph
    )

    console.log('[STEP 4] Graph Merge 完成')
    const mergedGraph =
      mergeResult?.graph ||
      mergeResult

    const graphForVerification = {
      ...mergedGraph,
      paragraphs: originalParagraphs
    }

    // ----------------------------------------------
    // Step 3: Evidence Verification
    // ----------------------------------------------
    console.log('[STEP 5] 開始 Evidence 驗證')
    const evidenceResult = await verifyGraphEvidence({
      graph: graphForVerification,
      paragraphs: originalParagraphs,
      maxCandidates: 5
    })

    console.log('[STEP 6] Evidence 驗證完成')
    const verifiedGraph = evidenceResult.graph

    // ----------------------------------------------
    // Step 4: Save to Neo4j
    // ----------------------------------------------
    console.log('[STEP 7] 開始儲存 Neo4j')
    const saveResult = await saveKnowledgeGraph({
      documentId,
      title,
      summary:
        verifiedGraph.summary ||
        analysisResult.summary ||
        '',
      documentText,
      graph: verifiedGraph,
      paragraphs: originalParagraphs
    })

    console.log('[STEP 8] Neo4j 儲存完成')
    saved = true

    // ----------------------------------------------
    // Step 5: Read back stored graph
    // ----------------------------------------------
    console.log('[STEP 9] 開始讀取單份文件心智圖')
    const savedGraph = await getDocumentGraph(
      documentId
    )

    console.log('[STEP 10] 單份文件心智圖讀取完成')
    console.log('[STEP 11] 開始讀取完整知識圖譜')
    const completeGraph = await getCompleteGraph()
    console.log('[STEP 12] 完整知識圖譜讀取完成')
    // ----------------------------------------------
    // Step 6: Response
    // ----------------------------------------------

    return res.status(200).json({
      success: true,

      document: {
        documentId,
        title,
        summary:
          verifiedGraph.summary ||
          analysisResult.summary ||
          '',
        topicId: saveResult.topicId,
        topicName: saveResult.topicName
      },

      generatedGraph,

      mergeResult,

      evidenceVerification:
        evidenceResult.verificationStats,

      verificationResults:
        evidenceResult.verificationResults,

      mindmapGraph:
        savedGraph?.graph || {
          nodes: [],
          edges: []
        },

      graph: completeGraph,

      savedDocument: {
        documentId,
        title,
        summary:
          verifiedGraph.summary ||
          analysisResult.summary ||
          '',
        topicId: saveResult.topicId,
        topicName: saveResult.topicName
      }
    })
  } catch (error) {
    console.error(
      '[Document Controller] 文件處理失敗：',
      error
    )

    // 如果儲存中途失敗，嘗試清理該 Document 的資料。
    if (documentId && !saved) {
      try {
        await cleanupDocumentGraph(documentId)
      } catch (cleanupError) {
        console.error(
          '[Document Controller] 清理失敗：',
          cleanupError
        )
      }
    }

    return res.status(500).json({
      success: false,
      documentId,
      message: error.message || '文件處理失敗',
      error: error.message
    })
  }
}

// --------------------------------------------------
// 3. Get Document Graph
// --------------------------------------------------

export async function getDocumentGraphController(
  req,
  res
) {
  try {
    const documentId =
      req.params.documentId ||
      req.query.documentId

    if (!documentId) {
      return res.status(400).json({
        success: false,
        message: '缺少 documentId'
      })
    }

    const result = await getDocumentGraph(
      documentId
    )

    if (!result) {
      return res.status(404).json({
        success: false,
        message: '找不到指定文件'
      })
    }

    return res.status(200).json({
      success: true,
      document: result.document,
      topic: result.topic,
      graph: result.graph
    })
  } catch (error) {
    console.error(
      '[Document Controller] 讀取 Graph 失敗：',
      error
    )

    return res.status(500).json({
      success: false,
      message: error.message
    })
  }
}

// --------------------------------------------------
// 4. Get Complete Graph
// --------------------------------------------------

export async function getCompleteGraphController(
  req,
  res
) {
  try {
    const graph = await getCompleteGraph()

    return res.status(200).json({
      success: true,
      graph
    })
  } catch (error) {
    console.error(
      '[Document Controller] 讀取完整 Graph 失敗：',
      error
    )

    return res.status(500).json({
      success: false,
      message: error.message
    })
  }
}
