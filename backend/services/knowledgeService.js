
import driver from '../database/neo4j.js'
import { embedTexts } from './embeddingService.js'
import { randomUUID } from 'node:crypto'

// --------------------------------------------------
// 1. Utilities
// --------------------------------------------------

function getSession() {
  return driver.session()
}

function cleanString(value, fallback = '') {
  return typeof value === 'string' && value.trim()
    ? value.trim()
    : fallback
}

function normalizeText(value = '') {
  return String(value)
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeKeyword(value = '') {
  return normalizeText(value).toLowerCase()
}

function safeArray(value) {
  return Array.isArray(value) ? value : []
}

function uniqueArray(values) {
  return [...new Set(values.filter(Boolean))]
}

function getNodeId(node) {
  return node?.id || node?.nodeId || node?.originalNodeId
}

function getNodeLabel(node) {
  return node?.label || node?.name || node?.title || ''
}

function getNodeType(node) {
  return String(node?.type || node?.nodeType || '')
    .toLowerCase()
}

function isConcept(node) {
  const type = getNodeType(node)

  return (
    type === 'concept' ||
    type === 'keyword' ||
    type === 'knowledge' ||
    type === 'entity'
  )
}

function isKeywordNode(node) {
  return getNodeType(node) === 'keyword'
}

function toNeo4jNumber(value, fallback = 0) {
  const number = Number(value)

  return Number.isFinite(number) ? number : fallback
}

// --------------------------------------------------
// 2. Paragraph normalization
// --------------------------------------------------

function normalizeParagraphs(paragraphs = [], documentId) {
  return safeArray(paragraphs)
    .map((paragraph, index) => {
      const id = String(
        paragraph.id ||
        paragraph.paragraphId ||
        `paragraph-${index + 1}`
      )

      return {
        id,
        documentId,
        text: String(paragraph.text ?? ''),
        paragraphIndex: toNeo4jNumber(
          paragraph.paragraphIndex,
          index
        ),
        page: paragraph.page ?? null
      }
    })
    .filter(paragraph => paragraph.text.trim())
}

// --------------------------------------------------
// 3. Keyword extraction
// --------------------------------------------------

function extractConceptKeywords(concept) {
  const keywords = [
    ...safeArray(concept.keywords),
    ...safeArray(concept.tags)
  ]

  if (typeof concept.keyword === 'string') {
    keywords.push(concept.keyword)
  }

  return uniqueArray(
    keywords
      .map(value => {
        if (typeof value === 'string') {
          return value.trim()
        }

        return value?.name || value?.label || ''
      })
      .filter(Boolean)
  )
}

// --------------------------------------------------
// 4. Evidence normalization
// --------------------------------------------------

function extractEvidence(concept) {
  return safeArray(concept.evidence)
    .concat(safeArray(concept.evidences))
    .concat(safeArray(concept.sources))
}

function normalizeEvidenceRows({
  concept,
  paragraphs,
  documentId
}) {
  const paragraphMap = new Map(
    paragraphs.map(paragraph => [
      paragraph.id,
      paragraph
    ])
  )

  const rows = []

  for (const evidence of extractEvidence(concept)) {
    const paragraphId =
      evidence.paragraphId ||
      evidence.sourceParagraphId ||
      evidence.id

    let paragraph = paragraphMap.get(paragraphId)

    if (!paragraph && evidence.paragraphIndex != null) {
      paragraph = paragraphs.find(p =>
        p.paragraphIndex === Number(evidence.paragraphIndex) &&
        (
          evidence.page == null ||
          p.page == null ||
          String(p.page) === String(evidence.page)
        )
      )
    }

    if (!paragraph) {
      continue
    }

    const evidenceText = String(
      evidence.evidenceText ||
      evidence.text ||
      evidence.quote ||
      ''
    ).trim()

    if (!evidenceText) {
      continue
    }

    const verificationType = evidence.verificationType

    if (evidence.evidenceVerified !== true) {
      continue
    }

    if (verificationType !== 'EXACT_MATCH') {
      continue
    }

    const supportType =
      evidence.supportType ||
      evidence.modelSupportType ||
      'SUPPORTED'

    if (![
      'SUPPORTED',
      'PARTIALLY_SUPPORTED'
    ].includes(supportType)) {
      continue
    }

    // 僅允許原文逐字存在，不允許語意相似取代原文驗證。
        if (!paragraph.text.includes(evidenceText)) {
          continue
        }

    rows.push({
      paragraph,
      evidenceText,
      supportType,
      confidence: toNeo4jNumber(
        evidence.confidence,
        0
      ),
      reason: evidence.reason || '',
      verificationType,
      verifiedAt: evidence.verifiedAt || new Date().toISOString()
    })
  }

  return rows
}

// --------------------------------------------------
// 5. Graph normalization
// --------------------------------------------------

function normalizeGraph(graph = {}) {
  return {
    ...graph,
    nodes: safeArray(graph.nodes),
    edges: safeArray(graph.edges),
    paragraphs: safeArray(graph.paragraphs)
  }
}

function getTopicNode(graph) {
  return graph.nodes.find(node => {
    const type = getNodeType(node)

    return type === 'topic' || type === 'root'
  }) || graph.nodes[0] || null
}

function getConceptNodes(graph) {
  return graph.nodes.filter(node => {
    const type = getNodeType(node)

    return (
      type === 'concept' ||
      type === 'keyword' ||
      type === 'knowledge' ||
      type === 'entity'
    )
  })
}

// --------------------------------------------------
// 6. Keyword embedding
// --------------------------------------------------

async function getKeywordEmbedding(keyword) {
  const vectors = await embedTexts([keyword])
  const embedding = vectors?.[0]

  if (
    !Array.isArray(embedding) ||
    embedding.length === 0 ||
    !embedding.every(Number.isFinite)
  ) {
    throw new Error(
      `Keyword Embedding 無效：${keyword}`
    )
  }

  return embedding
}

// --------------------------------------------------
// 7. Save Document
// --------------------------------------------------
async function saveDocumentNode({
  session,
  documentId,
  title,
  summary,
  documentText
}) {
  await session.run(
    `
    MERGE (d:Document {id: $documentId})

    ON CREATE SET
      d.uploadedAt = datetime()

    SET
      d.title = $title,
      d.summary = $summary,
      d.documentText = $documentText,
      d.updatedAt = datetime()
    `,
    {
      documentId,
      title,
      summary,
      documentText
    }
  )
}

function getDatabaseConceptId(documentId, concept) {
  const originalId = getNodeId(concept)

  if (!originalId) {
    throw new Error(
      `Concept「${getNodeLabel(concept)}」缺少原始 ID`
    )
  }

  return `${documentId}:${String(originalId)}`
}

// --------------------------------------------------
// 8. Save Topic
// --------------------------------------------------
async function saveTopic({
  session,
  documentId,
  topicId,
  topicName,
  summary
}) {
  await session.run(
    `
    MATCH (d:Document {id: $documentId})

    MERGE (t:Topic {id: $topicId})

    ON CREATE SET
      t.createdAt = datetime()

    SET
      t.name = $topicName,
      t.description = $summary,
      t.documentId = $documentId,
      t.updatedAt = datetime()

    MERGE (d)-[:HAS_TOPIC]->(t)
    `,
    {
      documentId,
      topicId,
      topicName,
      summary
    }
  )
}

// --------------------------------------------------
// 9. Save Concept
// --------------------------------------------------
async function saveConcept({
  session,
  documentId,
  topicId,
  concept,
  conceptId,
  embedding
}) {
  if (!conceptId) {
    throw new Error('Concept 缺少資料庫 ID')
  }

  await session.run(
    `
    MATCH (t:Topic {id: $topicId})

    MERGE (c:Concept {id: $conceptId})

    ON CREATE SET
      c.createdAt = datetime()

    SET
      c.documentId = $documentId,
      c.originalNodeId = $originalNodeId,
      c.label = $label,
      c.name = $label,
      c.description = $description,
      c.type = $type,
      c.level = $level,
      c.embedding = $embedding,
      c.candidateIds = $candidateIds,
      c.mergedNodeIds = $mergedNodeIds,
      c.updatedAt = datetime()

    MERGE (t)-[:HAS_CONCEPT]->(c)
    `,
    {
      documentId,
      topicId,
      conceptId,
      originalNodeId: String(getNodeId(concept)),
      label: getNodeLabel(concept),
      description: concept.description || '',
      type: concept.type || 'concept',
      level: concept.level ?? null,
      embedding,
      candidateIds: safeArray(concept.candidateIds),
      mergedNodeIds: safeArray(concept.mergedNodeIds)
    }
  )
}

// --------------------------------------------------
// 10. Save Keyword
// --------------------------------------------------

async function saveKeyword({
  session,
  conceptId,
  keyword
}) {
  const normalizedName = normalizeKeyword(keyword)

  if (!normalizedName) {
    return
  }

  // 先確認 Keyword 是否已經存在。
  const existing = await session.run(
    `
    MATCH (k:Keyword {
      normalizedName: $normalizedName
    })
    RETURN k.embedding AS embedding
    LIMIT 1
    `,
    { normalizedName }
  )

  let embedding = existing.records[0]?.get('embedding')

  // 只有尚未建立 Embedding 才呼叫模型。
  if (
    !Array.isArray(embedding) ||
    embedding.length === 0
  ) {
    embedding = await getKeywordEmbedding(
      normalizedName
    )
  }

  await session.run(
    `
    MATCH (c:Concept {id: $conceptId})

    MERGE (k:Keyword {
      normalizedName: $normalizedName
    })

    ON CREATE SET
      k.name = $displayName,
      k.displayName = $displayName,
      k.embedding = $embedding,
      k.createdAt = datetime()

    ON MATCH SET
      k.displayName = coalesce(
        k.displayName,
        k.name,
        $displayName
      ),
      k.embedding = coalesce(
        k.embedding,
        $embedding
      )

    MERGE (c)-[:HAS_KEYWORD]->(k)
    `,
    {
      conceptId,
      normalizedName,
      displayName: keyword,
      embedding
    }
  )
}

// --------------------------------------------------
// 11. Save Evidence Paragraph
// --------------------------------------------------

async function saveEvidence({
  session,
  conceptId,
  evidenceRows
}) {
  for (const row of evidenceRows) {
    const { paragraph, evidenceText } = row

    await session.run(
      `
      MATCH (c:Concept {id: $conceptId})

      MERGE (p:Paragraph {
        documentId: $documentId,
        id: $paragraphId
      })

      ON CREATE SET
        p.text = $paragraphText,
        p.paragraphIndex = $paragraphIndex,
        p.page = $page,
        p.createdAt = datetime()

      ON MATCH SET
        p.text = $paragraphText,
        p.paragraphIndex = $paragraphIndex,
        p.page = $page

      MERGE (c)-[e:HAS_EVIDENCE {
        evidenceText: $evidenceText
      }]->(p)

      SET
        e.supportType = $supportType,
        e.confidence = $confidence,
        e.evidenceVerified = true,
        e.verificationType = $verificationType,
        e.reason = $reason,
        e.verifiedAt = datetime()
      `,
      {
        conceptId,
        documentId: paragraph.documentId,
        paragraphId: paragraph.id,
        paragraphText: paragraph.text,
        paragraphIndex: paragraph.paragraphIndex,
        page: paragraph.page,
        evidenceText,
        supportType: row.supportType,
        confidence: row.confidence,
        verificationType: row.verificationType,
        reason: row.reason
      }
    )
  }
}

// --------------------------------------------------
// 12. Save Concept hierarchy
// --------------------------------------------------
async function saveConceptHierarchy({
  session,
  graph,
  documentId,
  topicId,
  paragraphs
}) {
  const concepts = getConceptNodes(graph)

  // 建立「原始節點 ID → 資料庫專屬 Concept ID」對照表
  const conceptIdMap = new Map()

  for (const concept of concepts) {
    const originalId = String(getNodeId(concept))

    if (!originalId || originalId === 'undefined') {
      throw new Error(
        `Concept「${getNodeLabel(concept)}」缺少 ID`
      )
    }

    if (conceptIdMap.has(originalId)) {
      throw new Error(
        `同一份文件中存在重複的 Concept ID：${originalId}`
      )
    }

    conceptIdMap.set(
      originalId,
      getDatabaseConceptId(documentId, concept)
    )
  }

  // 建立每個 Concept
  for (const concept of concepts) {
    const originalId = String(getNodeId(concept))
    const conceptId = conceptIdMap.get(originalId)

    const embedding = concept.embedding ||
      (await embedTexts([
        `${getNodeLabel(concept)} ${concept.description || ''}`
      ]))[0]

    await saveConcept({
      session,
      documentId,
      topicId,
      concept,
      conceptId,
      embedding
    })

    // Keyword 仍然可以跨文件共用
    const keywords = extractConceptKeywords(concept)

    for (const keyword of keywords) {
      await saveKeyword({
        session,
        conceptId,
        keyword
      })
    }

    // 保留原本的 Evidence 驗證流程
    const evidenceRows = normalizeEvidenceRows({
      concept,
      paragraphs,
      documentId
    })

    await saveEvidence({
      session,
      conceptId,
      evidenceRows
    })
  }

  // 建立文件專屬的 HAS_CHILD 關係
  for (const edge of graph.edges) {
    const sourceOriginalId = String(
      edge.source || edge.from || edge.sourceId || ''
    )

    const targetOriginalId = String(
      edge.target || edge.to || edge.targetId || ''
    )

    if (!sourceOriginalId || !targetOriginalId) {
      continue
    }

    const type = String(
      edge.type || edge.label || edge.relationship || ''
    ).toUpperCase()

    if (
      ![
        'HAS_CHILD',
        'CHILD',
        'PARENT_CHILD'
      ].includes(type)
    ) {
      continue
    }

    const sourceId = conceptIdMap.get(sourceOriginalId)
    const targetId = conceptIdMap.get(targetOriginalId)

    // 只有兩端都屬於目前文件的 Concept 才能建立關係
    if (!sourceId || !targetId || sourceId === targetId) {
      continue
    }

    await session.run(
      `
      MATCH (parent:Concept {
        id: $sourceId,
        documentId: $documentId
      })

      MATCH (child:Concept {
        id: $targetId,
        documentId: $documentId
      })

      MERGE (parent)-[:HAS_CHILD]->(child)
      `,
      {
        documentId,
        sourceId,
        targetId
      }
    )
  }
}

// --------------------------------------------------
// 13. Main Save
// --------------------------------------------------

export async function saveKnowledgeGraph({
  documentId,
  title,
  summary = '',
  documentText,
  graph,
  paragraphs = []
}) {
  if (!documentId) {
    throw new Error('缺少 documentId')
  }

  if (!documentText) {
    throw new Error('缺少 documentText')
  }

  const safeGraph = normalizeGraph(graph)

  const normalizedParagraphs = normalizeParagraphs(
    paragraphs.length
      ? paragraphs
      : safeGraph.paragraphs,
    documentId
  )

  const topic = getTopicNode(safeGraph)

  const originalTopicId = String(
    topic?.id || 'root'
  )

  const topicId =
    `${documentId}:${originalTopicId}`

  const topicName =
    getNodeLabel(topic) ||
    title ||
    '未命名主題'

  const session = getSession()

  try {
    await session.executeWrite(async tx => {
      await saveDocumentNode({
        session: tx,
        documentId,
        title,
        summary,
        documentText
      })

      await saveTopic({
        session: tx,
        documentId,
        topicId,
        topicName,
        summary
      })

      await saveConceptHierarchy({
        session: tx,
        graph: safeGraph,
        documentId,
        topicId,
        paragraphs: normalizedParagraphs
      })
    })

    return {
      saved: true,
      documentId,
      topicId,
      topicName,
      conceptCount: getConceptNodes(safeGraph).length
    }
  } catch (error) {
    console.error('[Knowledge Service] 儲存失敗', error)
    throw error
  } finally {
    await session.close()
  }
}

// --------------------------------------------------
// 14. Get Document Graph
// --------------------------------------------------

export async function getDocumentGraph(documentId) {
  const session = getSession()

  try {
    const result = await session.run(
      `
      MATCH (d:Document {id: $documentId})
      OPTIONAL MATCH (d)-[:HAS_TOPIC]->(t:Topic)
      OPTIONAL MATCH (t)-[:HAS_CONCEPT]->(c:Concept)
      OPTIONAL MATCH (c)-[:HAS_CHILD]->(child:Concept)
      OPTIONAL MATCH (c)-[:HAS_KEYWORD]->(k:Keyword)
      OPTIONAL MATCH (c)-[ev:HAS_EVIDENCE]->(p:Paragraph)

      RETURN
        d,
        t,
        c,
        child,
        k,
        ev,
        p
      `,
      { documentId }
    )

    if (!result.records.length) {
      return null
    }

    const nodes = new Map()
    const edges = new Map()

    for (const record of result.records) {
      const d = record.get('d')
      const t = record.get('t')
      const c = record.get('c')
      const child = record.get('child')
      const k = record.get('k')
      const p = record.get('p')
      const ev = record.get('ev')

      if (d) {
        nodes.set(`Document:${d.properties.id}`, {
          id: d.properties.id,
          type: 'document',
          label: d.properties.title,
          ...d.properties
        })
      }

      if (t) {
        nodes.set(`Topic:${t.properties.id}`, {
          id: t.properties.id,
          type: 'topic',
          label: t.properties.name,
          ...t.properties
        })

        edges.set(`D-T:${d.properties.id}:${t.properties.id}`, {
          source: d.properties.id,
          target: t.properties.id,
          type: 'HAS_TOPIC'
        })
      }

      if (c) {
        nodes.set(`Concept:${c.properties.id}`, {
          id: c.properties.id,
          type: 'concept',
          label: c.properties.label || c.properties.name,
          ...c.properties
        })

        edges.set(`T-C:${t.properties.id}:${c.properties.id}`, {
          source: t.properties.id,
          target: c.properties.id,
          type: 'HAS_CONCEPT'
        })
      }

      if (child) {
        nodes.set(`Concept:${child.properties.id}`, {
          id: child.properties.id,
          type: 'concept',
          label: child.properties.label || child.properties.name,
          ...child.properties
        })

        edges.set(`C-C:${c.properties.id}:${child.properties.id}`, {
          source: c.properties.id,
          target: child.properties.id,
          type: 'HAS_CHILD'
        })
      }

      if (k) {
        nodes.set(`Keyword:${k.properties.normalizedName}`, {
          id: k.properties.normalizedName,
          type: 'keyword',
          label: k.properties.displayName || k.properties.name,
          ...k.properties
        })

        edges.set(`C-K:${c.properties.id}:${k.properties.normalizedName}`, {
          source: c.properties.id,
          target: k.properties.normalizedName,
          type: 'HAS_KEYWORD'
        })
      }

      if (p && ev) {
        nodes.set(`Paragraph:${p.properties.documentId}:${p.properties.id}`, {
          id: p.properties.id,
          type: 'paragraph',
          label: `Paragraph ${p.properties.paragraphIndex}`,
          ...p.properties
        })

        edges.set(
          `C-P:${c.properties.id}:${p.properties.id}:${ev.properties.evidenceText}`,
          {
            source: c.properties.id,
            target: p.properties.id,
            type: 'HAS_EVIDENCE',
            ...ev.properties
          }
        )
      }
    }

    const first = result.records[0]

    return {
      document: first.get('d')?.properties || null,
      topic: first.get('t')?.properties || null,
      graph: {
        nodes: [...nodes.values()],
        edges: [...edges.values()]
      }
    }
  } finally {
    await session.close()
  }
}

// --------------------------------------------------
// 15. Get Complete Graph
// --------------------------------------------------

export async function getCompleteGraph() {
  const session = getSession()

  try {
    const result = await session.run(
      `
      MATCH (d:Document)
      OPTIONAL MATCH (d)-[:HAS_TOPIC]->(t:Topic)
      OPTIONAL MATCH (t)-[:HAS_CONCEPT]->(c:Concept)
      OPTIONAL MATCH (c)-[:HAS_CHILD]->(child:Concept)
      OPTIONAL MATCH (c)-[:HAS_KEYWORD]->(k:Keyword)
      OPTIONAL MATCH (c)-[:HAS_EVIDENCE]->(p:Paragraph)

      RETURN d, t, c, child, k, p
      `
    )

    const nodes = new Map()
    const edges = new Map()

    for (const record of result.records) {
      const d = record.get('d')
      const t = record.get('t')
      const c = record.get('c')
      const child = record.get('child')
      const k = record.get('k')
      const p = record.get('p')

      if (d) {
        nodes.set(`Document:${d.properties.id}`, {
          id: d.properties.id,
          type: 'document',
          label: d.properties.title,
          ...d.properties
        })
      }

      if (t) {
        nodes.set(`Topic:${t.properties.id}`, {
          id: t.properties.id,
          type: 'topic',
          label: t.properties.name,
          ...t.properties
        })

        edges.set(`D-T:${d.properties.id}:${t.properties.id}`, {
          source: d.properties.id,
          target: t.properties.id,
          type: 'HAS_TOPIC'
        })
      }

      if (c) {
        nodes.set(`Concept:${c.properties.id}`, {
          id: c.properties.id,
          type: 'concept',
          label: c.properties.label || c.properties.name,
          ...c.properties
        })

        edges.set(`T-C:${t.properties.id}:${c.properties.id}`, {
          source: t.properties.id,
          target: c.properties.id,
          type: 'HAS_CONCEPT'
        })
      }

      if (child) {
        nodes.set(`Concept:${child.properties.id}`, {
          id: child.properties.id,
          type: 'concept',
          label: child.properties.label || child.properties.name,
          ...child.properties
        })

        edges.set(`C-C:${c.properties.id}:${child.properties.id}`, {
          source: c.properties.id,
          target: child.properties.id,
          type: 'HAS_CHILD'
        })
      }

      if (k) {
        nodes.set(`Keyword:${k.properties.normalizedName}`, {
          id: k.properties.normalizedName,
          type: 'keyword',
          label: k.properties.displayName || k.properties.name,
          ...k.properties
        })

        edges.set(`C-K:${c.properties.id}:${k.properties.normalizedName}`, {
          source: c.properties.id,
          target: k.properties.normalizedName,
          type: 'HAS_KEYWORD'
        })
      }

      if (p) {
        nodes.set(`Paragraph:${p.properties.documentId}:${p.properties.id}`, {
          id: p.properties.id,
          type: 'paragraph',
          label: `Paragraph ${p.properties.paragraphIndex}`,
          ...p.properties
        })

        edges.set(`C-P:${c.properties.id}:${p.properties.id}`, {
          source: c.properties.id,
          target: p.properties.id,
          type: 'HAS_EVIDENCE',
        })
      }
    }

    return {
      nodes: [...nodes.values()],
      edges: [...edges.values()]
    }
  } finally {
    await session.close()
  }
}

// --------------------------------------------------
// 16. Get Topic Graph
// --------------------------------------------------

export async function getTopicGraph(topicId) {
  const session = getSession()

  try {
    const result = await session.run(
      `
      MATCH (t:Topic {id: $topicId})
      MATCH (d:Document)-[:HAS_TOPIC]->(t)
      RETURN d.id AS documentId
      LIMIT 1
      `,
      { topicId }
    )

    if (!result.records.length) {
      return null
    }

    const documentId = result.records[0].get('documentId')

    return getDocumentGraph(documentId)
  } finally {
    await session.close()
  }
}

// --------------------------------------------------
// 17. Get Evidence for Concept
// --------------------------------------------------

export async function getConceptEvidence(conceptId) {
  const session = getSession()

  try {
    const result = await session.run(
      `
      MATCH (c:Concept {id: $conceptId})
      OPTIONAL MATCH (c)-[e:HAS_EVIDENCE]->(p:Paragraph)

      RETURN
        c.id AS conceptId,
        c.label AS concept,
        p.id AS paragraphId,
        p.text AS text,
        p.page AS page,
        p.paragraphIndex AS paragraphIndex,
        e.evidenceText AS evidenceText,
        e.supportType AS supportType,
        e.confidence AS confidence,
        e.evidenceVerified AS evidenceVerified,
        e.verificationType AS verificationType,
        e.reason AS reason
      `,
      { conceptId }
    )

    return result.records.map(record => ({
      conceptId: record.get('conceptId'),
      concept: record.get('concept'),
      paragraphId: record.get('paragraphId'),
      text: record.get('text'),
      page: record.get('page'),
      paragraphIndex: record.get('paragraphIndex'),
      evidenceText: record.get('evidenceText'),
      supportType: record.get('supportType'),
      confidence: record.get('confidence'),
      evidenceVerified: record.get('evidenceVerified'),
      verificationType: record.get('verificationType'),
      reason: record.get('reason')
    }))
  } finally {
    await session.close()
  }
}

// --------------------------------------------------
// 18. Delete Document Graph
// --------------------------------------------------

export async function cleanupDocumentGraph(documentId) {
  const session = getSession()

  try {
    await session.executeWrite(async tx => {
      // 刪除該文件的所有 Concept 關係及節點。
      await tx.run(
        `
        MATCH (c:Concept {documentId: $documentId})
        DETACH DELETE c
        `,
        { documentId }
      )

      // 刪除該文件的 Topic。
      await tx.run(
        `
        MATCH (t:Topic {documentId: $documentId})
        DETACH DELETE t
        `,
        { documentId }
      )

      // 刪除該文件的 Paragraph。
      await tx.run(
        `
        MATCH (p:Paragraph {documentId: $documentId})
        DETACH DELETE p
        `,
        { documentId }
      )

      // 刪除該文件 Document。
      await tx.run(
        `
        MATCH (d:Document {id: $documentId})
        DETACH DELETE d
        `,
        { documentId }
      )

      // 清除孤立 Keyword。
      await tx.run(
        `
        MATCH (k:Keyword)
        WHERE NOT EXISTS {
          MATCH (:Concept)-[:HAS_KEYWORD]->(k)
        }
        DETACH DELETE k
        `
      )
    })
  } finally {
    await session.close()
  }
}
