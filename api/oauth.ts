import type { Client } from '@libsql/client'
import { oauth } from '../server/oauth.ts'
import { connectDatabase } from '../server/store.ts'

let db: Client | undefined
export default {
  fetch(request: Request) {
    return oauth(request, () => db ??= connectDatabase(process.env), process.env)
  },
}
