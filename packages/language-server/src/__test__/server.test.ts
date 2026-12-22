import { PassThrough } from 'node:stream'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ConfigurationRequest,
  createConnection,
  createProtocolConnection,
  DidOpenTextDocumentNotification,
  InitializeRequest,
  InitializedNotification,
  PublishDiagnosticsNotification,
  RegistrationRequest,
  StreamMessageReader,
  StreamMessageWriter,
  type PublishDiagnosticsParams,
} from 'vscode-languageserver/node'
import { URI } from 'vscode-uri'
import { describe, expect, test, vi } from 'vitest'
import { startServer } from '../server'

describe('diagnostics configuration', () => {
  test.each([
    { settings: null, enabled: true },
    { settings: {}, enabled: true },
    { settings: { enableDiagnostics: true }, enabled: true },
    { settings: { enableDiagnostics: false }, enabled: false },
  ])('publishes diagnostics with settings $settings', async ({ settings, enabled }) => {
    const directory = mkdtempSync(join(tmpdir(), 'prisma-lsp-'))
    const path = join(directory, 'schema.prisma')
    const text = 'datasource db {\n}\n'
    writeFileSync(path, text)
    const uri = URI.file(path).toString()

    const clientToServer = new PassThrough()
    const serverToClient = new PassThrough()
    const server = createConnection(new StreamMessageReader(clientToServer), new StreamMessageWriter(serverToClient))
    const client = createProtocolConnection(serverToClient, clientToServer)
    const { log, error } = console

    try {
      startServer({ connection: server })
      console.log = log
      console.error = error

      const configuration = vi.fn(() => [settings])
      client.onRequest(ConfigurationRequest.type, configuration)
      client.onRequest(RegistrationRequest.type, () => undefined)
      const diagnostics: PublishDiagnosticsParams[] = []
      client.onNotification(PublishDiagnosticsNotification.type, (params) => {
        diagnostics.push(params)
      })
      client.listen()

      await client.sendRequest(InitializeRequest.type, {
        processId: null,
        rootUri: null,
        capabilities: { workspace: { configuration: true } },
      })
      await client.sendNotification(InitializedNotification.type, {})
      await client.sendNotification(DidOpenTextDocumentNotification.type, {
        textDocument: { uri, languageId: 'prisma', version: 1, text },
      })

      await vi.waitFor(() => expect(diagnostics).toHaveLength(1), { timeout: 3000 })
      expect(configuration).toHaveBeenCalledWith({ items: [{ scopeUri: uri, section: 'prisma' }] }, expect.anything())
      const result = diagnostics[0]
      expect(result.uri).toBe(uri)
      if (enabled) {
        expect(result.diagnostics.map((diagnostic) => diagnostic.message)).toContain(
          'Argument "provider" is missing in data source block "db".',
        )
      } else {
        expect(result.diagnostics).toEqual([])
      }
    } finally {
      console.log = log
      console.error = error
      client.dispose()
      server.dispose()
      clientToServer.destroy()
      serverToClient.destroy()
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
