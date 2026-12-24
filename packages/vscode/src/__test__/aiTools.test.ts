import assert from 'node:assert'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import vscode from 'vscode'

suite('Prisma Postgres AI tools', () => {
  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension('Prisma.prisma')
    assert.ok(extension)
    await extension.activate()
  })

  test('lists the tools that create a database, with and without an account', () => {
    const toolNames = vscode.lm.tools.map((tool) => tool.name)
    assert.ok(toolNames.includes('prisma-postgres-create-database'))
    assert.ok(toolNames.includes('prisma-postgres-create-temporary-database'))
  })

  test('runs the temporary database tool, which keeps the DATABASE_URL a project has', async () => {
    const projectCwd = await mkdtemp(path.join(os.tmpdir(), 'prisma-ai-tools-'))
    try {
      // With a DATABASE_URL in place the tool stops before it creates a database.
      await writeFile(path.join(projectCwd, '.env'), 'DATABASE_URL="postgresql://localhost/mine"\n')

      const result = await vscode.lm.invokeTool('prisma-postgres-create-temporary-database', {
        input: { projectCwd },
        toolInvocationToken: undefined,
      })

      const text = result.content
        .map((part) => (part instanceof vscode.LanguageModelTextPart ? part.value : ''))
        .join('')
      assert.match(text, /already sets DATABASE_URL/)
    } finally {
      await rm(projectCwd, { recursive: true, force: true })
    }
  })
})
