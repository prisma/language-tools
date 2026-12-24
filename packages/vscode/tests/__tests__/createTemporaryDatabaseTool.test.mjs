import path from 'node:path'
import os from 'node:os'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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
const CLAIM_URL = 'https://create-db.prisma.io/claim?projectID=proj_1'
const DELETION_DATE = '2026-10-30T12:48:58Z'
const CREATED = {
  success: true,
  connectionString: CONNECTION_STRING,
  claimUrl: CLAIM_URL,
  deletionDate: DELETION_DATE,
}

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
      ['-y', 'create-db@latest', '--json', '--env', '.env', '--user-agent', 'vscode-copilot/31.12.2'],
      expect.objectContaining({ cwd: projectCwd }),
    )
    expect(text).toContain(CLAIM_URL)
    expect(text).toContain(DELETION_DATE)
    expect(text).not.toContain('secret')
  })

  it('does not replace a DATABASE_URL the project already has', async () => {
    await writeFile(path.join(projectCwd, '.env'), 'PORT=3000\nDATABASE_URL="postgresql://localhost/mine"\n')

    expect(await invoke()).toContain('already sets DATABASE_URL')
    expect(execa).not.toHaveBeenCalled()
  })

  it('replaces DATABASE_URL when told to', async () => {
    await writeFile(path.join(projectCwd, '.env'), 'DATABASE_URL="postgresql://localhost/placeholder"\n')
    createDbReturns({ stdout: JSON.stringify(CREATED) })

    expect(await invoke({ replaceDatabaseUrl: true })).toContain(CLAIM_URL)
  })

  it('creates a database when .env has no DATABASE_URL value', async () => {
    await writeFile(
      path.join(projectCwd, '.env'),
      '# DATABASE_URL="postgresql://localhost/old"\nDATABASE_URL=\nPORT=3000\n',
    )
    createDbReturns({ stdout: JSON.stringify(CREATED) })

    expect(await invoke()).toContain(CLAIM_URL)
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

  it('hands over the connection string when .env could not be written', async () => {
    createDbReturns({ exitCode: 1, stdout: JSON.stringify(CREATED), stderr: 'EACCES: permission denied' })

    const text = await invoke()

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
