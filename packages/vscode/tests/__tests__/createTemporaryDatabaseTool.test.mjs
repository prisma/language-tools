import path from 'node:path'
import os from 'node:os'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const execa = vi.hoisted(() => vi.fn())

vi.mock('execa', () => ({ default: execa }))
vi.mock('vscode', () => ({
  LanguageModelTextPart: class {
    constructor(value) {
      this.value = value
    }
  },
  LanguageModelToolResult: class {
    constructor(content) {
      this.content = content
    }
  },
}))

import { CreateTemporaryDatabaseTool } from '../../src/plugins/prisma-postgres-manager/ai-tools/CreateTemporaryDatabaseTool'

const CONNECTION_STRING = 'postgresql://user:secret@db.prisma.io:5432/postgres?sslmode=require'
const POOLED_CONNECTION_STRING = 'postgresql://user:secret@pooled.db.prisma.io:5432/postgres?sslmode=require'
const CLAIM_URL = 'https://create-db.prisma.io/claim?projectID=proj_1'
const DELETION_DATE = '2026-10-30T12:48:58Z'
const CREATED = {
  success: true,
  connectionString: CONNECTION_STRING,
  pooledConnectionString: POOLED_CONNECTION_STRING,
  claimUrl: CLAIM_URL,
  deletionDate: DELETION_DATE,
}

const ENV_LINES = `# Temporary Prisma Postgres database: deleted at DATABASE_EXPIRES_AT unless it is claimed for free at CLAIM_URL
DATABASE_URL="${CONNECTION_STRING}"
DATABASE_URL_POOLED="${POOLED_CONNECTION_STRING}"
CLAIM_URL="${CLAIM_URL}"
DATABASE_EXPIRES_AT="${DELETION_DATE}"
`

let projectCwd
let cancelListener

function createDbReturns(result) {
  const childProcess = Promise.resolve({ exitCode: 0, stdout: '', stderr: '', ...result })
  childProcess.cancel = vi.fn()
  execa.mockReturnValue(childProcess)
  return childProcess
}

async function invoke(input = {}) {
  const cancelToken = {
    onCancellationRequested: (listener) => {
      cancelListener = listener
      return {
        dispose: () => {
          cancelListener = undefined
        },
      }
    },
  }
  const result = await new CreateTemporaryDatabaseTool('31.12.2').invoke(
    { input: { projectCwd, ...input } },
    cancelToken,
  )
  return result.content.map((part) => part.value).join('\n')
}

const envPath = () => path.join(projectCwd, '.env')
const readEnv = () => readFile(envPath(), 'utf8')

beforeEach(async () => {
  execa.mockReset()
  cancelListener = undefined
  projectCwd = await mkdtemp(path.join(os.tmpdir(), 'prisma-temporary-database-'))
})

afterEach(async () => {
  await rm(projectCwd, { recursive: true, force: true })
})

