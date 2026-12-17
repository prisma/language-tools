import { describe, expect, test } from 'vitest'
import { findToken, tokenizeSchema, type Token } from './tokenize'

function expectScope(tokens: Token[], text: string, scope: string): void {
  expect(findToken(tokens, text)?.scopes).toContain(scope)
}

function allComment(tokens: Token[], text: string): boolean {
  const matching = tokens.filter((token) => token.text.includes(text))
  return matching.length > 0 && matching.every((token) => token.scopes.includes('comment.prisma'))
}

describe('capabilities block', () => {
  test('keyword, supplied lists, keys and comments', async () => {
    const lines = await tokenizeSchema(`capabilities {
  +postgres17
  +postgresDriver
  db.returning // used by create
  conn.interactiveTransactions
  // +ignored
}`)
    expectScope(lines[0], 'capabilities', 'storage.type.capabilities.prisma')
    expectScope(lines[0], '{', 'punctuation.definition.tag.prisma')
    expectScope(lines[1], '+', 'keyword.operator.mixin.prisma')
    expectScope(lines[1], 'postgres17', 'entity.name.type.mixin.prisma')
    expectScope(lines[2], 'postgresDriver', 'entity.name.type.mixin.prisma')
    expectScope(lines[3], 'db.returning', 'variable.other.enummember.prisma')
    expect(allComment(lines[3], 'used by')).toBe(true)
    expectScope(lines[4], 'conn.interactiveTransactions', 'variable.other.enummember.prisma')
    expect(allComment(lines[5], 'ignored')).toBe(true)
    expectScope(lines[6], '}', 'punctuation.definition.tag.prisma')
  })

  test('capabilities mixin declarations', async () => {
    const lines = await tokenizeSchema(`capabilities mixin Reporting {
  db.lateral
}
capabilities {
  +Reporting
}`)
    expectScope(lines[0], 'capabilities', 'storage.type.capabilities.prisma')
    expectScope(lines[0], 'mixin', 'storage.modifier.mixin.prisma')
    expectScope(lines[0], 'Reporting', 'entity.name.type.mixin.prisma')
    expectScope(lines[1], 'db.lateral', 'variable.other.enummember.prisma')
    expectScope(lines[4], 'Reporting', 'entity.name.type.mixin.prisma')
  })

  test('a capabilities mixin inside a namespace keeps the namespace open', async () => {
    const lines = await tokenizeSchema(`namespace auth {
  capabilities mixin Roles {
    db.returning
  }
  model User {
    id Int @id
  }
}`)
    expectScope(lines[1], 'mixin', 'storage.modifier.mixin.prisma')
    expectScope(lines[1], 'Roles', 'entity.name.type.mixin.prisma')
    expectScope(lines[2], 'db.returning', 'variable.other.enummember.prisma')
    expectScope(lines[4], 'model', 'storage.type.model.prisma')
    expectScope(lines[7], '}', 'punctuation.definition.tag.prisma')
  })

  test('keys after the opening brace, after a block comment, and with spaces around dots', async () => {
    const lines = await tokenizeSchema(`capabilities { db.returning
  /* reporting */ db.lateral
  conn . interactiveTransactions
}`)
    expectScope(lines[0], 'db.returning', 'variable.other.enummember.prisma')
    expectScope(lines[1], 'db.lateral', 'variable.other.enummember.prisma')
    expectScope(lines[2], 'conn . interactiveTransactions', 'variable.other.enummember.prisma')
  })

  test('a keyword run into mixin is not a capabilities mixin', async () => {
    const lines = await tokenizeSchema(`capabilitiesmixin Foo {
}`)
    expect(lines[0].some((token) => token.scopes.includes('storage.type.capabilities.prisma'))).toBe(false)
  })

  test('the block ends at its brace, so the next model is highlighted', async () => {
    const lines = await tokenizeSchema(`capabilities {
  db.returning
}
model User {
  id Int @id
}`)
    expectScope(lines[3], 'model', 'storage.type.model.prisma')
    expectScope(lines[4], 'id', 'variable.other.assignment.prisma')
  })

  test('a field named capabilities is still a field', async () => {
    const lines = await tokenizeSchema(`model Plan {
  capabilities String[]
}`)
    expectScope(lines[1], 'capabilities', 'variable.other.assignment.prisma')
  })
})
