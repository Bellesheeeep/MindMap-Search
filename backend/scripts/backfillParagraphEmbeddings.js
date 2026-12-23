
import driver from '../database/neo4j.js'
import { embedTexts } from '../services/embeddingService.js'

async function backfillParagraphEmbeddings() {
  const session = driver.session()

  try {
    const result = await session.run(
      `
      MATCH (p:Paragraph)
      WHERE p.embedding IS NULL
      RETURN
        p.id AS id,
        p.text AS text
      ORDER BY p.documentId, p.paragraphIndex
      `
    )

    const paragraphs = result.records.map(record => ({
      id: record.get('id'),
      text: record.get('text') || ''
    })).filter(item => item.text.trim())

    console.log(`找到 ${paragraphs.length} 筆尚未建立向量的段落`)

    const batchSize = 32

    for (let start = 0; start < paragraphs.length; start += batchSize) {
      const batch = paragraphs.slice(start, start + batchSize)

      const vectors = await embedTexts(
        batch.map(item => item.text)
      )

      if (vectors.length !== batch.length) {
        throw new Error('Embedding 數量不一致')
      }

      for (let i = 0; i < batch.length; i++) {
        const embedding = vectors[i]

        if (
          !Array.isArray(embedding) ||
          embedding.length === 0 ||
          !embedding.every(Number.isFinite)
        ) {
          throw new Error(`段落 ${batch[i].id} 的向量無效`)
        }
      }

      await session.executeWrite(async tx => {
        await tx.run(
          `
          UNWIND $rows AS row
          MATCH (p:Paragraph {id: row.id})
          SET p.embedding = row.embedding
          `,
          {
            rows: batch.map((item, index) => ({
              id: item.id,
              embedding: vectors[index]
            }))
          }
        )
      })

      console.log(
        `已完成 ${Math.min(start + batch.length, paragraphs.length)} / ${paragraphs.length} 段`
      )
    }

    console.log('Paragraph Embedding 補建完成')
  } catch (error) {
    console.error('補建 Paragraph Embedding 失敗：', error)
    throw error
  } finally {
    await session.close()
    await driver.close()
  }
}

backfillParagraphEmbeddings()
  .catch(() => {
    process.exitCode = 1
  })
