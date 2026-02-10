# Pipeline Editor

Claude Code 서브에이전트 파이프라인을 시각적으로 설계하고, 프로젝트별 대화형 터미널에서 실제로 실행까지 할 수 있는 웹 에디터입니다.

![React](https://img.shields.io/badge/React_19-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-646CFF?logo=vite&logoColor=white)
![TailwindCSS](https://img.shields.io/badge/TailwindCSS_4-06B6D4?logo=tailwindcss&logoColor=white)

## 주요 기능

### 비주얼 파이프라인 에디터
- 32종의 Claude Code 서브에이전트를 **드래그 앤 드롭**으로 캔버스에 배치
- 노드 간 연결로 실행 순서와 병렬 구조를 시각적으로 설계
- 노드 클릭으로 모델(haiku/sonnet/opus), 프롬프트, 라벨 편집
- 엣지 클릭으로 데이터 흐름 라벨 및 **브레이크포인트(자동 진행)** 설정

### 프로젝트 관리 시스템
- **프로젝트 매니저** - 여러 프로젝트를 생성하고 파이프라인과 연결
- **프로젝트 셀렉터** - 툴바에서 빠르게 프로젝트 전환
- 프로젝트별 실행 이력 관리 및 상태 추적
- 프로젝트별 파이프라인 할당 (캔버스 또는 저장된 파이프라인)

### 대화형 터미널 (하단 패널)
- 설계한 파이프라인을 **실제 프로젝트에서 Claude Code로 실행**
- 브라우저 내 **대화형 터미널** (`xterm.js` + `node-pty` + `WebSocket`)
- 도구 승인/거부, 질문 답변 등 Claude Code와 **직접 상호작용** 가능
- 프로젝트 폴더 선택 버튼 (macOS/Linux/Windows 네이티브 다이얼로그)
- **프로젝트 전환 시 터미널 세션 유지** (per-project Map 기반)
- **페이지 새로고침 시 PTY 세션 자동 재연결** (60초 grace period)
- 권한 모드 선택: 수동 / 읽기자동 / 전체자동 (새로고침 후에도 유지)
- 3개 탭: 대화형 / 시뮬레이션 / 파이프라인

### 단계별 실행 시뮬레이션
- 파이프라인 실행을 브라우저에서 시뮬레이션
- **전체 실행** 또는 **단계별 실행** 모드 선택
- 단계별 실행 시 매 스텝 완료 후 자동 일시정지
- **스텝 리뷰 패널** - 에이전트 결과 확인, 피드백 입력, 다음 단계 프롬프트 수정
- 엣지에 **자동 진행 브레이크포인트** 설정 가능 (녹색 점선 표시)
- 모델별 예상 응답 시간 반영 (haiku < sonnet < opus)
- 에이전트별 시뮬레이션 결과 클릭하여 상세 확인

### 크로스 컴포넌트 터미널 동기화
- **공유 터미널 출력 버퍼** - localStorage 기반 영구 저장 (150KB/프로젝트)
- 프로젝트 매니저와 하단 터미널 패널 간 실시간 출력 동기화
- sourceId 기반 구독 필터링으로 중복 출력 방지

### LLM 기반 파이프라인 자동 생성 (Generate)
- 작업 설명을 자연어로 입력하면 **Claude Code (`claude -p`)**가 최적의 파이프라인을 자동 설계
- API 키 불필요 - Claude Code의 기존 인증을 그대로 사용
- 키워드 기반 로컬 생성 모드도 지원 (오프라인용)

### 내보내기 (Export / 파이프라인 탭)
- **실행 프롬프트** - 실행 규칙과 단계별 에이전트 구성을 마크다운 형식으로 출력
- **Task 코드** - `oh-my-claudecode` Task() 호출 코드 생성
- **Mermaid 다이어그램** - 파이프라인 흐름도 생성
- **Node.js 스크립트** - Anthropic SDK 기반 실행 가능한 스크립트 생성
- **JSON** - 파이프라인 구조를 JSON으로 출력

### 비용 대시보드
- 파이프라인 실행 시 예상 토큰 비용을 모델별로 계산
- haiku / sonnet / opus 모델별 비용 비교

### 프리셋 & 저장
- 6개 프리셋 템플릿 (Review, Implement, Debug, Research, Full Autopilot, Security Audit)
- localStorage 기반 파이프라인 저장/불러오기
- 캔버스 상태 자동 저장 (프로젝트별)

## 지원 에이전트 (32종)

| 카테고리 | 에이전트 |
|---------|---------|
| 실행 | executor-low, executor, executor-high |
| 분석 | architect-low, architect-medium, architect |
| 탐색 | explore, explore-medium, explore-high |
| 연구 | researcher-low, researcher |
| 프론트엔드 | designer-low, designer, designer-high |
| 테스트 | qa-tester, qa-tester-high, tdd-guide, tdd-guide-low |
| 보안 | security-reviewer, security-reviewer-low |
| 빌드 | build-fixer, build-fixer-low |
| 리뷰 | code-reviewer, code-reviewer-low, critic |
| 기획 | planner, analyst |
| 문서 | writer |
| 비주얼 | vision |
| 데이터 | scientist-low, scientist, scientist-high |

## 기술 스택

| 기술 | 용도 |
|-----|------|
| React 19 + TypeScript | UI 프레임워크 |
| Vite | 빌드 도구 + 백엔드 미들웨어 |
| @xyflow/react (React Flow v12) | 노드 기반 에디터 |
| TailwindCSS 4 | 스타일링 |
| Zustand | 상태 관리 (Flow, Project, StepExecution) |
| @xterm/xterm + @xterm/addon-fit | 브라우저 내 터미널 에뮬레이터 |
| node-pty-prebuilt-multiarch | 서버 사이드 가상 터미널 (PTY) |
| ws | WebSocket 서버 (실시간 터미널 통신 + PTY 세션 재연결) |
| claude CLI | 파이프라인 생성 및 실행 |
| localStorage | 파이프라인/프로젝트/터미널 버퍼 영구 저장 |

## 시작하기

```bash
# 의존성 설치
npm install

# 개발 서버 실행
npm run dev

# 프로덕션 빌드
npm run build
```

> Claude Code CLI (`claude`)가 설치되어 있어야 Generate 및 실제 실행 기능을 사용할 수 있습니다.

## 프로젝트 구조

```
src/
├── App.tsx                           # 메인 레이아웃 (캔버스 + 터미널 패널)
├── main.tsx                          # 진입점
├── index.css                         # 글로벌 스타일
├── constants/
│   └── agents.ts                     # 32종 에이전트 정의
├── types/
│   └── index.ts                      # 타입 정의 (Project, StepByStep 등)
├── store/
│   ├── useFlowStore.ts               # 캔버스/노드/엣지 상태 (Zustand)
│   ├── useProjectStore.ts            # 프로젝트 선택/터미널 상태 (Zustand)
│   ├── useStepExecutionStore.ts      # 단계별 실행 상태 (Zustand)
│   └── useTerminalBufferStore.ts     # 공유 터미널 출력 버퍼 (pub/sub)
├── nodes/
│   └── AgentNode.tsx                 # 커스텀 노드 컴포넌트
├── components/
│   ├── Canvas.tsx                    # React Flow 캔버스
│   ├── Sidebar.tsx                   # 에이전트 팔레트 (드래그 소스)
│   ├── NodeSettingsPanel.tsx         # 노드/엣지 설정 패널 + 브레이크포인트
│   ├── Toolbar.tsx                   # 상단 툴바
│   ├── ExportModal.tsx               # JSON 내보내기 모달
│   ├── RunPanel.tsx                  # 실행 패널 (레거시, 기능은 터미널로 이전)
│   ├── GeneratorModal.tsx            # LLM 파이프라인 자동 생성
│   ├── PresetSelector.tsx            # 프리셋 선택
│   ├── SaveLoadDialog.tsx            # 저장/불러오기
│   ├── ProjectManager.tsx            # 프로젝트 매니저 모달
│   ├── ProjectSelector.tsx           # 툴바 프로젝트 드롭다운
│   ├── ProjectTerminalPanel.tsx      # 하단 대화형 터미널 패널
│   ├── StepReviewPanel.tsx           # 단계별 실행 리뷰/피드백 UI
│   ├── CostDashboard.tsx             # 비용 대시보드
│   └── ParallelRunPanel.tsx          # 병렬 실행 패널
├── utils/
│   ├── graphAnalyzer.ts              # 위상정렬 + 브레이크포인트 체크
│   ├── exportPrompt.ts               # 프롬프트 텍스트 생성
│   ├── exportJson.ts                 # JSON 생성
│   ├── generateExecutionCode.ts      # Task 코드 + Mermaid + Node.js 스크립트
│   ├── executionEngine.ts            # 시뮬레이션 엔진 (전체 + 단계별)
│   ├── pipelineGenerator.ts          # 키워드 기반 파이프라인 생성
│   ├── llmGenerator.ts               # LLM 기반 파이프라인 생성
│   └── presets.ts                    # 프리셋 파이프라인 정의
└── hooks/
    ├── useLocalStorage.ts            # localStorage 훅 (프로젝트/파이프라인)
    └── useAutoLoad.ts                # 파이프라인 자동 로드 훅

vite.config.ts                        # Vite 설정 + API + WebSocket/PTY 서버 (세션 재연결)
```

## 사용 방법

1. **에이전트 배치** - 좌측 사이드바에서 에이전트를 캔버스로 드래그
2. **연결** - 노드 하단 핸들에서 다른 노드 상단 핸들로 드래그하여 연결
3. **설정** - 노드 클릭 후 우측 패널에서 모델/프롬프트 편집
4. **생성** - Generate 버튼으로 자연어 설명 기반 파이프라인 자동 생성
5. **프로젝트 생성** - 프로젝트 셀렉터에서 새 프로젝트 만들기, 폴더/파이프라인 연결
6. **실행** - 하단 터미널 패널에서 Pipeline 버튼으로 실행 또는 텍스트 입력으로 직접 요청
7. **시뮬레이션** - 하단 패널 시뮬레이션 탭에서 전체/단계별 실행 미리보기
8. **내보내기** - Export 버튼 또는 하단 패널 파이프라인 탭에서 코드/다이어그램 복사
9. **저장** - Save 버튼으로 localStorage에 파이프라인 저장

## 라이선스

MIT
