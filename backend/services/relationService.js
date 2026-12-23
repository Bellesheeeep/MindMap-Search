import driver from '../database/neo4j.js'

export async function createRelation(
  sourceId,
  targetId,
  label = '包含'
) {

  const session = driver.session()

  try {

    const result = await session.run(
      `
      MATCH (source:Concept {id: $sourceId})
      MATCH (target:Concept {id: $targetId})

      MERGE (source)-[r:RELATION]->(target)

      SET r.label = $label

      RETURN
        source,
        r,
        target
      `,
      {
        sourceId,
        targetId,
        label
      }
    )

    if (result.records.length === 0) {

      return null

    }

    const record = result.records[0]

    return {

      source: record.get('source').properties,

      relation: record.get('r').properties,

      target: record.get('target').properties

    }

  } finally {

    await session.close()

  }

}

/**
 * 查詢兩個 Concept 之間是否已經存在關係
 */
export async function findExistingRelation(
  sourceId,
  targetId,
  label = null
) {

  const session = driver.session()

  try {

    let query
    let params

    if (label) {

      query = `
        MATCH (
          source:Concept {id: $sourceId}
        )-[r:RELATION]->(
          target:Concept {id: $targetId}
        )

        WHERE r.label = $label

        RETURN r
        LIMIT 1
      `

      params = {
        sourceId,
        targetId,
        label
      }

    } else {

      query = `
        MATCH (
          source:Concept {id: $sourceId}
        )-[r:RELATION]->(
          target:Concept {id: $targetId}
        )

        RETURN r
        LIMIT 1
      `

      params = {
        sourceId,
        targetId
      }

    }

    const result =
      await session.run(
        query,
        params
      )

    if (result.records.length === 0) {

      return null

    }

    return result.records[0]
      .get('r')
      .properties

  } finally {

    await session.close()

  }

}

/**
 * 建立關係，如果已經存在則更新 label
 */
export async function mergeRelation(
  sourceId,
  targetId,
  label = '包含'
) {

  const session = driver.session()

  try {

    const result = await session.run(
      `
      MATCH (source:Concept {id: $sourceId})
      MATCH (target:Concept {id: $targetId})

      MERGE (source)-[r:RELATION]->(target)

      SET r.label = $label

      RETURN
        source,
        r,
        target
      `,
      {
        sourceId,
        targetId,
        label
      }
    )

    if (result.records.length === 0) {

      return null

    }

    const record =
      result.records[0]

    return {

      source:
        record.get('source').properties,

      relation:
        record.get('r').properties,

      target:
        record.get('target').properties

    }

  } finally {

    await session.close()

  }

}

/**
 * 取得所有 Concept 之間的關係
 */
export async function getAllRelations() {

  const session = driver.session()

  try {

    const result = await session.run(
      `
      MATCH (
        source:Concept
      )-[r:RELATION]->(
        target:Concept
      )

      RETURN
        source,
        r,
        target
      `
    )

    return result.records.map(
      record => {

        const source =
          record.get('source').properties

        const relation =
          record.get('r').properties

        const target =
          record.get('target').properties

        return {

          id:
            `${source.id}-${target.id}`,

          source:
            source.id,

          target:
            target.id,

          label:
            relation.label || '相關'

        }

      }
    )

  } finally {

    await session.close()

  }

}

/**
 * 刪除指定關係
 */
export async function deleteRelation(
  sourceId,
  targetId
) {

  const session = driver.session()

  try {

    await session.run(
      `
      MATCH (
        source:Concept {id: $sourceId}
      )-[r:RELATION]->(
        target:Concept {id: $targetId}
      )

      DELETE r
      `,
      {
        sourceId,
        targetId
      }
    )

    return true

  } finally {

    await session.close()

  }

}