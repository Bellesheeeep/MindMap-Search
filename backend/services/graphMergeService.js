// ==========================================
// 1. 基本工具函式
// ==========================================

function cleanString(value, fallback = '') {
  return typeof value === 'string' && value.trim()
    ? value.trim()
    : fallback
}

function normalizeLabel(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，。！？、；：,.!?;:"'「」『』（）()[\]【】]/g, '')
    .trim()
}

function uniqueStrings(values) {
  return [
    ...new Set(
      (Array.isArray(values) ? values : [])
        .map(value => cleanString(value))
        .filter(Boolean)
    )
  ]
}

// ==========================================
// 2. Paragraph Map
// ==========================================

function createParagraphMap(paragraphs) {
  const map = new Map()

  if (!Array.isArray(paragraphs)) {
    throw new Error('GraphMerge：paragraphs 必須是陣列')
  }

  for (const [index, paragraph] of paragraphs.entries()) {
    if (!paragraph || typeof paragraph !== 'object') {
      throw new Error(
        `Paragraph 第 ${index + 1} 筆資料格式錯誤`
      )
    }

    if (
      typeof paragraph.id !== 'string' ||
      !paragraph.id.trim()
    ) {
      throw new Error(
        `Paragraph 第 ${index + 1} 筆缺少有效 ID`
      )
    }

    if (
      typeof paragraph.text !== 'string' ||
      !paragraph.text.length
    ) {
      throw new Error(
        `Paragraph ${paragraph.id} 缺少原始文字`
      )
    }

    if (map.has(paragraph.id)) {
      throw new Error(
        `Paragraph ID 重複：${paragraph.id}`
      )
    }

    map.set(paragraph.id, paragraph)
  }

  return map
}

// ==========================================
// 3. Evidence Paragraph 定位
// ==========================================

function findParagraphByExactEvidence(
  evidenceText,
  paragraphs,
  hints = {}
) {
  if (
    typeof evidenceText !== 'string' ||
    !evidenceText.trim()
  ) {
    return null
  }

  let matches = paragraphs.filter(paragraph =>
    paragraph.text.includes(evidenceText)
  )

  if (matches.length === 0) {
    return null
  }

  const hasIndex =
    hints.paragraphIndex !== undefined &&
    hints.paragraphIndex !== null &&
    Number.isInteger(Number(hints.paragraphIndex))

  const hasPage =
    hints.page !== undefined &&
    hints.page !== null &&
    hints.page !== ''

  if (hasIndex || hasPage) {
    const filtered = matches.filter(paragraph => {
      if (
        hasIndex &&
        paragraph.paragraphIndex !== Number(hints.paragraphIndex)
      ) {
        return false
      }

      if (
        hasPage &&
        paragraph.page !== Number(hints.page)
      ) {
        return false
      }

      return true
    })

    if (filtered.length > 0) {
      matches = filtered
    }
  }

  // 只有唯一匹配才接受，避免錯誤歸屬。
  return matches.length === 1
    ? matches[0]
    : null
}

function resolveEvidenceParagraph(
  item,
  paragraphMap,
  paragraphs
) {
  const paragraphId =
    typeof item?.paragraphId === 'string'
      ? item.paragraphId.trim()
      : ''

  const evidenceText =
    typeof item?.evidenceText === 'string'
      ? item.evidenceText
      : ''

  if (!evidenceText.trim()) {
    return null
  }

  // 優先依照模型提供的 Paragraph ID 定位。
  const originalParagraph = paragraphMap.get(paragraphId)

  if (
    originalParagraph &&
    originalParagraph.text.includes(evidenceText)
  ) {
    return originalParagraph
  }

  // ID 不正確時，才依原文與位置重新定位。
  const matchedParagraph = findParagraphByExactEvidence(
    evidenceText,
    paragraphs,
    {
      paragraphIndex: item.paragraphIndex,
      page: item.page
    }
  )

  if (!matchedParagraph) {
    console.warn(
      '[GraphMerge] 無法唯一定位 Evidence：',
      {
        paragraphId,
        evidenceText
      }
    )

    return null
  }

  console.warn(
    '[GraphMerge] 已修正 Evidence Paragraph 對應：',
    {
      originalParagraphId: paragraphId,
      actualParagraphId: matchedParagraph.id
    }
  )

  return matchedParagraph
}

// ==========================================
// 4. Evidence 整併
// ==========================================

