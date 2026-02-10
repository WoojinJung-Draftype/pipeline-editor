import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import type { IncomingMessage, ServerResponse } from 'http'
import { spawn, execSync } from 'child_process'
import { existsSync, statSync, writeFileSync, unlinkSync, realpathSync, readFileSync } from 'fs'
import { tmpdir, homedir } from 'os'
import { join } from 'path'

// claude CLI 경로 찾기 + 실제 스크립트 경로 resolve (node-pty용)
let CLAUDE_PATH = 'claude'
let CLAUDE_SCRIPT = '' // node-pty에서 사용할 실제 .js 파일 경로
try {
  CLAUDE_PATH = execSync('which claude', { encoding: 'utf-8' }).trim()
  CLAUDE_SCRIPT = realpathSync(CLAUDE_PATH)
} catch {
  const commonPaths = ['/opt/homebrew/bin/claude', '/usr/local/bin/claude', `${process.env.HOME}/.local/bin/claude`]
  for (const p of commonPaths) {
    if (existsSync(p)) {
      CLAUDE_PATH = p
      try { CLAUDE_SCRIPT = realpathSync(p) } catch { CLAUDE_SCRIPT = p }
      break
    }
  }
}
import type { Server } from 'http'
import type { Duplex } from 'stream'
import { WebSocketServer, type WebSocket } from 'ws'

// PTY session persistence for reconnection across page refresh
interface PtySession {
  pty: ReturnType<typeof import('node-pty').spawn>
  buffer: string
  killTimer: ReturnType<typeof setTimeout> | null
  projectDir: string
  exitCode: number | null
  activeWs: WebSocket | null
}
const ptySessions = new Map<string, PtySession>()
const RECONNECT_GRACE_MS = 60_000 // 60 seconds

const AVAILABLE_AGENTS = [
  'explore (haiku): 빠른 코드베이스 탐색',
  'explore-medium (sonnet): 심층 코드 흐름 분석',
  'explore-high (opus): 아키텍처 수준 탐색',
  'researcher (sonnet): 외부 문서/API 조사',
  'researcher-low (haiku): 빠른 문서 조회',
  'architect (opus): 아키텍처 설계 (READ-ONLY)',
  'architect-medium (sonnet): 설계 검토',
  'architect-low (haiku): 빠른 코드 분석',
  'analyst (opus): 요구사항 분석',
  'planner (opus): 전략 기획',
  'critic (opus): 계획 비평',
  'executor-low (haiku): 단일 파일 간단 수정',
  'executor (sonnet): 표준 기능 구현',
  'executor-high (opus): 복잡한 멀티 파일 구현',
  'designer-low (haiku): 간단한 스타일링',
  'designer (sonnet): UI/UX 컴포넌트 구현',
  'designer-high (opus): 디자인 시스템',
  'build-fixer-low (haiku): 간단한 빌드 에러 수정',
  'build-fixer (sonnet): 빌드/컴파일 에러 해결',
  'security-reviewer-low (haiku): 빠른 보안 스캔',
  'security-reviewer (opus): 종합 보안 검토',
  'code-reviewer-low (haiku): 빠른 코드 체크',
  'code-reviewer (opus): 종합 코드 리뷰',
  'qa-tester (sonnet): 기능 테스트',
  'qa-tester-high (opus): 종합 QA',
  'tdd-guide (sonnet): TDD 워크플로우',
  'tdd-guide-low (haiku): 빠른 테스트 제안',
  'writer (haiku): 문서 작성',
  'vision (sonnet): 이미지/다이어그램 분석',
  'scientist-low (haiku): 빠른 데이터 확인',
  'scientist (sonnet): 데이터 분석/시각화',
  'scientist-high (opus): 복잡한 연구/ML',
].join('\n- ')

