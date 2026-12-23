
import crypto from 'node:crypto'

// --------------------------------------------------
// 1. Configuration
// --------------------------------------------------

const OLLAMA_BASE_URL = (
  process.env.OLLAMA_BASE_URL ||
  process.env.OLLAMA_URL ||
  'http://localhost:11434'
).replace(/\/+$/, '')

const CHAT_MODEL =
  process.env.OLLAMA_CHAT_MODEL ||
  process.env.OLLAMA_MODEL ||
  'qwen3:8b'

const MAX_CANDIDATES = 5

// --------------------------------------------------
// 2. Utilities
// --------------------------------------------------

function cleanString(value, fallback = '') {
  return typeof value === 'string' && value.trim()
    ? value.trim()
    : fallback
}

function safeArray(value) {
  return Array.isArray(value) ? value : []
}

function getNodeId(node) {
  return node?.id || node?.nodeId || node?.originalNodeId
}

function getNodeLabel(node) {
  return node?.label || node?.name || node?.title || ''
}

function isConcept(node) {
  const type = String(
    node?.type || node?.nodeType || ''
  ).toLowerCase()

  return [
    'concept',
    'knowledge',
    'entity'
  ].includes(type)
}

function normalizeParagraph(paragraph) {
  return {
    id: paragraph.id || paragraph.paragraphId,
    text: String(paragraph.text ?? ''),
    paragraphIndex: paragraph.paragraphIndex,
    page: paragraph.page,
    documentId: paragraph.documentId,
    documentTitle: paragraph.documentTitle
  }
}

function normalizeCandidateNode(node) {
  return {
    nodeId: getNodeId(node),
    label: getNodeLabel(node),
    description: node.description || '',
    similarity: Number(node.similarity || node.score || 0)
  }
}

// --------------------------------------------------
// 3. Evidence Schema
// --------------------------------------------------

const EVIDENCE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          nodeId: { type: 'string' },
          supportType: {
            type: 'string',
            enum: [
              'SUPPORTED',
              'PARTIALLY_SUPPORTED',
              'NOT_SUPPORTED',
              'CONTRADICTED'
            ]
          },
          confidence: {
            type: 'number'
          },
          evidenceText: {
            type: 'string'
          },
          reason: {
            type: 'string'
          }
        },
        required: [
          'nodeId',
          'supportType',
          'confidence',
          'evidenceText',
          'reason'
        ]
      }
    }
  },
  required: ['results']
}

// --------------------------------------------------
// 4. Parse JSON
// --------------------------------------------------

function parseOllamaJson(content) {
  if (typeof content !== 'string') {
    throw new Error('Ollama 回傳內容不是字串')
  }

  let text = content.trim()

  text = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')

  try {
    return JSON.parse(text)
  } catch {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')

    if (start === -1 || end === -1 || end <= start) {
      throw new Error('無法解析 Ollama Evidence JSON')
    }

    return JSON.parse(text.slice(start, end + 1))
  }
}

// --------------------------------------------------
// 5. Exact evidence validation
// --------------------------------------------------

function verifyExactEvidence(
  paragraphText,
  evidenceText
) {
  if (
    typeof paragraphText !== 'string' ||
    typeof evidenceText !== 'string' ||
    !evidenceText.trim()
  ) {
    return false
  }

  return paragraphText.includes(evidenceText)
}

// --------------------------------------------------
// 6. Prompt
// --------------------------------------------------

function buildEvidencePrompt({
  paragraph,
  candidateNodes
}) {
  const candidates = candidateNodes.map(node => ({
    nodeId: node.nodeId,
    label: node.label,
    description: node.description
  }))

  return `
你是嚴謹的學術原文證據驗證系統。

請根據下方提供的原始段落，逐一判斷 Concept 是否受到原文支持。

【原始段落】
${paragraph.text}

【候選 Concepts】
${JSON.stringify(candidates, null, 2)}

【判斷規則】

1. 只能依據原始段落判斷。
2. 不可以使用外部知識。
3. SUPPORTED：原文直接支持 Concept。
4. PARTIALLY_SUPPORTED：原文只支持部分內容。
5. NOT_SUPPORTED：原文沒有足夠支持。
6. CONTRADICTED：原文與 Concept 描述明確矛盾。
7. evidenceText 必須是原始段落中的連續原文。
8. 不得改寫、摘要、翻譯或補充 evidenceText。
9. 若沒有直接證據，evidenceText 必須為空字串。
10. confidence 必須介於 0 到 1。
11. 每個 nodeId 都必須有一筆結果。
12. 不要輸出任何 JSON 以外的文字。

輸出格式：

{
  "results": [
    {
      "nodeId": "...",
      "supportType": "SUPPORTED",
      "confidence": 0.95,
      "evidenceText": "...",
      "reason": "..."
    }
  ]
}
`
}

