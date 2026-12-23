
const OLLAMA_URL =
  process.env.OLLAMA_BASE_URL || 'http://localhost:11434'

const EMBEDDING_MODEL =
  process.env.OLLAMA_EMBEDDING_MODEL || 'bge-m3'

// 回傳實際傳給 Ollama /api/embed 的模型名稱
export function getEmbeddingModel() {
  return EMBEDDING_MODEL
}
/**
 * 將一段或多段文字轉成 Embedding 向量。
 * Ollama /api/embed 支援一次輸入多段文字。
 */
export async function embedTexts(texts) {
  if (!Array.isArray(texts) || texts.length === 0) {
    throw new Error('embedTexts 至少需要一段文字')
  }

  const inputs = texts.map(text =>
    String(text || '').trim().slice(0, 12000)
  )

  if (inputs.some(text => !text)) {
    throw new Error('Embedding 輸入文字不可為空')
  }

  const response = await fetch(`${OLLAMA_URL}/api/embed`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: EMBEDDING_MODEL,
      input: inputs,
      truncate: true
    })
  })

  if (!response.ok) {
    const errorText = await response.text()

    throw new Error(
      `Ollama Embedding 失敗：HTTP ${response.status} ${errorText}`
    )
  }

  const result = await response.json()
  const embeddings = result.embeddings

  if (
    !Array.isArray(embeddings) ||
    embeddings.length !== inputs.length
  ) {
    throw new Error('Ollama 回傳的 Embedding 數量不正確')
  }

  for (const vector of embeddings) {
    if (
      !Array.isArray(vector) ||
      vector.length === 0 ||
      !vector.every(Number.isFinite)
    ) {
      throw new Error('Ollama 回傳了無效的 Embedding 向量')
    }
  }

  return embeddings
}

/**
 * 計算兩個向量的餘弦相似度。
 * 結果通常介於 -1 到 1；越接近 1 代表方向越相似。
 */
export function cosineSimilarity(vectorA, vectorB) {
  if (
    !Array.isArray(vectorA) ||
    !Array.isArray(vectorB) ||
    vectorA.length === 0 ||
    vectorA.length !== vectorB.length
  ) {
    throw new Error('無法比較不同維度或空的向量')
  }

  let dotProduct = 0
  let normA = 0
  let normB = 0

  for (let i = 0; i < vectorA.length; i++) {
    dotProduct += vectorA[i] * vectorB[i]
    normA += vectorA[i] * vectorA[i]
    normB += vectorB[i] * vectorB[i]
  }

  const denominator = Math.sqrt(normA) * Math.sqrt(normB)

  if (denominator === 0) {
    return 0
  }

  return dotProduct / denominator
}