function mergeEvidence(
  items,
  paragraphMap,
  paragraphs
) {
  const evidenceItems = Array.isArray(items)
    ? items
    : []

  const evidenceMap = new Map()

  for (const item of evidenceItems) {
    if (!item || typeof item !== 'object') {
      continue
    }

    const evidenceText =
      typeof item.evidenceText === 'string'
        ? item.evidenceText
        : ''

    if (!evidenceText.trim()) {
      continue
    }

    // 只接受 Ollama 前段已確認為逐字匹配的 Evidence。
    if (
      item.evidenceVerified !== true ||
      item.verificationType !== 'EXACT_MATCH'
    ) {
      continue
    }

    const paragraph = resolveEvidenceParagraph(
      item,
      paragraphMap,
      paragraphs
    )

    if (!paragraph) {
      continue
    }

    // 再次進行原始文字完全比對。
    if (!paragraph.text.includes(evidenceText)) {
      continue
    }

    const key = JSON.stringify([
      paragraph.id,
      evidenceText
    ])

    if (evidenceMap.has(key)) {
      continue
    }

    evidenceMap.set(key, {
      paragraphId: paragraph.id,
      paragraphIndex: paragraph.paragraphIndex,
      page: paragraph.page ?? null,
      evidenceText,
      evidenceVerified: true,
      verificationType: 'EXACT_MATCH',

      // 保留後續 Evidence 驗證資訊。
      supportType: item.supportType ?? null,
      confidence:
        Number.isFinite(Number(item.confidence))
          ? Number(item.confidence)
          : null,
      reason: cleanString(item.reason),
      modelSupportType: item.modelSupportType ?? null
    })
  }

  return [...evidenceMap.values()]
}

// ==========================================
// 5. Concept 整併
// ==========================================

function mergeConceptNodes(
  conceptNodes,
  generatedGraph,
  paragraphMap,
  paragraphs
) {
  const mergedMap = new Map()
  const originalIdMap = new Map()

  let mergedCount = 0

  for (const node of conceptNodes) {
    const originalId = cleanString(node.id)

    if (!originalId) {
      throw new Error('GraphMerge：Concept 缺少 ID')
    }

    const label = cleanString(node.label, '未命名概念')
    const type = cleanString(node.type, 'concept')

    const documentId = cleanString(
      node.documentId,
      cleanString(
        generatedGraph.documentId,
        '__single_document__'
      )
    )

    // 只合併同一份文件中名稱與類型相同的 Concept。
    const key = [
      documentId,
      normalizeLabel(label),
      type
    ].join('|')

    let target = mergedMap.get(key)

    const nodeEvidence = mergeEvidence(
      node.evidence,
      paragraphMap,
      paragraphs
    )

    if (!target) {
      target = {
        ...node,

        id: originalId,
        documentId,
        label,
        description: cleanString(node.description),
        level: Math.max(1, Number(node.level) || 1),
        type,

        candidateIds: uniqueStrings(node.candidateIds),

        mergedNodeIds: uniqueStrings([
          ...(Array.isArray(node.mergedNodeIds)
            ? node.mergedNodeIds
            : []),
          originalId
        ]),

        keywords: uniqueStrings(node.keywords),

        evidence: nodeEvidence
      }

      mergedMap.set(key, target)
    } else {
      mergedCount++

      if (
        cleanString(node.description).length >
        cleanString(target.description).length
      ) {
        target.description = cleanString(node.description)
      }

      target.level = Math.min(
        target.level,
        Math.max(1, Number(node.level) || 1)
      )

      target.candidateIds = uniqueStrings([
        ...target.candidateIds,
        ...(Array.isArray(node.candidateIds)
          ? node.candidateIds
          : [])
      ])

      target.mergedNodeIds = uniqueStrings([
        ...target.mergedNodeIds,
        ...(Array.isArray(node.mergedNodeIds)
          ? node.mergedNodeIds
          : []),
        originalId
      ])

      target.keywords = uniqueStrings([
        ...target.keywords,
        ...(Array.isArray(node.keywords)
          ? node.keywords
          : [])
      ])

      target.evidence = mergeEvidence(
        [
          ...target.evidence,
          ...nodeEvidence
        ],
        paragraphMap,
        paragraphs
      )
    }

    originalIdMap.set(originalId, target.id)
  }

  return {
    mergedNodes: [...mergedMap.values()],
    originalIdMap,
    mergedCount
  }
}

// ==========================================
// 6. Edge 整併
// ==========================================

