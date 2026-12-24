import assert from 'node:assert'
import vscode from 'vscode'

suite('Prisma Postgres AI tools', () => {
  test('registers the tools that create a database, with and without an account', async () => {
    const extension = vscode.extensions.getExtension('Prisma.prisma')
    assert.ok(extension)
    await extension.activate()

    const toolNames = vscode.lm.tools.map((tool) => tool.name)
    assert.ok(toolNames.includes('prisma-postgres-create-database'))
    assert.ok(toolNames.includes('prisma-postgres-create-temporary-database'))
  })
})
