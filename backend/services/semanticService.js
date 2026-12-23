const OLLAMA_BASE_URL =
  process.env.OLLAMA_BASE_URL || 'http://localhost:11434'

const MODEL =
  process.env.OLLAMA_MODEL || 'qwen3:8b'

/**
 * 判斷兩個 Concept 是否代表相同的知識概念。
 *
 * 注意：
 * 1. 相同概念才回傳 true。
 * 2. 上下位概念、相關概念必須回傳 false。
 * 3. 本服務只負責語意判斷，不直接修改 Neo4j。
 */
export async function compareConcepts(
  conceptA,
  conceptB
) {
  const labelA = String(conceptA || '').trim()
  const labelB = String(conceptB || '').trim()

  if (!labelA || !labelB) {
    throw new Error(
      'Concept 比對失敗：conceptA 和 conceptB 不可為空'
    )
  }

  // 完全相同的名稱不必呼叫 Ollama。
  if (labelA.toLowerCase() === labelB.toLowerCase()) {
    return {
      sameConcept: true,
      confidence: 1,
      reason: '兩個 Concept 名稱完全相同'
    }
  }

  const prompt = `
你是一個專業的知識圖譜概念比對系統。

請判斷以下兩個概念是否代表「相同的知識概念」。

概念 A：
${labelA}

概念 B：
${labelB}

判斷規則：

1. sameConcept 只能是 true 或 false。
2. confidence 必須是 0 到 1 之間的數字。
3. reason 使用簡短文字說明判斷原因。
4. 如果兩個概念只是相關，但不是同一個概念，必須判定 false。
5. 如果兩個概念只是上下位關係，必須判定 false。
6. 例如「人工智慧」與「機器學習」不是相同概念。
7. 只有實際代表相同知識概念，才能判定 true。
8. 不確定時，請判定 false。

只輸出 JSON，不要輸出 Markdown 或其他文字。

JSON 格式：

{
  "sameConcept": false,
  "confidence": 0.0,
  "reason": "判斷原因"
}
`

  let response

  try {
    response = await fetch(
      `${OLLAMA_BASE_URL}/api/generate`,
      {
        method: 'POST',

        headers: {
          'Content-Type': 'application/json'
        },

        body: JSON.stringify({
          model: MODEL,
          prompt,
          stream: false,
          format: 'json',

          options: {
            temperature: 0.1
          }
        })
      }
    )
  } catch (error) {
    throw new Error(
      `無法連接 Ollama Concept 比對服務：${error.message}`
    )
  }

  if (!response.ok) {
    const errorText = await response.text()

    throw new Error(
      `Ollama Concept 比對錯誤：HTTP ${response.status} ${errorText}`
    )
  }

  const data = await response.json()
  const responseText = data.response

  if (
    typeof responseText !== 'string' ||
    !responseText.trim()
  ) {
    throw new Error(
      'Ollama 沒有回傳 Concept 比對結果'
    )
  }

  let result

  try {
    result = JSON.parse(responseText)
  } catch (error) {
    console.error(
      '[SemanticService] Ollama 回傳內容：',
      responseText
    )

    throw new Error(
      'Ollama 回傳的 Concept 比對結果不是有效 JSON'
    )
  }

  if (
    typeof result.sameConcept !== 'boolean' ||
    typeof result.confidence !== 'number' ||
    !Number.isFinite(result.confidence) ||
    result.confidence < 0 ||
    result.confidence > 1
  ) {
    throw new Error(
      'Ollama 回傳的 Concept 比對欄位格式錯誤'
    )
  }

  return {
    sameConcept: result.sameConcept,
    confidence: result.confidence,
    reason: String(result.reason || '').trim()
  }
}