function mergeEdges(
  originalEdges,
  originalIdMap,
  nodes
) {
  const validIds = new Set(
    nodes.map(node => node.id)
  )

  const edgeMap = new Map()

  for (const edge of originalEdges) {
    if (!edge) continue

    const originalSource = String(edge.source ?? '')
    const originalTarget = String(edge.target ?? '')

    const source = originalSource === 'root'
      ? 'root'
      : originalIdMap.get(originalSource)

    const target = originalTarget === 'root'
      ? 'root'
      : originalIdMap.get(originalTarget)

    if (
      !source ||
      !target ||
      source === target ||
      !validIds.has(source) ||
      !validIds.has(target)
    ) {
      continue
    }

    const label = cleanString(edge.label, '包含')
    const key = `${source}|${target}|${label}`

    if (!edgeMap.has(key)) {
      edgeMap.set(key, {
        id: `e${edgeMap.size + 1}`,
        source,
        target,
        label
      })
    }
  }

  const edges = [...edgeMap.values()]

  // 只替沒有父節點的 Concept 補上 Root 關係。
  const incoming = new Set(
    edges.map(edge => edge.target)
  )

  for (const node of nodes) {
    if (
      node.id === 'root' ||
      incoming.has(node.id)
    ) {
      continue
    }

    edges.push({
      id: `e${edges.length + 1}`,
      source: 'root',
      target: node.id,
      label: '包含'
    })
  }

  return edges
}

// ==========================================
// 7. 最終 Evidence 驗證
// ==========================================

function validateFinalEvidence(
  nodes,
  paragraphMap
) {
  let validCount = 0
  let invalidCount = 0

  for (const node of nodes) {
    if (node.id === 'root') {
      node.evidence = []
      continue
    }

    const evidenceItems = Array.isArray(node.evidence)
      ? node.evidence
      : []

    node.evidence = evidenceItems.filter(item => {
      const paragraph = paragraphMap.get(item.paragraphId)

      const valid =
        paragraph &&
        typeof item.evidenceText === 'string' &&
        item.evidenceText.trim().length > 0 &&
        paragraph.text.includes(item.evidenceText) &&
        item.paragraphIndex === paragraph.paragraphIndex &&
        item.page === (paragraph.page ?? null) &&
        item.evidenceVerified === true &&
        item.verificationType === 'EXACT_MATCH'

      if (valid) {
        validCount++
      } else {
        invalidCount++
      }

      return Boolean(valid)
    })
  }

  return {
    validEvidenceCount: validCount,
    invalidEvidenceCount: invalidCount
  }
}

// ==========================================
// 8. Graph 整併主入口
// ==========================================

export async function mergeGraph(generatedGraph) {
  if (
    !generatedGraph ||
    !Array.isArray(generatedGraph.nodes) ||
    !Array.isArray(generatedGraph.edges)
  ) {
    throw new Error(
      'mergeGraph：generatedGraph 必須包含 nodes 與 edges'
    )
  }

  const paragraphs = Array.isArray(generatedGraph.paragraphs)
    ? generatedGraph.paragraphs
    : []

  const paragraphMap = createParagraphMap(paragraphs)

  const originalNodes = generatedGraph.nodes

  const root =
    originalNodes.find(node => node?.id === 'root') ||
    originalNodes.find(node => node?.type === 'root') ||
    {
      id: 'root',
      label: generatedGraph.title || '文件主題',
      description: generatedGraph.summary || '',
      level: 0,
      type: 'root'
    }

  const conceptNodes = originalNodes.filter(node =>
    node &&
    node.id !== 'root' &&
    node.type !== 'root'
  )

  const {
    mergedNodes,
    originalIdMap,
    mergedCount
  } = mergeConceptNodes(
    conceptNodes,
    generatedGraph,
    paragraphMap,
    paragraphs
  )

  const nodes = [
    {
      id: 'root',
      label: cleanString(root.label, '文件主題'),
      description: cleanString(root.description),
      level: 0,
      type: 'root',
      candidateIds: [],
      mergedNodeIds: [],
      keywords: [],
      evidence: []
    },
    ...mergedNodes
  ]

  const edges = mergeEdges(
    generatedGraph.edges,
    originalIdMap,
    nodes
  )

  const evidenceStats = validateFinalEvidence(
    nodes,
    paragraphMap
  )

  const graph = {
    documentId: generatedGraph.documentId ?? null,
    title: cleanString(
      generatedGraph.title,
      root.label
    ),
    summary: cleanString(generatedGraph.summary),
    nodes,
    edges,
    paragraphs
  }

  const stats = {
    originalConceptCount: conceptNodes.length,
    mergedConceptCount: nodes.length - 1,
    mergedDuplicateCount: mergedCount,
    paragraphCount: paragraphs.length,
    edgeCount: edges.length,
    evidenceCount: evidenceStats.validEvidenceCount,
    invalidEvidenceCount: evidenceStats.invalidEvidenceCount
  }

  console.log('[GraphMerge] 完成：', stats)

  return {
    graph,
    stats
  }
}