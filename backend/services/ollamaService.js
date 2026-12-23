import { randomUUID } from 'node:crypto'

const OLLAMA_BASE_URL = (
  process.env.OLLAMA_BASE_URL ||
  process.env.OLLAMA_URL ||
  'http://localhost:11434'
).replace(/\/+$/, '')

const OLLAMA_MODEL =
  process.env.OLLAMA_CHAT_MODEL ||
  process.env.OLLAMA_MODEL ||
  'qwen3:8b'

const MAX_PARAGRAPHS_PER_BATCH = 12

const CANDIDATE_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    candidates: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          candidateId: {
            type: 'string'
          },
          label: {
            type: 'string'
          },
          description: {
            type: 'string'
          },
          keywords: {
            type: 'array',
            items: {
              type: 'string'
            }
          },
          evidence: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              properties: {
                paragraphId: {
                  type: 'string'
                },
                paragraphIndex: {
                  type: 'integer'
                },
                page: {
                  type: ['integer', 'null']
                },
                evidenceText: {
                  type: 'string'
                }
              },
              required: [
                'paragraphId',
                'paragraphIndex',
                'page',
                'evidenceText'
              ],
              additionalProperties: false
            }
          }
        },
        required: [
          'candidateId',
          'label',
          'description',
          'keywords',
          'evidence'
        ],
        additionalProperties: false
      }
    }
  },
  required: ['candidates'],
  additionalProperties: false
}

const GRAPH_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    title: {
      type: 'string'
    },
    summary: {
      type: 'string'
    },
    nodes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: {
            type: 'string'
          },
          label: {
            type: 'string'
          },
          description: {
            type: 'string'
          },
          level: {
            type: 'integer'
          },
          type: {
            type: 'string'
          },
          candidateIds: {
            type: 'array',
            items: {
              type: 'string'
            }
          }
        },
        required: [
          'id',
          'label',
          'description',
          'level',
          'type',
          'candidateIds'
        ],
        additionalProperties: false
      }
    },
    edges: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          source: {
            type: 'string'
          },
          target: {
            type: 'string'
          },
          label: {
            type: 'string'
          }
        },
        required: [
          'source',
          'target',
          'label'
        ],
        additionalProperties: false
      }
    }
  },
  required: [
    'title',
    'summary',
    'nodes',
    'edges'
  ],
  additionalProperties: false
}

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
    .replace(/[，。！？、；：,.!?;:"'「」『』（）()\[\]【】]/g, '')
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

function parseJson(content) {
  if (!content) {
    throw new Error('Ollama 沒有回傳內容')
  }

  const cleaned = String(content)
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()

  try {
    return JSON.parse(cleaned)
  } catch {
    const first = cleaned.indexOf('{')
    const last = cleaned.lastIndexOf('}')

    if (first < 0 || last <= first) {
      throw new Error('Ollama 回傳內容不是有效 JSON')
    }

    return JSON.parse(cleaned.slice(first, last + 1))
  }
}

async function callOllama(prompt, temperature = 0.1, outputFormat = 'json') {
  const response = await fetch(
    `${OLLAMA_BASE_URL}/api/chat`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: OLLAMA_MODEL,
        stream: false,
        format: outputFormat,
        messages: [
          {
            role: 'system',
            content:
              '你是嚴謹的學術知識抽取助手。只能依據原始文件內容回答，不得捏造資料。只能輸出有效 JSON。'
          },
          {
            role: 'user',
            content: prompt
          }
        ],
        options: {
          temperature
        }
      })
    }
  )

  if (!response.ok) {
    const errorText = await response.text()

    throw new Error(
      `Ollama 呼叫失敗：HTTP ${response.status} ${errorText}`
    )
  }

  const result = await response.json()
  const content = result.message?.content

  if (!content) {
    throw new Error('Ollama message.content 為空')
  }

  return parseJson(content)
}

/**
 * 將 PDF 解析結果整理成段落。
 *
 * pages 格式：
 * [
 *   { page: 1, text: '第一頁文字' },
 *   { page: 2, text: '第二頁文字' }
 * ]
 *
 * 如果沒有 pages，才使用 documentText。
 */
function normalizePageText(text) {
  return String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/-\s*\n\s*/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim()
}

/**
 * 將 PDF 換行整理成段落。
 * 空白行視為段落邊界，單一換行視為 PDF 排版換行。
 */