function runClaudeCLI(prompt: string, opts?: { cwd?: string; systemPrompt?: string }): Promise<string> {
  return new Promise((resolve, reject) => {
    const tmpFile = join(tmpdir(), `claude-prompt-${Date.now()}.txt`)
    writeFileSync(tmpFile, prompt, 'utf-8')

    const sysFlag = opts?.systemPrompt ? ` --system-prompt "${opts.systemPrompt.replace(/"/g, '\\"')}"` : ''
    const child = spawn('sh', ['-c', `cat "${tmpFile}" | claude -p --no-session-persistence${sysFlag}`], {
      cwd: opts?.cwd || tmpdir(),
      timeout: 120000,
      env: { ...process.env, LANG: 'en_US.UTF-8' },
    })

    let stdout = ''
    let stderr = ''

    child.stdout.on('data', (data: Buffer) => { stdout += data.toString() })
    child.stderr.on('data', (data: Buffer) => { stderr += data.toString() })

    child.on('error', (err: Error) => {
      try { unlinkSync(tmpFile) } catch {}
      reject(new Error(`claude CLI 실행 실패: ${err.message}. claude가 설치되어 있는지 확인하세요.`))
    })

    child.on('close', (code: number | null) => {
      try { unlinkSync(tmpFile) } catch {}
      if (code === 0) {
        resolve(stdout)
      } else {
        reject(new Error(`claude CLI 오류 (code ${code}): ${stderr || stdout}`))
      }
    })
  })
}

