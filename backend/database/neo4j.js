import dotenv from 'dotenv'
import neo4j from 'neo4j-driver'

dotenv.config()

const URI =
  process.env.NEO4J_URI || 'neo4j://127.0.0.1:7687'

const USER =
  process.env.NEO4J_USER || 'neo4j'

const PASSWORD =
  process.env.NEO4J_PASSWORD

const driver = neo4j.driver(
  URI,
  neo4j.auth.basic(USER, PASSWORD)
)

export async function testNeo4jConnection() {

  const session = driver.session()

  try {

    const result = await session.run(
      'RETURN "Neo4j connection successful" AS message'
    )

    return result.records[0]
      .get('message')

  } finally {

    await session.close()

  }
}

export default driver

