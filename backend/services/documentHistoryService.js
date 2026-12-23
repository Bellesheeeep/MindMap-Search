
import driver from '../database/neo4j.js'
import {
  getDocumentGraph,
  getTopicGraph
} from './knowledgeService.js'
import neo4j from 'neo4j-driver'

// --------------------------------------------------
// 1. Utilities
// --------------------------------------------------

function getSession() {
  return driver.session()
}

// --------------------------------------------------
// 2. Document History
// --------------------------------------------------

export async function getDocumentHistory({
  limit = 50
} = {}) {
  const session = getSession()

  try {
    const result = await session.run(
      `
      MATCH (d:Document)
      OPTIONAL MATCH (d)-[:HAS_TOPIC]->(t:Topic)
      OPTIONAL MATCH (t)-[:HAS_CONCEPT]->(c:Concept)

      RETURN
        d.id AS documentId,
        d.title AS title,
        d.summary AS summary,
        d.uploadedAt AS uploadedAt,
        t.id AS topicId,
        t.name AS topicName,
        count(DISTINCT c) AS conceptCount

      ORDER BY d.uploadedAt DESC
      LIMIT $limit
      `,
      {
        limit: neo4j.int(
          Math.max(
            1,
            Math.min(
              100,
              Math.floor(Number(limit) || 50)
            )
          )
        )
      }
    )

    return result.records.map(record => ({
      documentId: record.get('documentId'),
      title: record.get('title') || '',
      summary: record.get('summary') || '',
      uploadedAt: record.get('uploadedAt'),
      topicId: record.get('topicId'),
      topicName: record.get('topicName') || '',
      conceptCount: record.get('conceptCount').toNumber()
    }))
  } finally {
    await session.close()
  }
}

// --------------------------------------------------
// 3. Document Graph
// --------------------------------------------------

export async function getDocumentGraphById(documentId) {
  if (!documentId) {
    throw new Error('缺少 documentId')
  }

  return getDocumentGraph(documentId)
}

// --------------------------------------------------
// 4. Topic Graph
// --------------------------------------------------

export async function getTopicGraphById(topicId) {
  if (!topicId) {
    throw new Error('缺少 topicId')
  }

  return getTopicGraph(topicId)
}

// --------------------------------------------------
// 5. Delete Document
// --------------------------------------------------
export async function deleteDocumentRecord(documentId) {
  if (!documentId) {
    throw new Error('缺少 documentId')
  }

  const session = getSession()

  try {
    await session.executeWrite(async tx => {

      // 1. 刪除指定文件的 Concept
      await tx.run(
        `
        MATCH (c:Concept {documentId: $documentId})
        DETACH DELETE c
        `,
        { documentId }
      )

      // 2. 刪除指定文件的 Paragraph
      await tx.run(
        `
        MATCH (p:Paragraph {documentId: $documentId})
        DETACH DELETE p
        `,
        { documentId }
      )

      // 3. 刪除指定文件的 Topic
      await tx.run(
        `
        MATCH (t:Topic {documentId: $documentId})
        DETACH DELETE t
        `,
        { documentId }
      )

      // 4. 刪除指定文件的 Document
      await tx.run(
        `
        MATCH (d:Document {id: $documentId})
        DETACH DELETE d
        `,
        { documentId }
      )

      // 5. 只清除已經沒有任何 Concept 使用的 Keyword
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

    return {
      deleted: true,
      documentId
    }

  } finally {
    await session.close()
  }
}