// --------------------------------------------------
// 7. Call Ollama
// --------------------------------------------------

async function callOllamaEvidenceModel({
  paragraph,
  candidateNodes
}) {
  const prompt = buildEvidencePrompt({
    paragraph,
    candidateNodes
  })

  const response = await fetch(
    `${OLLAMA_BASE_URL}/api/chat`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: CHAT_MODEL,
        stream: false,
        format: EVIDENCE_JSON_SCHEMA,
        messages: [
          {
            role: 'system',
            content:
              '你是原文證據驗證模型。必須只依據使用者提供的原始段落，輸出符合 Schema 的 JSON。'
          },
          {
            role: 'user',
            content: prompt
          }
        ],
        options: {
          temperature: 0
        }
      })
    }
  )

  if (!response.ok) {
    const errorText = await response.text()

    throw new Error(
      `Ollama Evidence 驗證失敗：${response.status} ${errorText}`
    )
  }

  const data = await response.json()

  const content = data.message?.content

  if (!content) {
    throw new Error('Ollama 未回傳 Evidence 結果')
  }

  return parseOllamaJson(content)
}

// --------------------------------------------------
// 8. Normalize Result
// --------------------------------------------------

function normalizeEvidenceResult({
  paragraph,
  candidate,
  modelResult
}) {
  const modelSupportType =
    modelResult?.supportType || 'NOT_SUPPORTED'

  const evidenceText = String(
    modelResult?.evidenceText || ''
  ).trim()

  const evidenceVerified = verifyExactEvidence(
    paragraph.text,
    evidenceText
  )

  const confidence = Math.min(
    1,
    Math.max(
      0,
      Number(modelResult?.confidence || 0)
    )
  )

  let supportType = modelSupportType

  if (!evidenceVerified) {
    supportType = 'NOT_SUPPORTED'
  }

  if (![
    'SUPPORTED',
    'PARTIALLY_SUPPORTED',
    'NOT_SUPPORTED',
    'CONTRADICTED'
  ].includes(supportType)) {
    supportType = 'NOT_SUPPORTED'
  }

  return {
    nodeId: candidate.nodeId,
    label: candidate.label,
    description: candidate.description,

    paragraphId: paragraph.id,
    paragraphIndex: paragraph.paragraphIndex,
    page: paragraph.page,
    documentId: paragraph.documentId,

    supportType,
    modelSupportType,

    confidence,

    evidenceText: evidenceVerified
      ? evidenceText
      : '',

    evidenceVerified,

    verificationType: evidenceVerified
      ? 'EXACT_MATCH'
      : 'FAILED_EXACT_MATCH',

    reason: modelResult?.reason || '',

    similarity: candidate.similarity,

    verifiedAt: new Date().toISOString()
  }
}

// --------------------------------------------------
// 9. Verify Paragraph Evidence
// --------------------------------------------------

export async function verifyParagraphEvidence({
  paragraph,
  candidateNodes,
  maxCandidates = MAX_CANDIDATES
}) {
  const normalizedParagraph = normalizeParagraph(
    paragraph
  )

  if (!normalizedParagraph.text.trim()) {
    throw new Error('Paragraph 文字為空')
  }

  const candidates = safeArray(candidateNodes)
    .map(normalizeCandidateNode)
    .filter(node => node.nodeId && node.label)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, maxCandidates)

  if (candidates.length === 0) {
    return {
      paragraph: normalizedParagraph,
      results: [],
      verified: true
    }
  }

  const modelResult = await callOllamaEvidenceModel({
    paragraph: normalizedParagraph,
    candidateNodes: candidates
  })

  const modelResults = safeArray(modelResult.results)

  const resultMap = new Map(
    modelResults.map(result => [
      result.nodeId,
      result
    ])
  )

  const results = candidates.map(candidate => {
    const modelEvidence = resultMap.get(candidate.nodeId)

    return normalizeEvidenceResult({
      paragraph: normalizedParagraph,
      candidate,
      modelResult: modelEvidence || {
        supportType: 'NOT_SUPPORTED',
        confidence: 0,
        evidenceText: '',
        reason: '模型未回傳此 Concept 的驗證結果'
      }
    })
  })

  return {
    paragraph: normalizedParagraph,
    results,
    verified: true
  }
}

// --------------------------------------------------
// 10. Verify Paragraphs
// --------------------------------------------------

export async function verifyParagraphsEvidence({
  paragraphs,
  candidateNodes,
  maxCandidates = MAX_CANDIDATES
}) {
  const results = []

  for (const paragraph of safeArray(paragraphs)) {
    const result = await verifyParagraphEvidence({
      paragraph,
      candidateNodes,
      maxCandidates
    })

    results.push(...result.results)
  }

  return results
}

