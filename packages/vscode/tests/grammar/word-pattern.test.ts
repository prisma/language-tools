import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseConfigFileTextToJson } from 'typescript'
import { expect, test } from 'vitest'

test('field type words exclude optional and list suffixes', () => {
  const path = fileURLToPath(new URL('../../language-configuration.json', import.meta.url))
  const config: unknown = parseConfigFileTextToJson(path, readFileSync(path, 'utf8')).config
  const { wordPattern } = config as { wordPattern: string }

  for (const type of ['Foo', 'Foo?', 'Foo[]']) {
    expect(`  foo ${type}`.match(new RegExp(wordPattern, 'g'))).toEqual(['foo', 'Foo'])
  }
})