function pipelineGeneratorPlugin() {
  return {
    name: 'pipeline-generator-api',
    configureServer(server: {
      middlewares: { use: (path: string, handler: (req: IncomingMessage, res: ServerResponse) => void) => void }
      httpServer: Server | null
    }) {
      // Interactive terminal WebSocket (node-pty + xterm.js)
      const wss = new WebSocketServer({ noServer: true })

      server.httpServer?.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
        if (request.url === '/ws/terminal') {
          wss.handleUpgrade(request, socket, head, (ws: WebSocket) => {
            wss.emit('connection', ws, request)
          })
        }
      })

      wss.on('connection', (ws: WebSocket) => {
        let currentSessionId: string | null = null

        ws.on('message', async (raw: Buffer) => {
          try {
            const msg = JSON.parse(raw.toString()) as {
              type: 'start' | 'start-step' | 'input' | 'resize' | 'reconnect'
              sessionId?: string
              projectDir?: string
              prompt?: string
              permissionMode?: 'manual' | 'safe-auto' | 'full-auto'
              data?: string
              cols?: number
              rows?: number
              stepIndex?: number
            }

            // === RECONNECT to existing PTY session ===
            if (msg.type === 'reconnect') {
              const sessionId = msg.sessionId
              if (!sessionId) {
                ws.send(JSON.stringify({ type: 'reconnect-failed', reason: 'no-session-id' }))
                return
              }
              const session = ptySessions.get(sessionId)
              if (!session) {
                ws.send(JSON.stringify({ type: 'reconnect-failed', reason: 'no-session' }))
                return
              }
              // Cancel kill timer
              if (session.killTimer) {
                clearTimeout(session.killTimer)
                session.killTimer = null
              }
              currentSessionId = sessionId
              session.activeWs = ws
              // Send buffered output
              if (session.buffer) {
                ws.send(JSON.stringify({ type: 'output', data: session.buffer }))
              }
              // If already exited, send exit and clean up
              if (session.exitCode !== null) {
                ws.send(JSON.stringify({ type: 'exit', code: session.exitCode, signal: 0 }))
                ptySessions.delete(sessionId)
                return
              }
              ws.send(JSON.stringify({ type: 'reconnected', sessionId }))
              // Resize to match new client
              if (msg.cols && msg.rows && session.pty) {
                try { session.pty.resize(msg.cols, msg.rows) } catch {}
              }
              return
            }

            // === START new session ===
            if (msg.type === 'start') {
              const sessionId = msg.sessionId || `session_${Date.now()}`
              const nodePty = await import('node-pty-prebuilt-multiarch')

              if (!msg.projectDir || !existsSync(msg.projectDir)) {
                ws.send(JSON.stringify({ type: 'error', data: '유효하지 않은 디렉토리입니다.' }))
                return
              }

              // Kill existing session for this ID if any
              const existing = ptySessions.get(sessionId)
              if (existing) {
                if (existing.killTimer) clearTimeout(existing.killTimer)
                try { existing.pty.kill() } catch {}
                ptySessions.delete(sessionId)
              }

              const permArgs: string[] = []
              if (msg.permissionMode === 'safe-auto') {
                permArgs.push('--allowedTools', 'Read,Glob,Grep,WebSearch,WebFetch,Task')
              } else if (msg.permissionMode === 'full-auto') {
                permArgs.push('--permission-mode', 'acceptEdits', '--allowedTools', 'Bash')
              }

              const args = [...permArgs]
              const spawnCmd = CLAUDE_SCRIPT.endsWith('.js') ? process.execPath : CLAUDE_PATH
              const spawnArgs = CLAUDE_SCRIPT.endsWith('.js') ? [CLAUDE_SCRIPT, ...args] : args
              const ptyProcess = nodePty.spawn(spawnCmd, spawnArgs, {
                name: 'xterm-256color',
                cwd: msg.projectDir,
                env: { ...process.env, LANG: 'en_US.UTF-8' } as Record<string, string>,
                cols: msg.cols || 120,
                rows: msg.rows || 30,
              })

              const session: PtySession = {
                pty: ptyProcess,
                buffer: '',
                killTimer: null,
                projectDir: msg.projectDir,
                exitCode: null,
                activeWs: ws,
              }
              ptySessions.set(sessionId, session)
              currentSessionId = sessionId

              // Route PTY output through session (supports reconnection)
              let promptSent = false
              let outputDetectBuf = ''
              ptyProcess.onData((data: string) => {
                session.buffer += data
                if (session.buffer.length > 200_000) {
                  session.buffer = session.buffer.slice(-200_000)
                }
                if (session.activeWs?.readyState === 1) {
                  session.activeWs.send(JSON.stringify({ type: 'output', data }))
                }
                // claude가 준비되면 프롬프트를 stdin으로 전달
                if (!promptSent && msg.prompt) {
                  outputDetectBuf += data
                  if (outputDetectBuf.includes('❯') || outputDetectBuf.includes('>') || outputDetectBuf.length > 2000) {
                    promptSent = true
                    setTimeout(async () => {
                      if (!session.pty || session.exitCode !== null) return
                      const prompt = msg.prompt!
                      const CHUNK_SIZE = 256
                      for (let i = 0; i < prompt.length; i += CHUNK_SIZE) {
                        session.pty.write(prompt.slice(i, i + CHUNK_SIZE))
                        await new Promise(r => setTimeout(r, 50))
                      }
                      session.pty.write('\r')
                    }, 1500)
                  }
                }
              })

              ptyProcess.onExit(({ exitCode, signal }: { exitCode: number; signal: number }) => {
                session.exitCode = exitCode
                if (session.activeWs?.readyState === 1) {
                  session.activeWs.send(JSON.stringify({ type: 'exit', code: exitCode, signal }))
                }
                // Keep session for reconnection grace period, then clean up
                session.killTimer = setTimeout(() => {
                  ptySessions.delete(sessionId)
                }, RECONNECT_GRACE_MS)
              })
            }

            // === START-STEP (step-by-step execution, no session persistence) ===
            if (msg.type === 'start-step') {
              const nodePty = await import('node-pty-prebuilt-multiarch')

              if (!msg.projectDir || !existsSync(msg.projectDir)) {
                ws.send(JSON.stringify({ type: 'error', data: '유효하지 않은 디렉토리입니다.' }))
                return
              }

              // Kill existing session PTY if any
              if (currentSessionId) {
                const prev = ptySessions.get(currentSessionId)
                if (prev) {
                  if (prev.killTimer) clearTimeout(prev.killTimer)
                  try { prev.pty.kill() } catch {}
                  ptySessions.delete(currentSessionId)
                }
                currentSessionId = null
              }

              const tmpFile = join(tmpdir(), `claude-step-${Date.now()}.txt`)
              writeFileSync(tmpFile, msg.prompt || '', 'utf-8')

              const permArgs: string[] = []
              if (msg.permissionMode === 'safe-auto') {
                permArgs.push('--allowedTools', 'Read,Glob,Grep,WebSearch,WebFetch,Task')
              } else if (msg.permissionMode === 'full-auto') {
                permArgs.push('--permission-mode', 'acceptEdits', '--allowedTools', 'Bash')
              }

              const args = ['-p', ...permArgs]
              const spawnCmd = CLAUDE_SCRIPT.endsWith('.js') ? process.execPath : CLAUDE_PATH
              const spawnArgs = CLAUDE_SCRIPT.endsWith('.js') ? [CLAUDE_SCRIPT, ...args] : args

              const stepPty = nodePty.spawn('sh', ['-c', `cat "${tmpFile}" | ${spawnCmd} ${spawnArgs.join(' ')}`], {
                name: 'xterm-256color',
                cwd: msg.projectDir,
                env: { ...process.env, LANG: 'en_US.UTF-8' } as Record<string, string>,
                cols: msg.cols || 120,
                rows: msg.rows || 30,
              })

              stepPty.onData((data: string) => {
                ws.send(JSON.stringify({ type: 'output', data }))
              })

              stepPty.onExit(({ exitCode }: { exitCode: number }) => {
                try { unlinkSync(tmpFile) } catch {}
                ws.send(JSON.stringify({ type: 'step-exit', code: exitCode, stepIndex: msg.stepIndex ?? 0 }))
              })
            }

            if (msg.type === 'input') {
              if (currentSessionId) {
                const session = ptySessions.get(currentSessionId)
                if (session?.pty) session.pty.write(msg.data || '')
              }
            }

            if (msg.type === 'resize') {
              if (currentSessionId) {
                const session = ptySessions.get(currentSessionId)
                if (session?.pty) {
                  try { session.pty.resize(msg.cols || 120, msg.rows || 30) } catch {}
                }
              }
            }
          } catch (err) {
            ws.send(JSON.stringify({ type: 'error', data: err instanceof Error ? err.message : 'Unknown error' }))
          }
        })

        ws.on('close', () => {
          if (currentSessionId) {
            const session = ptySessions.get(currentSessionId)
            if (session) {
              session.activeWs = null
              // Don't kill immediately - allow reconnection within grace period
              if (session.exitCode === null) {
                session.killTimer = setTimeout(() => {
                  try { session.pty.kill() } catch {}
                  ptySessions.delete(currentSessionId!)
                }, RECONNECT_GRACE_MS)
              }
            }
          }
        })
      })

      // 폴더 선택 다이얼로그 (macOS osascript / Linux zenity)
      server.middlewares.use('/api/pick-folder', (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== 'POST') {
          res.writeHead(405)
          res.end()
          return
        }

        const isMac = process.platform === 'darwin'
        const isLinux = process.platform === 'linux'

        let child: ReturnType<typeof spawn>
        if (isMac) {
          child = spawn('osascript', ['-e', 'POSIX path of (choose folder with prompt "프로젝트 폴더를 선택하세요")'])
        } else if (isLinux) {
          child = spawn('zenity', ['--file-selection', '--directory', '--title=프로젝트 폴더 선택'])
        } else {
          // Windows fallback
          child = spawn('powershell', ['-Command', '[System.Reflection.Assembly]::LoadWithPartialName("System.Windows.Forms")|Out-Null;$f=New-Object System.Windows.Forms.FolderBrowserDialog;if($f.ShowDialog() -eq "OK"){$f.SelectedPath}'])
        }

        let stdout = ''
        child.stdout.on('data', (data: Buffer) => { stdout += data.toString() })

        child.on('close', (code: number | null) => {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          if (code === 0 && stdout.trim()) {
            res.end(JSON.stringify({ path: stdout.trim() }))
          } else {
            res.end(JSON.stringify({ path: null, cancelled: true }))
          }
        })

        child.on('error', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ path: null, error: '폴더 선택 다이얼로그를 열 수 없습니다.' }))
        })
      })

      // 파이프라인 실제 실행 엔드포인트 (SSE 스트리밍)
      server.middlewares.use('/api/execute-pipeline', (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== 'POST') {
          res.writeHead(405)
          res.end()
          return
        }

        let body = ''
        req.on('data', (chunk: Buffer) => { body += chunk.toString() })
        req.on('end', () => {
          try {
            const { prompt, projectDir } = JSON.parse(body) as { prompt: string; projectDir: string }

            if (!projectDir || !existsSync(projectDir) || !statSync(projectDir).isDirectory()) {
              res.writeHead(400, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ error: '유효하지 않은 디렉토리입니다: ' + projectDir }))
              return
            }

            res.writeHead(200, {
              'Content-Type': 'text/event-stream',
              'Cache-Control': 'no-cache',
              'Connection': 'keep-alive',
            })

            const send = (type: string, text: string) => {
              res.write(`data: ${JSON.stringify({ type, text })}\n\n`)
            }

            send('status', `프로젝트: ${projectDir}`)
            send('status', 'Claude Code 실행 중...\n')

            const tmpFile = join(tmpdir(), `claude-exec-${Date.now()}.txt`)
            writeFileSync(tmpFile, prompt, 'utf-8')

            const child = spawn('sh', ['-c', `cat "${tmpFile}" | claude -p`], {
              cwd: projectDir,
              timeout: 300000,
              env: { ...process.env, LANG: 'en_US.UTF-8' },
            })

            child.stdout.on('data', (data: Buffer) => send('stdout', data.toString()))
            child.stderr.on('data', (data: Buffer) => send('stderr', data.toString()))

            child.on('close', (code: number | null) => {
              try { unlinkSync(tmpFile) } catch {}
              res.write(`data: ${JSON.stringify({ type: 'done', code })}\n\n`)
              res.end()
            })

            child.on('error', (err: Error) => {
              try { unlinkSync(tmpFile) } catch {}
              send('error', `claude CLI 실행 실패: ${err.message}`)
              res.end()
            })

            // 클라이언트 연결 끊김 감지 (res.on('close') 사용 - req.on('close')는 body 수신 후 즉시 발생)
            res.on('close', () => {
              if (!child.killed) child.kill('SIGTERM')
              try { unlinkSync(tmpFile) } catch {}
            })
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Unknown error' }))
          }
        })
      })

      // 파이프라인 생성 엔드포인트
      server.middlewares.use('/api/generate-pipeline', (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== 'POST') {
          res.writeHead(405)
          res.end()
          return
        }

        let body = ''
        req.on('data', (chunk: Buffer) => { body += chunk.toString() })
        req.on('end', async () => {
          try {
            const { description, mode } = JSON.parse(body) as { description: string; mode?: 'minimal' | 'comprehensive' }

            const prompt = `당신은 Claude Code 서브에이전트 파이프라인 설계 전문가입니다.
사용자의 작업 설명을 분석하여 최적의 에이전트 파이프라인을 설계합니다.

## 사용 가능한 에이전트
- ${AVAILABLE_AGENTS}

## 규칙
1. 각 에이전트의 prompt는 해당 작업에 맞게 **구체적이고 상세하게** 작성하세요.
2. 같은 단계(step)의 에이전트들은 병렬로 실행됩니다 - edges에서 동일 소스에서 연결.
3. 비용 효율: 간단한 작업은 haiku, 복잡한 작업은 opus.
4. prompt는 그 에이전트가 정확히 무엇을 해야 하는지 구체적으로.
${mode === 'comprehensive' ? `5. **포괄적 모드**: 작업에 관련될 수 있는 모든 에이전트를 포함하세요.
   - 반드시 탐색(explore) → 분석(architect/analyst) → 실행(executor) → 검증(build-fixer/code-reviewer) 단계를 포함
   - 필요하다면 researcher, security-reviewer, qa-tester, writer 등도 추가
   - 각 단계에서 병렬 실행 가능한 에이전트는 같은 step에 배치
   - 최소 4단계 이상의 파이프라인을 설계하세요` : `5. 최소한의 에이전트로 최대 효과.`}

## 응답 형식
반드시 아래 JSON 형식만 출력하세요. 설명, 마크다운 코드블록, 앞뒤 텍스트 없이 순수 JSON만 출력:
{"id":"generated","name":"파이프라인 이름","description":"설명","nodes":[{"agentType":"에이전트ID","prompt":"구체적 지시"}],"edges":[[소스인덱스,타겟인덱스]]}

다음 작업에 최적의 에이전트 파이프라인을 설계해주세요:

${description}`

            const output = await runClaudeCLI(prompt, {
              systemPrompt: 'You are a pipeline design assistant. Output ONLY valid JSON. No explanations, no markdown, no code blocks.',
            })

            // Try multiple JSON extraction strategies
            let jsonStr: string | null = null

            // 1. Try markdown code block (```json ... ``` or ``` ... ```)
            const codeBlockMatch = output.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/)
            if (codeBlockMatch) {
              const inner = codeBlockMatch[1].trim()
              if (inner.startsWith('{')) jsonStr = inner
            }

            // 2. Try to find balanced JSON object
            if (!jsonStr) {
              const firstBrace = output.indexOf('{')
              if (firstBrace !== -1) {
                let depth = 0
                let end = -1
                for (let i = firstBrace; i < output.length; i++) {
                  if (output[i] === '{') depth++
                  else if (output[i] === '}') { depth--; if (depth === 0) { end = i; break } }
                }
                if (end !== -1) jsonStr = output.slice(firstBrace, end + 1)
              }
            }

            if (!jsonStr) throw new Error('JSON 파싱 실패 - Claude 응답에서 JSON을 찾을 수 없습니다. 응답: ' + output.slice(0, 200))

            let pipeline: any
            try {
              pipeline = JSON.parse(jsonStr)
            } catch (parseErr) {
              throw new Error('JSON 파싱 실패 - 유효하지 않은 JSON: ' + (parseErr instanceof Error ? parseErr.message : '') + ' 추출된 텍스트: ' + jsonStr.slice(0, 200))
            }
            if (!pipeline.nodes) throw new Error('nodes 없음')
            if (!pipeline.id) pipeline.id = 'generated'
            if (!pipeline.edges) pipeline.edges = []

            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify(pipeline))
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Unknown error' }))
          }
        })
      })

      // Cost data API endpoint
      server.middlewares.use('/api/cost-data', (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== 'GET') {
          res.writeHead(405)
          res.end()
          return
        }

        const url = new URL(req.url || '', 'http://localhost')
        const period = url.searchParams.get('period') || 'all'

        const tokenLogPath = join(homedir(), '.omc', 'state', 'token-tracking.jsonl')

        try {
          if (!existsSync(tokenLogPath)) {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ totalCost: 0, totalCalls: 0, sessions: 0, avgPerSession: 0, lastHourCost: 0, todayCost: 0, byModel: [], byAgent: [], byDay: [], byHour: [] }))
            return
          }

          const content = readFileSync(tokenLogPath, 'utf-8')
          const lines = content.trim().split('\n').filter((l: string) => l.length > 0)

          const now = new Date()
          const cutoffs: Record<string, Date> = {
            today: new Date(now.getFullYear(), now.getMonth(), now.getDate()),
            week: new Date(now.getTime() - 7 * 86400000),
            month: new Date(now.getTime() - 30 * 86400000),
          }
          const cutoff = cutoffs[period] || null
          const oneHourAgo = new Date(now.getTime() - 3600000)

          const PRICING: Record<string, { input: number; output: number }> = {
            haiku: { input: 0.80, output: 4.00 },
            sonnet: { input: 3.00, output: 15.00 },
            opus: { input: 15.00, output: 75.00 },
          }

          function getTier(model: string): string {
            const m = model.toLowerCase()
            if (m.includes('haiku')) return 'haiku'
            if (m.includes('opus')) return 'opus'
            return 'sonnet'
          }

          function calcCost(r: any): number {
            const p = PRICING[getTier(r.modelName || '')]
            return (r.inputTokens || 0) / 1e6 * p.input
              + (r.outputTokens || 0) / 1e6 * p.output
              + (r.cacheCreationTokens || 0) / 1e6 * p.input * 1.25
              + (r.cacheReadTokens || 0) / 1e6 * p.input * 0.10
          }

          let totalCost = 0, totalCalls = 0, lastHourCost = 0, todayCost = 0
          const sessions = new Set<string>()
          const modelMap = new Map<string, { cost: number; count: number }>()
          const agentMap = new Map<string, { cost: number; count: number }>()
          const dayMap = new Map<string, { cost: number; count: number }>()
          const hourMap = new Map<number, { cost: number; count: number }>()

          for (const line of lines) {
            let r: any
            try { r = JSON.parse(line) } catch { continue }

            const ts = new Date(r.timestamp)
            if (cutoff && ts < cutoff) continue

            const cost = calcCost(r)
            totalCost += cost
            totalCalls++
            sessions.add(r.sessionId || '')

            // Model
            const model = r.modelName || 'unknown'
            const mc = modelMap.get(model) || { cost: 0, count: 0 }
            mc.cost += cost; mc.count++
            modelMap.set(model, mc)

            // Agent
            const agent = r.agentName || '(main session)'
            const ac = agentMap.get(agent) || { cost: 0, count: 0 }
            ac.cost += cost; ac.count++
            agentMap.set(agent, ac)

            // Day
            const day = r.timestamp?.split('T')[0] || ''
            const dc = dayMap.get(day) || { cost: 0, count: 0 }
            dc.cost += cost; dc.count++
            dayMap.set(day, dc)

            // Hour
            const hour = ts.getHours()
            const hc = hourMap.get(hour) || { cost: 0, count: 0 }
            hc.cost += cost; hc.count++
            hourMap.set(hour, hc)

            // Last hour / today
            if (ts >= oneHourAgo) lastHourCost += cost
            const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())
            if (ts >= todayStart) todayCost += cost
          }

          const sessCount = sessions.size || 1

          const result = {
            totalCost: +totalCost.toFixed(4),
            totalCalls,
            sessions: sessions.size,
            avgPerSession: +(totalCost / sessCount).toFixed(4),
            lastHourCost: +lastHourCost.toFixed(4),
            todayCost: +todayCost.toFixed(4),
            byModel: [...modelMap.entries()].map(([name, d]) => ({ name, cost: +d.cost.toFixed(4), count: d.count, pct: +(d.cost / totalCost * 100).toFixed(1) })).sort((a, b) => b.cost - a.cost),
            byAgent: [...agentMap.entries()].map(([name, d]) => ({ name, cost: +d.cost.toFixed(4), count: d.count, pct: +(d.cost / totalCost * 100).toFixed(1) })).sort((a, b) => b.cost - a.cost),
            byDay: [...dayMap.entries()].map(([date, d]) => ({ date, cost: +d.cost.toFixed(4), count: d.count })).sort((a, b) => b.date.localeCompare(a.date)),
            byHour: Array.from({ length: 24 }, (_, h) => { const d = hourMap.get(h) || { cost: 0, count: 0 }; return { hour: h, cost: +d.cost.toFixed(4), count: d.count } }),
          }

          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(result))
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Unknown error' }))
        }
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), pipelineGeneratorPlugin()],
})