// --------------------------------------------------
// 11. Graph Evidence Integration
// --------------------------------------------------

export async function verifyGraphEvidence({
  graph,
  paragraphs,
  maxCandidates = MAX_CANDIDATES
}) {
  const safeGraph = {
    ...graph,
    nodes: safeArray(graph?.nodes),
    edges: safeArray(graph?.edges),
    paragraphs: safeArray(paragraphs)
  }

  const concepts = safeGraph.nodes.filter(isConcept)

  const paragraphMap = new Map(
    safeGraph.paragraphs.map(paragraph => [
      paragraph.id || paragraph.paragraphId,
      normalizeParagraph(paragraph)
    ])
  )

  const verificationResults = []

  for (const concept of concepts) {
    const conceptId = getNodeId(concept)

    const evidenceCandidates = safeArray(concept.evidence)
      .concat(safeArray(concept.evidences))
      .concat(safeArray(concept.sources))

    const associatedParagraphs = []

    for (const evidence of evidenceCandidates) {
      const paragraphId =
        evidence.paragraphId ||
        evidence.sourceParagraphId

      const paragraph = paragraphMap.get(paragraphId)

      if (paragraph) {
        associatedParagraphs.push(paragraph)
      }
    }

    // 如果 Concept 沒有 Evidence Paragraph 對應，
    // 不使用全文件盲目搜尋，以避免 P × C 過量模型呼叫。
    const uniqueParagraphs = [
      ...new Map(
        associatedParagraphs.map(p => [p.id, p])
      ).values()
    ]

    if (uniqueParagraphs.length === 0) {
      concept.evidence = []
      concept.evidenceVerification = {
        status: 'NO_PARAGRAPH_MAPPING',
        results: []
      }

      continue
    }

    const candidate = {
      nodeId: conceptId,
      label: getNodeLabel(concept),
      description: concept.description || '',
      similarity: 1
    }

    const conceptResults = []

    for (const paragraph of uniqueParagraphs) {
      const result = await verifyParagraphEvidence({
        paragraph,
        candidateNodes: [candidate],
        maxCandidates: 1
      })

      conceptResults.push(...result.results)
    }

    verificationResults.push(...conceptResults)

    const validEvidence = conceptResults.filter(result =>
      result.evidenceVerified &&
      [
        'SUPPORTED',
        'PARTIALLY_SUPPORTED'
      ].includes(result.supportType)
    )

    concept.evidence = validEvidence.map(result => ({
      paragraphId: result.paragraphId,
      paragraphIndex: result.paragraphIndex,
      page: result.page,
      evidenceText: result.evidenceText,
      supportType: result.supportType,
      confidence: result.confidence,
      evidenceVerified: result.evidenceVerified,
      verificationType: result.verificationType,
      reason: result.reason,
      verifiedAt: result.verifiedAt
    }))

    concept.evidenceVerification = {
      status: validEvidence.length
        ? 'VERIFIED'
        : 'NO_VALID_EVIDENCE',
      results: conceptResults
    }
  }

  const verificationStats = {
    totalConcepts: concepts.length,
    totalParagraphs: safeGraph.paragraphs.length,
    totalChecks: verificationResults.length,

    supported: verificationResults.filter(
      result => result.supportType === 'SUPPORTED'
    ).length,

    partiallySupported: verificationResults.filter(
      result => result.supportType === 'PARTIALLY_SUPPORTED'
    ).length,

    notSupported: verificationResults.filter(
      result => result.supportType === 'NOT_SUPPORTED'
    ).length,

    contradicted: verificationResults.filter(
      result => result.supportType === 'CONTRADICTED'
    ).length,

    exactMatchVerified: verificationResults.filter(
      result => result.evidenceVerified
    ).length,

    rejectedEvidence: verificationResults.filter(
      result => !result.evidenceVerified
    ).length
  }

  return {
    graph: safeGraph,
    verificationResults,
    verificationStats
  }
}

// --------------------------------------------------
// 12. Helpers
// --------------------------------------------------

export function getSupportedEvidenceResults(results) {
  return safeArray(results).filter(result =>
    result.evidenceVerified &&
    [
      'SUPPORTED',
      'PARTIALLY_SUPPORTED'
    ].includes(result.supportType)
  )
}

export function getEvidenceReviewResults(results) {
  return safeArray(results).filter(result =>
    [
      'PARTIALLY_SUPPORTED',
      'NOT_SUPPORTED',
      'CONTRADICTED'
    ].includes(result.supportType) ||
    !result.evidenceVerified
  )
}
