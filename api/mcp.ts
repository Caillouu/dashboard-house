import type { Client } from '@libsql/client'
import { mcp } from '../server/mcp.ts'
import { connectDatabase } from '../server/store.ts'

let db: Client | undefined
export default {
  fetch(request: Request) {
    return mcp(request, () => db ??= connectDatabase(process.env), process.env)
  },
}