function splitPageParagraphs(text) {
  const normalized = normalizePageText(text)

  if (!normalized) return []

  return normalized
    .split(/\n\s*\n/)
    .map(block => {
      const lines = block
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)

      return lines.reduce((result, line) => {
        if (!result) return line

        const previous = result.slice(-1)
        const next = line.charAt(0)

        // 英文單字跨行時補空格；中文文字直接銜接。
        const needsSpace =
          /[A-Za-z0-9]$/.test(previous) &&
          /^[A-Za-z0-9]/.test(next)

        return result + (needsSpace ? ' ' : '') + line
      }, '')
    })
    .filter(Boolean)
}

/**
 * 建立原始 Paragraph。
 * 每個 Paragraph 只產生一次 ID，後續必須沿用。
 */
export function extractParagraphs(documentText, pages = []) {
  const paragraphs = []

  if (Array.isArray(pages) && pages.length > 0) {
    for (const pageItem of pages) {
      const pageNumber = Number(pageItem.page)

      const pageText = pageItem.text ?? pageItem.content ?? ''

      const blocks = splitPageParagraphs(pageText)

      for (const text of blocks) {
        paragraphs.push({
          id: randomUUID(),
          text,
          paragraphIndex: paragraphs.length + 1,
          page: Number.isFinite(pageNumber) && pageNumber > 0
            ? pageNumber
            : null
        })
      }
    }
  } else {
    if (
      typeof documentText !== 'string' ||
      !documentText.trim()
    ) {
      throw new Error('extractParagraphs 缺少有效 documentText')
    }

    const blocks = splitPageParagraphs(documentText)

    for (const text of blocks) {
      paragraphs.push({
        id: randomUUID(),
        text,
        paragraphIndex: paragraphs.length + 1,
        page: null
      })
    }
  }

  if (paragraphs.length === 0) {
    throw new Error('文件沒有可用的原始 Paragraph')
  }

  return paragraphs
}

function buildParagraphPromptText(paragraphs) {
  return paragraphs.map(paragraph => (
    `Paragraph ID: ${paragraph.id}\n` +
    `Paragraph Index: ${paragraph.paragraphIndex}\n` +
    `Page: ${paragraph.page ?? 'unknown'}\n` +
    `Content:\n${paragraph.text}`
  )).join('\n\n--------------------\n\n')
}
/**
 * 正規化文字，僅處理格式差異。
 *
 * 注意：
 * 1. 不做語意改寫。
 * 2. 不刪除重要詞語。
 * 3. 不使用模糊匹配。
 * 4. 不將不同句子視為相同證據。
 */
