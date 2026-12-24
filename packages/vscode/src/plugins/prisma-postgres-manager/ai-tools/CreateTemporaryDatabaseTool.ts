import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import execa from 'execa'
import type {
  CancellationToken,
  LanguageModelTool,
  LanguageModelToolInvocationOptions,
  LanguageModelToolInvocationPrepareOptions,
  PreparedToolInvocation,
  ProviderResult,
} from 'vscode'
import { LanguageModelTextPart, LanguageModelToolResult } from 'vscode'
import { z } from 'zod'

type CreateTemporaryDatabaseToolInput = { projectCwd: string; replaceDatabaseUrl?: boolean }

const ENV_FILE = '.env'

const CreateDbOutputSchema = z.object({
  success: z.boolean(),
  connectionString: z.string().nullish(),
  pooledConnectionString: z.string().nullish(),
  claimUrl: z.string().nullish(),
  deletionDate: z.string().nullish(),
  message: z.string().nullish(),
  hint: z.string().nullish(),
})

function parseCreateDbOutput(stdout: string) {
  try {
    return CreateDbOutputSchema.parse(JSON.parse(stdout))
  } catch {
    return undefined
  }
}

function hasDatabaseUrl(projectCwd: string) {
  const envPath = path.join(projectCwd, ENV_FILE)
  return (
    existsSync(envPath) &&
    /^\s*(?:export\s+)?DATABASE_URL[ \t]*=[ \t]*(?!""|'')[^\s#]/m.test(readFileSync(envPath, 'utf8'))
  )
}

/**
 * Adds the new database to the end of the env file, so nothing in the file is rewritten: the last value of a key wins.
 * Returns why it could not, if so.
 */
function addToEnvFile(projectCwd: string, database: z.infer<typeof CreateDbOutputSchema>) {
  const envPath = path.join(projectCwd, ENV_FILE)
  try {
    // The user may have saved a connection string while create-db was running.
    if (hasDatabaseUrl(projectCwd)) return `${ENV_FILE} has a DATABASE_URL now, which was kept`

    const current = existsSync(envPath) ? readFileSync(envPath, 'utf8') : ''
    const eol = current.includes('\r\n') ? '\r\n' : '\n'
    const values = {
      DATABASE_URL: database.connectionString,
      DATABASE_URL_POOLED: database.pooledConnectionString,
      CLAIM_URL: database.claimUrl,
      DATABASE_EXPIRES_AT: database.deletionDate,
    }
    const lines = [
      '# Temporary Prisma Postgres database: deleted at DATABASE_EXPIRES_AT unless it is claimed for free at CLAIM_URL',
      ...Object.entries(values).flatMap(([key, value]) => (value ? [`${key}="${value}"`] : [])),
    ]
    const separator = current === '' || current.endsWith('\n') ? '' : eol
    appendFileSync(envPath, separator + lines.map((line) => line + eol).join(''))
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

const textResult = (text: string) => new LanguageModelToolResult([new LanguageModelTextPart(text)])

export class CreateTemporaryDatabaseTool implements LanguageModelTool<CreateTemporaryDatabaseToolInput> {
  constructor(private readonly extensionVersion: string) {}

  async invoke(
    options: LanguageModelToolInvocationOptions<CreateTemporaryDatabaseToolInput>,
    cancelToken: CancellationToken,
  ) {
    const { projectCwd, replaceDatabaseUrl } = options.input

    // Replacing DATABASE_URL would lose the user's own connection string.
    if (!replaceDatabaseUrl && hasDatabaseUrl(projectCwd)) {
      return textResult(
        `No database was created: ${ENV_FILE} already sets DATABASE_URL. If that is the user's database, keep using it. If it is only a placeholder, or the user agrees to replace it, call this tool again with replaceDatabaseUrl set to true.`,
      )
    }

    const childProcess = execa(
      'npx',
      [
        '-y',
        'create-db@latest',
        '--json',
        // create-db replaces an existing DATABASE_URL in place, so it writes the file only when that was asked for.
        ...(replaceDatabaseUrl ? ['--env', ENV_FILE] : []),
        '--user-agent',
        `vscode-copilot/${this.extensionVersion}`,
      ],
      { cwd: projectCwd, reject: false, stdin: 'ignore' },
    )
    const cancellation = cancelToken.onCancellationRequested(() => childProcess.cancel())
    const { exitCode, stdout, stderr } = await childProcess
    cancellation.dispose()

    const output = parseCreateDbOutput(stdout)
    if (!output?.claimUrl) {
      const reason = [output?.message, output?.hint].filter(Boolean).join(' ') || stderr || 'npx create-db did not run.'
      return textResult(`The temporary database was not created. ${reason}`)
    }

    const keepIt = `Show the user this claim URL and deletion time: the database is deleted at ${output.deletionDate} unless they claim it for free with a Prisma account at ${output.claimUrl} . They should claim it before they deploy or share the app.`

    if (!output.connectionString) {
      return textResult(
        `The database was created, but without a connection string, so DATABASE_URL in ${ENV_FILE} is not set for it. The user gets the connection string by claiming the database. ${keepIt}`,
      )
    }
    let notWritten: string | undefined
    if (!replaceDatabaseUrl) {
      notWritten = addToEnvFile(projectCwd, output)
    } else if (exitCode !== 0) {
      notWritten = stderr || 'create-db could not write it'
    }
    if (notWritten) {
      return textResult(
        `The database was created, but it is not in ${ENV_FILE} (${notWritten}). Do not call this tool again, it would create another database. To use the new database, set DATABASE_URL to ${output.connectionString} . ${keepIt}`,
      )
    }
    return textResult(
      `Created a temporary Prisma Postgres database and wrote its connection string to DATABASE_URL in ${path.join(projectCwd, ENV_FILE)}. Reuse this database; calling this tool again creates another one. Do not print the connection string. ${keepIt}`,
    )
  }

  prepareInvocation(
    options: LanguageModelToolInvocationPrepareOptions<CreateTemporaryDatabaseToolInput>,
    _token: CancellationToken,
  ): ProviderResult<PreparedToolInvocation> {
    const replaces = options.input.replaceDatabaseUrl ? ' It replaces the DATABASE_URL that is there now.' : ''
    return {
      invocationMessage: 'Creating a temporary Prisma Postgres database...',
      confirmationMessages: {
        title: 'Create a temporary Prisma Postgres database?',
        message: `This runs \`npx create-db@latest\` and writes DATABASE_URL to ${ENV_FILE}.${replaces} It needs no Prisma account. The database is deleted after 72 hours unless you claim it for free.`,
      },
    }
  }
}