describe('CreateTemporaryDatabaseTool', () => {
  it('creates a database, and returns the claim URL and deletion time but not the connection string', async () => {
    createDbReturns({ stdout: JSON.stringify(CREATED) })

    const text = await invoke()

    expect(execa).toHaveBeenCalledWith(
      'npx',
      ['-y', 'create-db@latest', '--json', '--user-agent', 'vscode-copilot/31.12.2'],
      expect.objectContaining({ cwd: projectCwd }),
    )
    expect(text).toContain(CLAIM_URL)
    expect(text).toContain(DELETION_DATE)
    expect(text).not.toContain('secret')
    expect(await readEnv()).toBe(ENV_LINES)
  })

  it('does not replace a DATABASE_URL the project already has', async () => {
    await writeFile(envPath(), 'PORT=3000\nDATABASE_URL="postgresql://localhost/mine"\n')

    expect(await invoke()).toContain('already sets DATABASE_URL')
    expect(execa).not.toHaveBeenCalled()
  })

  it('replaces DATABASE_URL when told to', async () => {
    await writeFile(envPath(), 'DATABASE_URL="postgresql://localhost/placeholder"\n')
    createDbReturns({ stdout: JSON.stringify(CREATED) })

    expect(await invoke({ replaceDatabaseUrl: true })).toContain(CLAIM_URL)
    expect(execa.mock.calls[0][1]).toEqual(expect.arrayContaining(['--env', '.env']))
  })

  it.each([
    ['an empty DATABASE_URL', '# DATABASE_URL="postgresql://localhost/old"\nDATABASE_URL=\nPORT=3000\n', ''],
    ['no line break at its end', 'PORT=3000', '\n'],
  ])('adds the database below the lines of a .env with %s', async (_, env, separator) => {
    await writeFile(envPath(), env)
    createDbReturns({ stdout: JSON.stringify(CREATED) })

    expect(await invoke()).toContain(CLAIM_URL)
    expect(await readEnv()).toBe(env + separator + ENV_LINES)
  })

  it('keeps the line endings of a Windows .env', async () => {
    await writeFile(envPath(), 'PORT=3000\r\n')
    createDbReturns({ stdout: JSON.stringify(CREATED) })

    await invoke()
    expect(await readEnv()).toBe('PORT=3000\r\n' + ENV_LINES.replaceAll('\n', '\r\n'))
  })

  it('keeps a DATABASE_URL that is saved while create-db runs', async () => {
    const saved = 'DATABASE_URL="postgresql://localhost/mine"\n'
    const childProcess = writeFile(envPath(), saved).then(() => ({ exitCode: 0, stdout: JSON.stringify(CREATED) }))
    childProcess.cancel = vi.fn()
    execa.mockReturnValue(childProcess)

    const text = await invoke()

    expect(await readEnv()).toBe(saved)
    expect(text).toContain('has a DATABASE_URL now, which was kept')
    expect(text).toContain(CONNECTION_STRING)
    expect(text).toContain(CLAIM_URL)
  })

  it('says why create-db failed', async () => {
    createDbReturns({
      exitCode: 1,
      stdout: JSON.stringify({ success: false, message: 'Too many requests.', hint: 'Try again in 60 seconds.' }),
    })

    expect(await invoke()).toBe('The temporary database was not created. Too many requests. Try again in 60 seconds.')
  })

  it('reports a create-db that never ran', async () => {
    createDbReturns({ exitCode: undefined, stdout: undefined, stderr: undefined })

    expect(await invoke()).toBe('The temporary database was not created. npx create-db did not run.')
  })

  it('hands over the connection string when it cannot write .env', async () => {
    // The project folder is gone by the time create-db is done.
    const childProcess = rm(projectCwd, { recursive: true }).then(() => ({
      exitCode: 0,
      stdout: JSON.stringify(CREATED),
    }))
    childProcess.cancel = vi.fn()
    execa.mockReturnValue(childProcess)

    const text = await invoke()

    expect(text).toContain('it is not in .env')
    expect(text).toContain(CONNECTION_STRING)
    expect(text).toContain(CLAIM_URL)
  })

  it('hands over the connection string when create-db cannot replace DATABASE_URL', async () => {
    createDbReturns({ exitCode: 1, stdout: JSON.stringify(CREATED), stderr: 'EACCES: permission denied' })

    const text = await invoke({ replaceDatabaseUrl: true })

    expect(text).toContain('EACCES: permission denied')
    expect(text).toContain(CONNECTION_STRING)
    expect(text).toContain(CLAIM_URL)
  })

  it('still gives the claim URL when the service returns no connection string', async () => {
    createDbReturns({
      exitCode: 1,
      stdout: JSON.stringify({ ...CREATED, success: false, connectionString: null }),
    })

    expect(await invoke()).toContain(CLAIM_URL)
  })

  it('stops create-db when the user cancels while it runs', async () => {
    let finish
    const childProcess = new Promise((resolve) => {
      finish = resolve
    })
    childProcess.cancel = vi.fn(() => finish({ exitCode: undefined, stdout: '', stderr: '' }))
    execa.mockReturnValue(childProcess)

    const invocation = invoke()
    cancelListener()

    expect(childProcess.cancel).toHaveBeenCalled()
    expect(await invocation).toContain('was not created')
    expect(cancelListener).toBeUndefined()
  })
})