function normalizeEvidenceText(text) {
  return String(text ?? '')
    .normalize('NFKC')
    // 移除 PDF 英文斷字造成的換行
    .replace(/-\s*\n\s*/g, '')
    // 統一空格、換行、Tab
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 尋找 Evidence 對應的 Paragraph。
 *
 * hints 可包含：
 * paragraphId
 * paragraphIndex
 * page
 *
 * 優先使用原始定位資訊，避免重複文字造成誤判。
 */
function findParagraphByExactEvidence(
  evidenceText,
  paragraphs,
  hints = {}
) {
  if (
    typeof evidenceText !== 'string' ||
    !evidenceText.trim() ||
    !Array.isArray(paragraphs)
  ) {
    return null
  }

  const normalizedEvidence =
    normalizeEvidenceText(evidenceText)

  if (!normalizedEvidence) {
    return null
  }

  // ==========================================
  // 第一階段：完全匹配
  // ==========================================

  const exactMatches = paragraphs.filter(paragraph =>
    paragraph.text.includes(evidenceText)
  )

  // 完全匹配唯一段落
  if (exactMatches.length === 1) {
    return {
      paragraph: exactMatches[0],
      verificationType: 'EXACT_MATCH'
    }
  }

  // 完全匹配多個段落：
  // 依據模型提供的定位資訊縮小範圍
  if (exactMatches.length > 1) {
    let filtered = exactMatches

    if (
      Number.isInteger(hints.paragraphIndex)
    ) {
      filtered = filtered.filter(paragraph =>
        paragraph.paragraphIndex ===
        hints.paragraphIndex
      )
    }

    if (
      hints.page !== undefined &&
      hints.page !== null
    ) {
      filtered = filtered.filter(paragraph =>
        paragraph.page === hints.page
      )
    }

    if (filtered.length === 1) {
      return {
        paragraph: filtered[0],
        verificationType: 'EXACT_MATCH'
      }
    }

    // 若無法唯一定位，不任意選擇
    return null
  }

  // ==========================================
  // 第二階段：正規化匹配
  // ==========================================

  const normalizedMatches = paragraphs.filter(
    paragraph =>
      normalizeEvidenceText(paragraph.text)
        .includes(normalizedEvidence)
  )

  if (normalizedMatches.length === 1) {
    return {
      paragraph: normalizedMatches[0],
      verificationType: 'NORMALIZED_MATCH'
    }
  }

  if (normalizedMatches.length > 1) {
    let filtered = normalizedMatches

    if (
      Number.isInteger(hints.paragraphIndex)
    ) {
      filtered = filtered.filter(paragraph =>
        paragraph.paragraphIndex ===
        hints.paragraphIndex
      )
    }

    if (
      hints.page !== undefined &&
      hints.page !== null
    ) {
      filtered = filtered.filter(paragraph =>
        paragraph.page === hints.page
      )
    }

    if (filtered.length === 1) {
      return {
        paragraph: filtered[0],
        verificationType: 'NORMALIZED_MATCH'
      }
    }
  }

  return null
}

/**
 * Evidence Retry
 *
 * 僅重試一次。
 * 只傳入該候選概念所屬批次 Paragraph。
 */
async function retryEvidenceOnce(
  candidateLabel,
  candidateDescription,
  failedEvidence,
  batchParagraphs
) {
  if (!Array.isArray(batchParagraphs) ||
      batchParagraphs.length === 0) {
    return []
  }

  const prompt = `
你是一位原始文件引用驗證助手。

以下 Concept 的 Evidence 未能成功定位。
請重新檢查提供的原始 Paragraph，並重新複製
一段能支持該 Concept 的原文。

Concept：
${candidateLabel}

Concept Description：
${candidateDescription || ''}

先前失敗的 Evidence：
${failedEvidence || ''}

原始 Paragraph：
${buildParagraphPromptText(batchParagraphs)}

規則：

1. evidenceText 必須直接複製原文。
2. 不得改寫、摘要、翻譯。
3. 不得補充原文沒有的文字。
4. 必須使用正確 Paragraph ID。
5. paragraphIndex 與 page 必須來自同一 Paragraph。
6. 優先選擇短且完整的原文。
7. 不要引用整段，除非必要。
8. 如果無法找到支持 Concept 的原文，回傳空陣列。
9. 只輸出 JSON。

格式：
{
  "evidence": [
    {
      "paragraphId": "原始 ID",
      "paragraphIndex": 1,
      "page": null,
      "evidenceText": "直接複製原文"
    }
  ]
}
`

  try {
    const result = await callOllama(
      prompt,
      0.0
    )

    if (!Array.isArray(result?.evidence)) {
      return []
    }

    return result.evidence
  } catch (error) {
    console.warn(
      '[Evidence Retry] 失敗：',
      candidateLabel,
      error.message
    )

    return []
  }
}
/**
 * 分批抽取候選 Concept。
 */
async function extractCandidateConcepts(paragraphs) {
  const batches = []

  for (
    let start = 0;
    start < paragraphs.length;
    start += MAX_PARAGRAPHS_PER_BATCH
  ) {
    batches.push(
      paragraphs.slice(
        start,
        start + MAX_PARAGRAPHS_PER_BATCH
      )
    )
  }

  const allCandidates = []

  console.log('[Ollama] 開始分批抽取候選概念：', {
    paragraphCount: paragraphs.length,
    batchCount: batches.length,
    batchSize: MAX_PARAGRAPHS_PER_BATCH
  })

  for (
    let batchIndex = 0;
    batchIndex < batches.length;
    batchIndex++
  ) {
    const batch = batches[batchIndex]

    console.log('[Ollama] 正在處理批次：', {
      batch: batchIndex + 1,
      totalBatches: batches.length,
      paragraphCount: batch.length,
      firstParagraphIndex: batch[0]?.paragraphIndex,
      lastParagraphIndex: batch[batch.length - 1]?.paragraphIndex
    })

    const paragraphText = buildParagraphPromptText(batch)

    const prompt = `
    你是一位嚴謹的學術文件知識抽取專家。

    請閱讀以下原始段落，抽取具有研究意義的候選 Concept。

    【原始段落】
    ${paragraphText}

    【抽取規則】

    1. 只能抽取文件實際提及、描述、解釋或合理歸納的概念。
    2. Concept 的名稱與描述不需要和原文逐字相同。
      可以使用較抽象、精簡或統整的概念名稱，
      但其語意必須受到原文支持。
    3. Concept 可以是對原文多句內容的概念化整理，
      不要求原文出現相同的 Concept 名稱。
    4. 不可使用外部知識補充文件內容。
      不可加入原文無法支持的資訊。
    5. 每個候選概念都必須提供 candidateId。
    6. label 必須簡潔且具有代表性。
    7. description 說明概念在文件中的意義。
    8. keywords 提供 2～6 個有檢索價值的關鍵詞。
    9. 每個候選概念至少提供一筆 Evidence。
    10. Evidence 的目的，是證明原始文件有描述、
        提及、解釋或支持該 Concept。
    11. Evidence 不需要與 Concept 的名稱或 description
        完全相同，也不需要出現相同關鍵詞。
    12. 如果原文只是描述與 Concept 相似的內容，
        但能在語意上合理支持 Concept，
        可以將該段原文作為 Evidence。
    13. 如果原文只有相關背景，但無法真正支持 Concept，
        不可以將其作為 Evidence。
    14. evidenceText 必須直接複製原文中連續的文字。
        不可以將原文改寫成符合 Concept 的句子。
    15. 不得摘要、翻譯或自行修飾 evidenceText。
    16. 必須使用上方實際存在的 Paragraph ID。
    17. 必須回傳正確的 paragraphIndex。
    18. 必須回傳正確的 page。
        如果 Page 是 unknown，請回傳 null。
    19. paragraphId、paragraphIndex、page
        必須屬於同一個 Paragraph。
    20. 優先選擇最能支持 Concept 的句子或片段，
        避免引用過長的 Paragraph。
    21. 如果找不到能在語意上支持 Concept 的原文，
        不要建立該概念。
    22. 不要輸出 Markdown、程式碼區塊或額外說明。

    【輸出格式】

    {
      "candidates": [
        {
          "candidateId": "candidate-1",
          "label": "概念名稱",
          "description": "概念說明",
          "keywords": ["關鍵詞一", "關鍵詞二"],
          "evidence": [
            {
              "paragraphId": "原始 Paragraph ID",
              "paragraphIndex": 1,
              "page": null,
              "evidenceText": "直接複製的原始文字"
            }
          ]
        }
      ]
    }

    只輸出符合指定 JSON 格式的內容。
    `
    // 使用 JSON Schema 約束 Ollama 的輸出結構。
    const result = await callOllama(
      prompt,
      0.1,
      CANDIDATE_RESPONSE_SCHEMA
    )

    // 驗證 JSON 結構。
    if (
      !result ||
      typeof result !== 'object' ||
      !Array.isArray(result.candidates)
    ) {
      console.error('[Ollama] 候選概念格式錯誤：', {
        batch: batchIndex + 1,
        result,
        keys: result && typeof result === 'object'
          ? Object.keys(result)
          : []
      })

      throw new Error(
        `Ollama 第 ${batchIndex + 1} 批候選概念缺少 candidates`
      )
    }

    console.log('[Ollama] 候選概念回傳完成：', {
      batch: batchIndex + 1,
      candidateCount: result.candidates.length
    })

    const paragraphMap = new Map(
      batch.map(item => [item.id, item])
    )

    for (
      let candidateIndex = 0;
      candidateIndex < result.candidates.length;
      candidateIndex++
    ) {
      const item = result.candidates[candidateIndex]

      if (!item || typeof item !== 'object') {
        continue
      }

      const label = cleanString(item.label)

      if (!label) continue

      // candidateId 必須在不同批次之間保持唯一。
      // 不直接使用模型產生的 candidateId 作為全域 ID。
      const modelCandidateId =
        cleanString(item.candidateId) || 'unknown'

      const candidateId =
        `batch-${batchIndex + 1}-${modelCandidateId}-${candidateIndex + 1}`

      const evidenceMap = new Map()

      for (const rawEvidence of (
        Array.isArray(item.evidence)
          ? item.evidence
          : []
      )) {
        const modelParagraphId = cleanString(
          rawEvidence.paragraphId
        )

        // 保留模型產生的原始 Evidence 文字
        const evidenceText =
          typeof rawEvidence.evidenceText === 'string'
            ? rawEvidence.evidenceText
            : ''

        if (!evidenceText.trim()) {
          console.warn('[Evidence] Evidence 文字為空，略過')
          continue
        }

        let paragraph = paragraphMap.get(modelParagraphId)
        let verificationType = null

        // ==========================================
        // 第一階段：檢查模型指定的 Paragraph
        // ==========================================

        if (paragraph) {
          // 原文完全匹配
          if (paragraph.text.includes(evidenceText)) {
            verificationType = 'EXACT_MATCH'
          }

          // 格式正規化匹配
          else {
            const normalizedParagraph =
              normalizeEvidenceText(paragraph.text)

            const normalizedEvidence =
              normalizeEvidenceText(evidenceText)

            if (
              normalizedEvidence &&
              normalizedParagraph.includes(normalizedEvidence)
            ) {
              verificationType = 'NORMALIZED_MATCH'
            }
          }
        }

        // ==========================================
        // 第二階段：指定 Paragraph 找不到時，
        // 從原始文件重新定位真正的 Paragraph
        // ==========================================

        if (!verificationType) {
          const locatedResult =
            findParagraphByExactEvidence(
              evidenceText,
              paragraphs,
              {
                paragraphIndex:
                  rawEvidence.paragraphIndex,

                page:
                  rawEvidence.page
              }
            )
          if (!locatedResult) {
            console.warn(
              '[Evidence] 無法定位原始 Evidence，略過：',
              {
                concept: label,
                modelParagraphId,
                evidenceText
              }
            )

            continue
          }

          paragraph = locatedResult.paragraph
          verificationType = locatedResult.verificationType

          console.warn(
            '[Evidence] 已重新定位 Paragraph：',
            {
              concept: label,
              originalParagraphId: modelParagraphId,
              correctedParagraphId: paragraph.id,
              correctedParagraphIndex:
                paragraph.paragraphIndex,
              verificationType
            }
          )
        }

        // ==========================================
        // 第三階段：確認最終 Evidence
        // ==========================================

        if (!paragraph || !verificationType) {
          continue
        }

        const normalizedParagraph =
          normalizeEvidenceText(paragraph.text)

        const normalizedEvidence =
          normalizeEvidenceText(evidenceText)

        const finalEvidenceValid =
          verificationType === 'EXACT_MATCH'
            ? paragraph.text.includes(evidenceText)
            : (
                verificationType === 'NORMALIZED_MATCH' &&
                normalizedEvidence.length > 0 &&
                normalizedParagraph.includes(normalizedEvidence)
              )

        if (!finalEvidenceValid) {
          console.warn('[Evidence] 最終原文驗證失敗：', {
            concept: label,
            paragraphId: paragraph.id,
            verificationType,
            evidenceText
          })

          continue
        }

        // ==========================================
        // 第四階段：建立正確 Evidence
        // ==========================================

        // 必須使用實際找到的 Paragraph 資訊，
        // 不使用模型提供的 Index/Page。
        const verifiedEvidence = {
          paragraphId: paragraph.id,
          paragraphIndex: paragraph.paragraphIndex,
          page: paragraph.page ?? null,
          evidenceText,
          evidenceVerified: true,
          verificationType
        }

        const key = `${paragraph.id}|${normalizeEvidenceText(evidenceText)}`

        evidenceMap.set(key, verifiedEvidence)
      }
      const evidence =
        [...evidenceMap.values()]

      if (evidence.length === 0) {
        console.warn(
          `[Ollama] 略過缺少有效 Evidence 的概念：${label}`
        )

        continue
      }

      allCandidates.push({
        candidateId,
        label,
        description: cleanString(item.description),
        keywords: uniqueStrings(item.keywords),
        evidence
      })
    }
  }

  if (allCandidates.length === 0) {
    throw new Error(
      '所有批次都沒有抽取到具有有效原文 Evidence 的候選概念'
    )
  }

  // candidateId 已經包含批次編號，
  // 不同批次的候選概念不會再互相覆蓋。
  const uniqueCandidates = new Map()

  for (const candidate of allCandidates) {
    if (!uniqueCandidates.has(candidate.candidateId)) {
      uniqueCandidates.set(
        candidate.candidateId,
        candidate
      )
    }
  }

  const finalCandidates = [
    ...uniqueCandidates.values()
  ]

  console.log('[Ollama] 候選概念抽取完成：', {
    totalCandidates: finalCandidates.length,
    totalParagraphs: paragraphs.length,
    totalBatches: batches.length
  })

  return finalCandidates
}

/**
 * 將候選概念整理成最終階層式 Graph。
 */
async function organizeConceptGraph(candidates, documentTitle) {
  const prompt = `
你是一位知識圖譜建構專家。

請將以下候選 Concept 整理成一張階層式知識圖譜。

文件標題：
${documentTitle}

候選 Concept：
${JSON.stringify(candidates, null, 2)}

【規則】
1. 只能建立一個 root，ID 固定為 root。
2. root 不會被儲存為 Concept。
3. 其他節點必須對應至少一個 candidateId。
4. candidateIds 只能使用輸入中存在的 ID。
5. 可以整合同一概念，但不能強行合併不同概念。
6. keywords 必須來自對應候選概念。
7. evidence 必須來自對應候選概念的原始 Evidence。
8. 不要建立新的 Paragraph 節點。
9. 不要輸出 Embedding。
10. 所有 edge 的 source、target 必須是 nodes 中的 ID。
11. root 下最多 6 個主要分支。
12. 每個主要分支最多 3 個子節點。
13. 最多 30 個節點，包含 root。
14. 不要產生孤立節點。
15. 必須輸出標準 Graph JSON 物件。
16. 最外層必須包含 title、summary、nodes、edges。
17. 不得將 nodes 包裝在 root、graph、data
    或其他額外欄位中。
18. nodes 必須是 Array。
19. edges 必須是 Array。
20. root 必須是一個 nodes 陣列中的節點，
    其 id 固定為 "root"。
21. 不得使用 children 樹狀結構代替 nodes 與 edges。
22. 所有 Concept 必須使用 candidateIds
    對應輸入的候選 Concept。
23. 只輸出符合 JSON Schema 的 JSON。

【輸出格式】
{
  "title": "文件主題",
  "summary": "文件摘要",
  "nodes": [
    {
      "id": "root",
      "label": "文件主題",
      "description": "主題說明",
      "level": 0,
      "type": "root"
    },
    {
      "id": "temporary-1",
      "label": "概念名稱",
      "description": "概念說明",
      "level": 1,
      "type": "concept",
      "candidateIds": ["candidate-1"]
    }
  ],
  "edges": [
    {
      "source": "root",
      "target": "temporary-1",
      "label": "包含"
    }
  ]
}

只輸出 JSON。
`

  return callOllama(
    prompt,
    0.1,
    GRAPH_RESPONSE_SCHEMA
  )
}

/**
 * 將模型輸出的節點對應回候選 Concept。
 * 最終 Concept 使用 UUID，避免不同文件 ID 衝突。
 */
function buildFinalGraph(
  organizedGraph,
  candidates,
  paragraphs,
  documentTitle
) {
  /*檢查最終graph架構*/
  console.log(
    '[buildFinalGraph] 收到的資料結構：',
    {
      keys:
        organizedGraph &&
        typeof organizedGraph === 'object'
          ? Object.keys(organizedGraph)
          : [],

      nodes:
        Array.isArray(organizedGraph?.nodes)
          ? organizedGraph.nodes.length
          : organizedGraph?.nodes,

      edges:
        Array.isArray(organizedGraph?.edges)
          ? organizedGraph.edges.length
          : organizedGraph?.edges,

      paragraphs: paragraphs.length
    }
  )
  if (
    !organizedGraph ||
    typeof organizedGraph !== 'object'
  ) {
    throw new Error(
      'Graph 建構失敗：organizedGraph 不是有效物件'
    )
  }

  if (!Array.isArray(organizedGraph.nodes)) {
    throw new Error(
      `Graph 建構失敗：nodes 格式錯誤。收到欄位：${JSON.stringify(
        Object.keys(organizedGraph)
      )}`
    )
  }

  // Edge 缺失時，使用空陣列。
  // 原本的 Graph 節點建構與 Root 補線流程仍然會繼續。
  if (!Array.isArray(organizedGraph.edges)) {
    console.warn(
      '[FinalGraph] edges 缺失或格式錯誤，使用空陣列並由原本流程補線'
    )

    organizedGraph.edges = []
  }

  const candidateMap = new Map(
    candidates.map(item => [item.candidateId, item])
  )

  const finalIdMap = new Map()
  const nodes = []

  for (const node of organizedGraph.nodes) {
    if (node.id === 'root' || node.type === 'root') {
      finalIdMap.set(String(node.id), 'root')

      nodes.push({
        id: 'root',
        label: cleanString(node.label, documentTitle || '文件主題'),
        description: cleanString(node.description),
        level: 0,
        type: 'root',
        candidateIds: [],
        mergedNodeIds: [],
        keywords: [],
        evidence: []
      })

      continue
    }

    const candidateIds = uniqueStrings(node.candidateIds)
      .filter(id => candidateMap.has(id))

    if (candidateIds.length === 0) continue

    const mappedCandidates = candidateIds.map(
      id => candidateMap.get(id)
    )

    const keywords = uniqueStrings(
      mappedCandidates.flatMap(item => item.keywords)
    )

    const evidenceMap = new Map()

    for (const candidate of mappedCandidates) {
      for (const item of candidate.evidence) {
        const key = `${item.paragraphId}|${item.evidenceText}`

        evidenceMap.set(key, { ...item })
      }
    }

    const id = randomUUID()

    finalIdMap.set(String(node.id), id)

    nodes.push({
      id,
      label: cleanString(node.label, mappedCandidates[0].label),
      description: cleanString(
        node.description,
        mappedCandidates.map(item => item.description)
          .filter(Boolean)
          .join('；')
      ),
      level: Math.max(1, Number(node.level) || 1),
      type: cleanString(node.type, 'concept'),
      candidateIds,
      mergedNodeIds: [],
      keywords,
      evidence: [...evidenceMap.values()]
    })
  }

  if (!nodes.some(node => node.id === 'root')) {
    nodes.unshift({
      id: 'root',
      label: documentTitle || '文件主題',
      description: cleanString(organizedGraph.summary),
      level: 0,
      type: 'root',
      candidateIds: [],
      mergedNodeIds: [],
      keywords: [],
      evidence: []
    })
  }

  const validIds = new Set(nodes.map(node => node.id))
  const edges = []
  const seen = new Set()

  for (const edge of organizedGraph.edges) {
    const source = finalIdMap.get(String(edge.source))
    const target = finalIdMap.get(String(edge.target))

    if (
      !source ||
      !target ||
      source === target ||
      !validIds.has(source) ||
      !validIds.has(target)
    ) {
      continue
    }

    const key = `${source}|${target}|${cleanString(edge.label)}`

    if (seen.has(key)) continue
    seen.add(key)

    edges.push({
      id: `e${edges.length + 1}`,
      source,
      target,
      label: cleanString(edge.label, '包含')
    })
  }

  // 如果模型沒有建立 root 關係，補上 root → Concept。
  const incoming = new Set(edges.map(edge => edge.target))

  for (const node of nodes) {
    if (node.id === 'root' || incoming.has(node.id)) continue

    edges.push({
      id: `e${edges.length + 1}`,
      source: 'root',
      target: node.id,
      label: '包含'
    })
  }
  // ==========================================
  // 最後再次驗證 Evidence
  // ==========================================

  const paragraphMap = new Map(
    paragraphs.map(paragraph => [
      paragraph.id,
      paragraph
    ])
  )

  let finalEvidenceStats = {
    total: 0,
    valid: 0,
    invalidParagraph: 0,
    invalidText: 0,
    invalidIndex: 0,
    invalidPage: 0,
    invalidVerification: 0
  }

  for (const node of nodes) {
    if (node.id === 'root') {
      node.evidence = []
      continue
    }

    const sourceEvidence = Array.isArray(node.evidence)
      ? node.evidence
      : []

    finalEvidenceStats.total += sourceEvidence.length

    node.evidence = sourceEvidence.filter(item => {
      const paragraph = paragraphMap.get(
        item.paragraphId
      )

      if (!paragraph) {
        finalEvidenceStats.invalidParagraph++

        console.warn(
          '[FinalGraph] Paragraph ID 不存在：',
          {
            concept: node.label,
            paragraphId: item.paragraphId
          }
        )

        return false
      }

      if (
        typeof item.evidenceText !== 'string' ||
        !item.evidenceText.trim()
      ) {
        finalEvidenceStats.invalidText++

        return false
      }

      const exactMatch =
        paragraph.text.includes(item.evidenceText)

      const normalizedEvidence =
        normalizeEvidenceText(item.evidenceText)

      const normalizedParagraph =
        normalizeEvidenceText(paragraph.text)

      const normalizedMatch =
        normalizedEvidence.length > 0 &&
        normalizedParagraph.includes(normalizedEvidence)

      // 正式 Evidence 只能接受原文逐字連續相符。
      // NORMALIZED_MATCH 只能作為定位輔助，不能成為正式證據。
      const verificationTypeValid =
        item.verificationType === 'EXACT_MATCH'

      const evidenceTextValid =
        item.verificationType === 'EXACT_MATCH' &&
        exactMatch

      const indexValid =
        item.paragraphIndex === paragraph.paragraphIndex

      const pageValid =
        item.page === (paragraph.page ?? null)

      const verificationValid =
        item.evidenceVerified === true &&
        verificationTypeValid

      if (!evidenceTextValid) {
        finalEvidenceStats.invalidText++
      }

      if (!indexValid) {
        finalEvidenceStats.invalidIndex++
      }

      if (!pageValid) {
        finalEvidenceStats.invalidPage++
      }

      if (!verificationValid) {
        finalEvidenceStats.invalidVerification++
      }

      const isValid =
        evidenceTextValid &&
        indexValid &&
        pageValid &&
        verificationValid

      if (isValid) {
        finalEvidenceStats.valid++
      }

      if (!isValid) {
        console.warn(
          '[FinalGraph] Evidence 最終驗證失敗：',
          {
            concept: node.label,
            paragraphId: item.paragraphId,

            evidenceIndex:
              item.paragraphIndex,

            originalIndex:
              paragraph.paragraphIndex,

            evidencePage:
              item.page,

            originalPage:
              paragraph.page ?? null,

            verificationType:
              item.verificationType,

            exactMatch,
            normalizedMatch,

            indexValid,
            pageValid,
            verificationValid,

            evidenceText:
              item.evidenceText
          }
        )
      }

      return isValid
    })
  }

  console.log(
    '[FinalGraph] Evidence 驗證統計：',
    finalEvidenceStats
  )

  return {
    title: cleanString(organizedGraph.title, documentTitle),
    summary: cleanString(organizedGraph.summary),
    nodes,
    edges,
    paragraphs
  }
}

/**
 * 主要入口。
 *
 * analyzeDocument(documentText, documentTitle, pages)
 */
export async function analyzeDocument(
  documentText,
  documentTitle = '未命名文件',
  pages = []
) {
  const paragraphs = extractParagraphs(
    documentText,
    pages
  )

  console.log('[文件解析] Paragraph 數量：', paragraphs.length)

  const candidates = await extractCandidateConcepts(
    paragraphs
  )

  console.log('[知識抽取] 候選 Concept 數量：', candidates.length)

  console.log(
    '[GraphOrganization] 開始整理 Graph：',
    {
      candidateCount: candidates.length
    }
  )

  const organizedGraph =
    await organizeConceptGraph(
      candidates,
      documentTitle
    )

  console.log(
    '[GraphOrganization] Ollama 已回傳 Graph：',
    {
      nodeCount:
        Array.isArray(organizedGraph?.nodes)
          ? organizedGraph.nodes.length
          : null,

      edgeCount:
        Array.isArray(organizedGraph?.edges)
          ? organizedGraph.edges.length
          : null
    }
  )
  console.log(
    '[GraphOrganization] 原始回傳內容：',
    JSON.stringify(organizedGraph, null, 2)
  )

  console.log(
    '[FinalGraph] 開始建構最終 Graph'
  )

  const finalGraph =
    buildFinalGraph(
      organizedGraph,
      candidates,
      paragraphs,
      documentTitle
    )

  console.log(
    '[FinalGraph] 建構完成，準備回傳 Controller'
  )

  return finalGraph
}
